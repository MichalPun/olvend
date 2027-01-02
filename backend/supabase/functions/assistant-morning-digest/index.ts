import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { morningDigest } from './digest.mjs'

type Client = ReturnType<typeof createClient>
type Recipient = { employee_id: string; recipient_email: string; local_day: string; send_time: string }

const appOrigin = Deno.env.get('OLVEND_APP_URL') || 'https://olvend.onrender.com'
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } })

async function readFacts(db: Client) {
  const calls = await Promise.allSettled([
    db.rpc('get_ai_dispatcher_alerts_v64'),
    db.rpc('get_dashboard_daily_operations_v1'),
    db.rpc('get_dashboard_assistant_monitors_v1'),
    db.from('stock_year_end_counts_2026').select('location_id', { count: 'exact', head: true }).eq('completed', false),
    db.from('finance_bank_transaction_overview_v2').select('id', { count: 'exact', head: true })
      .eq('work_queue_scope', 'current').in('workflow_state', ['review', 'partial_review']),
    db.from('finance_ai_questions_v2').select('id,finance_received_invoices!inner(id)', { count: 'exact', head: true })
      .eq('status', 'open').eq('finance_received_invoices.processing_state', 'waiting_answer'),
    db.from('finance_document_intake_queue').select('id', { count: 'exact', head: true })
      .is('invoice_id', null).in('status', ['needs_review', 'failed']),
  ])
  const result = (index: number) => {
    const call = calls[index]
    return call.status === 'fulfilled' && !call.value.error ? call.value : null
  }
  return {
    dispatcher: result(0)?.data ?? null,
    daily: result(1)?.data ?? null,
    monitors: result(2)?.data ?? null,
    inventory: result(3)?.count ?? null,
    bank: result(4)?.count ?? null,
    invoices: result(5)?.count ?? null,
    attachments: result(6)?.count ?? null,
  }
}

async function sendRecipient(db: Client, person: Recipient, messages: ReturnType<typeof morningDigest>, from: string, key: string) {
  const { data: job, error } = await db.rpc('claim_assistant_morning_digest_v1', {
    p_employee_id: person.employee_id,
    p_local_day: person.local_day,
    p_payload: { to: [person.recipient_email], from, subject: messages.subject, text: messages.text, html: messages.html },
  }).maybeSingle()
  if (error) return 'claim_failed'
  if (!job) return 'skipped'

  let providerId: string | null = null
  let reason: string | null = null
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `olvend-assistant-morning-${person.employee_id}-${person.local_day}`,
      },
      body: JSON.stringify(job.payload),
    })
    if (!response.ok) {
      reason = `E-mailová služba vrátila HTTP ${response.status}.`
    } else {
      const result = await response.json()
      providerId = typeof result.id === 'string' && result.id ? result.id : null
      if (!providerId) reason = 'E-mailová služba nevrátila identifikátor zprávy.'
    }
  } catch {
    reason = 'Odeslání nepotvrdila e-mailová služba.'
  }

  const { data: saved, error: saveError } = await db.from('assistant_morning_digest_runs')
    .update({
      status: providerId ? 'sent' : 'failed', provider_id: providerId, last_error: reason,
      sent_at: providerId ? new Date().toISOString() : null,
    })
    .eq('employee_id', person.employee_id).eq('local_day', person.local_day).eq('lease_id', job.lease_id)
    .select('status').maybeSingle()
  if (saveError || !saved) return 'confirmation_failed'
  return saved.status
}

Deno.serve(async (request: Request) => {
  if (request.method !== 'POST') return json({ error: 'Metoda není podporovaná.' }, 405)
  const token = request.headers.get('x-olvend-cron-token') || ''
  if (token.length < 64 || token.length > 100) return json({ error: 'Přístup odepřen.' }, 401)

  const url = Deno.env.get('SUPABASE_URL') || ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
  const key = Deno.env.get('RESEND_API_KEY') || ''
  const from = Deno.env.get('EMAIL_FROM') || ''
  if (!url || !serviceKey || !key || !from) return json({ error: 'Chybí nastavení plánované rozesílky.' }, 503)
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })

  try {
    const authorized = await db.rpc('verify_assistant_morning_digest_token_v1', { p_token: token })
    if (authorized.error || authorized.data !== true) return json({ error: 'Přístup odepřen.' }, 401)
    const input = await request.json().catch(() => null)
    if (!input || Array.isArray(input) || typeof input !== 'object'
        || Object.keys(input).some(field => field !== 'dry_run')
        || ('dry_run' in input && typeof input.dry_run !== 'boolean')) {
      return json({ error: 'Neplatný požadavek plánovače.' }, 400)
    }
    const dryRun = input.dry_run === true
    const recipients = await db.rpc('assistant_morning_digest_recipients_v1', { p_preview: dryRun })
    if (recipients.error) return json({ error: 'Příjemce se nepodařilo ověřit.' }, 503)
    if (!recipients.data?.length) return json({ ok: true, scheduled_recipients: 0 })
    const facts = await readFacts(db)
    if (Object.values(facts).every(value => value == null)) {
      return json({ error: 'Provozní zdroje jsou nedostupné.' }, 503)
    }
    const messages = morningDigest(facts, recipients.data[0].local_day, appOrigin)
    if (dryRun) return json({
      ok: true, dry_run: true, scheduled_recipients: recipients.data.length,
      send_time: recipients.data[0].send_time, subject: messages.subject, first_action: messages.firstAction,
      focus: messages.focus, unavailable_sources: messages.missing,
    })

    const statuses = await Promise.all(recipients.data.map((person: Recipient) => sendRecipient(db, person, messages, from, key)))
    const sent = statuses.filter(status => status === 'sent').length
    const skipped = statuses.filter(status => status === 'skipped').length
    const failed = statuses.length - sent - skipped
    return json({ ok: failed === 0, sent, skipped, failed }, failed ? 503 : 200)
  } catch {
    return json({ error: 'Ranní přehled se nepodařilo připravit.' }, 503)
  }
})
