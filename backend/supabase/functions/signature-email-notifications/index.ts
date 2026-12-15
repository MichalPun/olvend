import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { signatureEmail } from './email.mjs'

const appUrl = Deno.env.get('APP_PUBLIC_URL') || 'https://olvend.onrender.com'
const json = (value: unknown, status = 200) => Response.json(value, { status })

type Job = { source: string; workflow_id: string; employee_id: string; claim_token: string; attempts: number; mail_payload?: Record<string, unknown> | null }
type Client = ReturnType<typeof createClient>

async function sendJob(db: Client, job: Job, key: string, from: string) {
  const matches = (table: string) => db.from(table).select('*').eq('source', job.source).eq('workflow_id', job.workflow_id).eq('employee_id', job.employee_id)
  const finish = async (status: string, lastError: string | null = null) => {
    const { error } = await db.from('signature_email_notifications').update({
      status, last_error: lastError, claim_token: null, sent_at: status === 'sent' ? new Date().toISOString() : null,
      next_attempt_at: new Date(Date.now() + 60_000 * Math.min(60, 2 ** job.attempts)).toISOString(),
    }).eq('source', job.source).eq('workflow_id', job.workflow_id).eq('employee_id', job.employee_id).eq('claim_token', job.claim_token)
    if (error) throw new Error(error.message)
    return status
  }
  try {
    const [{ data: details, error: detailError }, { data: person, error: personError }] = await Promise.all([
      matches('pending_signature_email_details').maybeSingle(),
      db.from('employees').select('name,surname,email,active,auth_user_id').eq('id', job.employee_id).maybeSingle(),
    ])
    if (detailError || personError) throw new Error(detailError?.message || personError?.message)
    if (!person || person.active === false || !person.auth_user_id) return await finish('cancelled')
    if (!details) return await finish(job.source === 'payroll' && job.attempts < 3 ? 'queued' : 'cancelled')
    const address = String(person.email || '').trim()
    if (!/^\S+@\S+\.\S+$/.test(address)) return await finish('failed', 'Chybí e-mail podepisujícího.')
    const email = signatureEmail({ title: details.title, name: [person.name,person.surname].filter(Boolean).join(' '),
      roles: details.roles, expiresAt: details.expires_at, appUrl })
    const payload = job.mail_payload || { from, to: [address], ...email }
    if (!job.mail_payload) {
      const { data: saved, error: saveError } = await db.from('signature_email_notifications').update({ mail_payload: payload })
        .eq('source', job.source).eq('workflow_id', job.workflow_id).eq('employee_id', job.employee_id)
        .eq('claim_token', job.claim_token).select('claim_token').maybeSingle()
      if (saveError || !saved) throw new Error('Úlohu převzal jiný běh odesílatele.')
    }
    const result = await fetch('https://api.resend.com/emails', {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
        'Idempotency-Key': `olvend-signature-${job.source}-${job.workflow_id}-${job.employee_id}` },
      body: JSON.stringify(payload),
    })
    if (!result.ok) throw new Error(`Odesílatel HTTP ${result.status}`)
    return await finish('sent')
  } catch (error) {
    return await finish(job.attempts >= 6 ? 'failed' : 'queued', error instanceof Error ? error.message : 'Odeslání selhalo.')
  }
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  const token = req.headers.get('x-olvend-cron-token') || ''
  if (token.length < 64 || token.length > 200) return json({ error: 'Forbidden' }, 403)
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data: valid } = await db.rpc('verify_signature_email_cron_token', { p_token: token })
  if (!valid) return json({ error: 'Forbidden' }, 403)
  const key = Deno.env.get('RESEND_API_KEY')
  const from = Deno.env.get('EMAIL_FROM')
  if (!key || !from) return json({ error: 'E-mail delivery is not configured' }, 503)
  const { data, error } = await db.rpc('claim_signature_emails')
  if (error) return json({ error: 'Unable to claim signature notices' }, 500)
  const results = await Promise.allSettled((data || []).map((job: Job) => sendJob(db, job, key, from)))
  return json({ claimed: results.length, sent: results.filter(result => result.status === 'fulfilled' && result.value === 'sent').length })
})
