import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { createSignedVersion, digest, employeeName } from '../_shared/approval-signed-document.ts'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { ...CORS, 'Content-Type': 'application/json' },
})
const CONSENT_VERSION = 'approval-signature-v72'
type Client = ReturnType<typeof createClient>

const normalizedName = (value: unknown) => String(value || '').toLocaleLowerCase('cs-CZ').replace(/\s+/g, ' ').trim()

function parsePngDataUrl(value: unknown) {
  const raw = String(value || '')
  const match = raw.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/)
  if (!match) throw new Error('Ruční podpis nemá platný obrazový formát.')
  const binary = atob(match[1])
  if (binary.length < 500) throw new Error('Podpis je příliš krátký. Podepište se zřetelněji.')
  if (binary.length > 450000) throw new Error('Obrázek podpisu je příliš velký.')
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0))
  if (String.fromCharCode(...bytes.slice(1, 4)) !== 'PNG') throw new Error('Podpis není platný PNG obrázek.')
  return bytes
}

async function actorFor(req: Request, admin: Client) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim()
  if (!token) return null
  const { data: userData } = await admin.auth.getUser(token)
  if (!userData.user) return null
  const { data: employee } = await admin.from('employees')
    .select('id,name,surname,email,auth_user_id,active')
    .eq('auth_user_id', userData.user.id)
    .maybeSingle()
  if (!employee || employee.active === false) return null
  return { token, user: userData.user, employee }
}

async function signApprovalDocument(req: Request, admin: Client, actor: any, body: any) {
  const stepId = String(body.step_id || '')
  const signerName = String(body.signer_name || '').replace(/\s+/g, ' ').trim()
  const consentText = String(body.consent_text || '').trim()
  if (!stepId || !body.consent || !body.document_opened || consentText.length < 20) throw new Error('Je nutné otevřít dokument a potvrdit celý text souhlasu.')
  if (normalizedName(signerName) !== normalizedName(employeeName(actor.employee))) {
    throw new Error(`Jméno musí přesně odpovídat kartě zaměstnance: ${employeeName(actor.employee)}.`)
  }
  const signatureBytes = parsePngDataUrl(body.signature_data)
  const signatureSha = await digest(signatureBytes)
  const { data: step, error: stepError } = await admin.from('approval_steps_v71').select('*').eq('id', stepId).single()
  if (stepError || !step) throw new Error(stepError?.message || 'Podpisový krok nebyl nalezen.')
  if (String(step.assigned_employee_id) !== String(actor.employee.id)) throw new Error('Tento podpisový krok patří jiné osobě.')
  if (step.status !== 'pending') throw new Error('Podpisový krok už byl dokončen.')
  const { data: document, error: documentError } = await admin.from('approval_case_documents_v71').select('*').eq('id', step.document_id).eq('document_kind', 'primary').single()
  if (documentError || !document) throw new Error(documentError?.message || 'Podepisovaný dokument nebyl nalezen.')

  const evidenceId = crypto.randomUUID()
  const signaturePath = `${step.case_id}/${step.id}/${evidenceId}.png`
  const { error: uploadError } = await admin.storage.from('approval-signatures').upload(signaturePath, signatureBytes, { contentType: 'image/png', upsert: false })
  if (uploadError) throw new Error(uploadError.message)
  const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || null
  const { error: evidenceError } = await admin.from('approval_signature_evidence_v72').insert({
    id: evidenceId,
    case_id: step.case_id,
    step_id: step.id,
    document_id: step.document_id,
    employee_id: actor.employee.id,
    auth_user_id: actor.user.id,
    typed_name: signerName,
    consent_text: consentText,
    consent_version: CONSENT_VERSION,
    document_sha256: document.sha256,
    signature_storage_path: signaturePath,
    signature_sha256: signatureSha,
    signer_ip: ip,
    signer_user_agent: req.headers.get('user-agent') || '',
    device_info: { ...(body.device_info && typeof body.device_info === 'object' ? body.device_info : {}), document_opened: true },
  })
  if (evidenceError) {
    await admin.storage.from('approval-signatures').remove([signaturePath])
    throw new Error(evidenceError.message)
  }

  const userClient = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: `Bearer ${actor.token}` } },
    auth: { persistSession: false },
  })
  const { data: result, error: actionError } = await userClient.rpc('act_signature_step_v72', {
    p_step_id: step.id,
    p_evidence_id: evidenceId,
  })
  if (actionError) {
    await Promise.all([
      admin.from('approval_signature_evidence_v72').update({ revoked_at: new Date().toISOString() }).eq('id', evidenceId),
      admin.storage.from('approval-signatures').remove([signaturePath]),
    ])
    throw new Error(actionError.message)
  }
  let bundle = {
    signed_document_id: null as string | null,
    signed_document_sha256: null as string | null,
    signed_document_kind: null as string | null,
    bundle_document_id: null as string | null,
    bundle_sha256: null as string | null,
  }
  let bundleWarning: string | null = null
  try {
    bundle = await createSignedVersion(admin, String(step.case_id), result?.state !== 'completed')
  } catch (error) {
    bundleWarning = error instanceof Error ? error.message : String(error)
    await admin.from('approval_events_v71').insert({
      case_id: step.case_id,
      event_type: result?.state === 'completed' ? 'signed_bundle_failed' : 'signed_snapshot_failed',
      actor_employee_id: actor.employee.id,
      document_sha256: document.sha256,
      note: result?.state === 'completed'
        ? 'Podpisy jsou platně uložené, ale finální PDF se nepodařilo vytvořit.'
        : 'Podpis je platně uložený, ale průběžné podepsané PDF se nepodařilo vytvořit.',
      metadata: { error: bundleWarning },
    })
  }
  return { ...result, ...bundle, bundle_warning: bundleWarning, signature_sha256: signatureSha }
}

async function ensureSignedDocument(admin: Client, actor: any, body: any) {
  const caseId = String(body.case_id || '')
  if (!caseId) throw new Error('Chybí podpisový spis.')
  const { data: ownSteps, error } = await admin.from('approval_steps_v71')
    .select('id,status')
    .eq('case_id', caseId)
    .eq('assigned_employee_id', actor.employee.id)
  if (error) throw new Error(error.message)
  if (!ownSteps?.some((step: any) => step.status === 'signed')) throw new Error('Podepsaná verze je dostupná až po vašem podpisu.')
  return await createSignedVersion(admin, caseId, false)
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
    const actor = await actorFor(req, admin)
    if (!actor) return json({ error: 'Přístup odepřen.' }, 403)
    const body = await req.json()
    if (!['sign_document', 'ensure_signed_document'].includes(body.action)) return json({ error: 'Neznámá akce.' }, 400)
    const result = body.action === 'sign_document'
      ? await signApprovalDocument(req, admin, actor, body)
      : await ensureSignedDocument(admin, actor, body)
    return json({ ok: true, ...result })
  } catch (error) {
    console.error(error)
    return json({ error: error instanceof Error ? error.message : String(error) }, 500)
  }
})
