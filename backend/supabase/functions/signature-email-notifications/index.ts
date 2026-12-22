import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { signatureEmail, signedCopyEmail, taxCollectionEmail } from './email.mjs'
import { createSignedVersion, digest } from '../_shared/approval-signed-document.ts'

const appUrl = Deno.env.get('APP_PUBLIC_URL') || 'https://olvend.onrender.com'
const json = (value: unknown, status = 200) => Response.json(value, { status })

type Job = { source: string; workflow_id: string; employee_id: string; claim_token: string; attempts: number; mail_payload?: Record<string, unknown> | null }
type Client = ReturnType<typeof createClient>

async function signedCopyAttachment(db: Client, caseId: string) {
  const rendered = await createSignedVersion(db, caseId, false, true)
  const { data: document, error } = await db.from('approval_case_documents_v71')
    .select('file_name,storage_path,sha256').eq('id', rendered.bundle_document_id)
    .eq('case_id', caseId).eq('document_kind', 'signed_bundle').not('locked_at', 'is', null).single()
  if (error || !document || document.sha256 !== rendered.bundle_sha256) throw new Error('Finální podepsané PDF není připravené.')
  const { data: file, error: downloadError } = await db.storage.from('approval-documents').download(document.storage_path)
  if (downloadError || !file) throw new Error('Finální PDF se nepodařilo načíst.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (await digest(bytes) !== document.sha256) throw new Error('Finální PDF neodpovídá uloženému kontrolnímu otisku.')
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384))
  }
  return [{ filename: document.file_name, content: btoa(binary), content_type: 'application/pdf' }]
}

async function sendJob(db: Client, job: Job, key: string, from: string) {
  const matches = (table: string) => db.from(table).select('*').eq('source', job.source).eq('workflow_id', job.workflow_id).eq('employee_id', job.employee_id)
  const signedCopy = job.source === 'approval_copy'
  const taxCollection = job.source === 'payroll_tax_collection'
  const finish = async (status: string, lastError: string | null = null, providerId: string | null = null) => {
    const { data: saved, error } = await db.from('signature_email_notifications').update({
      status, last_error: lastError, claim_token: null, ...(signedCopy || taxCollection ? { provider_message_id: providerId } : {}), sent_at: status === 'sent' ? new Date().toISOString() : null,
      next_attempt_at: new Date(Date.now() + 60_000 * Math.min(60, 2 ** job.attempts)).toISOString(),
    }).eq('source', job.source).eq('workflow_id', job.workflow_id).eq('employee_id', job.employee_id)
      .eq('claim_token', job.claim_token).select('workflow_id').maybeSingle()
    if (error) throw new Error(error.message)
    return saved ? status : 'unclaimed'
  }
  try {
    const [{ data: details, error: detailError }, { data: person, error: personError }] = await Promise.all([
      signedCopy ? db.from('approval_signed_copy_details_v91').select('*').eq('workflow_id', job.workflow_id)
        .eq('employee_id', job.employee_id).maybeSingle()
      : taxCollection ? db.from('pending_payroll_tax_collection_emails').select('tax_year').eq('workflow_id', job.workflow_id)
        .eq('employee_id', job.employee_id).maybeSingle()
      : matches('pending_signature_email_details').maybeSingle(),
      db.from('employees').select('name,surname,email,active,auth_user_id').eq('id', job.employee_id).maybeSingle(),
    ])
    if (detailError || personError) throw new Error(detailError?.message || personError?.message)
    if (!person || person.active === false || !person.auth_user_id) return await finish('cancelled')
    if (!details) return await finish(job.source === 'payroll' && job.attempts < 3 ? 'queued' : 'cancelled')
    const address = String(person.email || '').trim()
    if (!/^\S+@\S+\.\S+$/.test(address)) return await finish('failed', 'Chybí e-mail příjemce.')
    const email = signedCopy ? signedCopyEmail(details.title)
      : taxCollection ? taxCollectionEmail({ year: details.tax_year, appUrl })
      : signatureEmail({ title: details.title, name: [person.name,person.surname].filter(Boolean).join(' '),
        roles: details.roles, expiresAt: details.expires_at, appUrl })
    const payload = job.mail_payload || { from, to: [address], ...email }
    if ((signedCopy || taxCollection) && (!Array.isArray(payload.to) || payload.to.length !== 1 ||
        String(payload.to[0]).trim().toLowerCase() !== address.toLowerCase())) {
      return await finish('failed', 'E-mail příjemce se od přípravy změnil.')
    }
    if (!job.mail_payload) {
      const { data: saved, error: saveError } = await db.from('signature_email_notifications').update({ mail_payload: payload })
        .eq('source', job.source).eq('workflow_id', job.workflow_id).eq('employee_id', job.employee_id)
        .eq('claim_token', job.claim_token).select('claim_token').maybeSingle()
      if (saveError || !saved) throw new Error('Úlohu převzal jiný běh odesílatele.')
    }
    const attachments = signedCopy ? await signedCopyAttachment(db, job.workflow_id) : undefined
    const result = await fetch('https://api.resend.com/emails', {
      method: 'POST', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
        'Idempotency-Key': `olvend-signature-${job.source}-${job.workflow_id}-${job.employee_id}` },
      body: JSON.stringify({ ...payload, attachments }),
    })
    if (!result.ok) throw new Error(`Odesílatel HTTP ${result.status}`)
    const provider = await result.json()
    if (typeof provider?.id !== 'string' || !provider.id) throw new Error('E-mailová služba nevrátila identifikátor zprávy.')
    return await finish('sent', null, provider.id)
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
