import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { PDFDocument, rgb } from 'https://esm.sh/pdf-lib@1.17.1'
import fontkit from 'https://esm.sh/@pdf-lib/fontkit@1.1.1'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { ...CORS, 'Content-Type': 'application/json' },
})
const APP_URL = Deno.env.get('APP_PUBLIC_URL') || 'https://olvend.onrender.com'
const CONSENT_VERSION = 'approval-signature-v72'
const SIGNED_RENDER_VERSION = 'v75-signature-slot-by-signer'

type Client = ReturnType<typeof createClient>

const employeeName = (employee: any) => [employee?.name, employee?.surname].filter(Boolean).join(' ')
const normalizedName = (value: unknown) => String(value || '').toLocaleLowerCase('cs-CZ').replace(/\s+/g, ' ').trim()
const cleanName = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
const digest = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('')

type SignaturePlacement = { pageIndex: number; x: number; y: number; width: number; height: number }

function signaturePlacementFor(caseRow: any, step: any, sourcePageCount: number, employee?: any): SignaturePlacement | null {
  const metadata = caseRow?.metadata && typeof caseRow.metadata === 'object' ? caseRow.metadata : {}
  const placements = metadata.signature_placements && typeof metadata.signature_placements === 'object'
    ? metadata.signature_placements
    : {}
  const configured = placements[String(step.sequence_no)]
    || placements[String(step.assigned_role || '')]
    || placements[String(step.acted_by_employee_id || '')]
  if (configured && typeof configured === 'object') {
    const placement = {
      pageIndex: Number(configured.page_index ?? configured.pageIndex),
      x: Number(configured.x),
      y: Number(configured.y),
      width: Number(configured.width),
      height: Number(configured.height),
    }
    if (
      Number.isInteger(placement.pageIndex)
      && placement.pageIndex >= 0
      && placement.pageIndex < sourcePageCount
      && [placement.x, placement.y, placement.width, placement.height].every(Number.isFinite)
      && placement.width > 0
      && placement.height > 0
    ) return placement
  }

  const title = cleanName(String(caseRow?.title || '')).toLowerCase()
  const policyCode = cleanName(String(caseRow?.policy_code || metadata.policy_code || '')).toLowerCase()
  if (title.includes('podpisovy-a-schvalovaci-rad-olmika-2026') || policyCode.includes('psr-01-2026')) {
    const signer = cleanName(employeeName(employee)).toLowerCase()
    const x = String(step.assigned_role || '') === 'chair' || signer.includes('michal-puncochar')
      ? 63
      : signer.includes('oldrich-puncochar')
        ? 225
        : signer.includes('lukas-urbanek')
          ? 388
          : undefined
    if (typeof x === 'number' && Number.isFinite(x)) return { pageIndex: sourcePageCount - 1, x, y: 100, width: 145, height: 48 }
  }
  return null
}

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

async function loadFonts() {
  const [regular, bold] = await Promise.all([
    fetch(`${APP_URL}/assets/fonts/Aptos-Narrow.ttf`),
    fetch(`${APP_URL}/assets/fonts/Aptos-Narrow-Bold.ttf`),
  ])
  if (!regular.ok || !bold.ok) throw new Error('Nepodařilo se načíst písmo podpisové doložky.')
  return {
    regular: new Uint8Array(await regular.arrayBuffer()),
    bold: new Uint8Array(await bold.arrayBuffer()),
  }
}

async function createSignedVersion(admin: Client, caseId: string, forceSnapshot = false) {
  const { data: caseRow, error: caseError } = await admin.from('approval_cases_v71').select('*').eq('id', caseId).single()
  if (caseError || !caseRow) throw new Error(caseError?.message || 'Podpisový spis nebyl nalezen.')
  const isFinal = caseRow.state === 'completed'
  const documentKind = isFinal ? 'signed_bundle' : 'signed_snapshot'
  const caseMetadata = caseRow.metadata && typeof caseRow.metadata === 'object' ? caseRow.metadata : {}

  const { data: existingRows } = await admin.from('approval_case_documents_v71')
    .select('id,sha256,storage_path')
    .eq('case_id', caseId)
    .eq('document_kind', documentKind)
    .order('created_at', { ascending: false })
    .limit(1)
  const existing = existingRows?.[0]
  const hasCurrentRender = caseMetadata.signed_render_version === SIGNED_RENDER_VERSION
  if (existing && hasCurrentRender && (isFinal || !forceSnapshot)) return {
    signed_document_id: existing.id,
    signed_document_sha256: existing.sha256,
    signed_document_kind: documentKind,
    bundle_document_id: isFinal ? existing.id : null,
    bundle_sha256: isFinal ? existing.sha256 : null,
  }

  const [{ data: source, error: sourceError }, { data: steps, error: stepsError }] = await Promise.all([
    admin.from('approval_case_documents_v71').select('*').eq('case_id', caseId).eq('document_kind', 'primary').single(),
    admin.from('approval_steps_v71').select('*').eq('case_id', caseId).eq('status', 'signed').order('acted_at'),
  ])
  if (sourceError || stepsError || !source) throw new Error(sourceError?.message || stepsError?.message || 'Chybí zdrojový dokument.')
  if (!steps?.length) throw new Error('Ve spisu nejsou žádné dokončené podpisy.')

  const evidenceIds = steps.map((step: any) => step.signature_evidence_id).filter(Boolean)
  const employeeIds = steps.map((step: any) => step.acted_by_employee_id).filter(Boolean)
  const [{ data: evidences, error: evidenceError }, { data: employees, error: employeeError }] = await Promise.all([
    admin.from('approval_signature_evidence_v72').select('*').in('id', evidenceIds),
    admin.from('employees').select('id,name,surname').in('id', employeeIds),
  ])
  if (evidenceError || employeeError) throw new Error(evidenceError?.message || employeeError?.message)
  const evidenceById = new Map((evidences || []).map((row: any) => [String(row.id), row]))
  const employeeById = new Map((employees || []).map((row: any) => [String(row.id), row]))

  const { data: storedSource, error: downloadError } = await admin.storage.from('approval-documents').download(source.storage_path)
  if (downloadError || !storedSource) throw new Error(downloadError?.message || 'Zdrojové PDF se nepodařilo načíst.')
  const pdf = await PDFDocument.load(new Uint8Array(await storedSource.arrayBuffer()), { updateMetadata: false })
  const sourcePageCount = pdf.getPageCount()
  pdf.registerFontkit(fontkit)
  const fonts = await loadFonts()
  const regular = await pdf.embedFont(fonts.regular, { subset: true })
  const bold = await pdf.embedFont(fonts.bold, { subset: true })
  const dark = rgb(23 / 255, 33 / 255, 43 / 255)
  const muted = rgb(95 / 255, 107 / 255, 124 / 255)
  const red = rgb(213 / 255, 16 / 255, 26 / 255)
  let page = pdf.addPage([595.28, 841.89])
  let y = 755
  page.drawRectangle({ x: 0, y: 807, width: 595.28, height: 35, color: dark })
  page.drawText('OLVEND · PODPISOVÁ DOLOŽKA', { x: 45, y: 819, size: 11, font: bold, color: rgb(1, 1, 1) })
  page.drawText(isFinal ? 'Elektronické podpisy přesné verze dokumentu' : 'Průběžně podepsaná verze dokumentu', { x: 45, y: 778, size: 17, font: bold, color: dark })
  page.drawText(`Spis #${caseRow.case_number} · ${caseRow.title}`, { x: 45, y: y, size: 10, font: regular, color: muted, maxWidth: 505 })
  y -= 36

  for (const step of steps) {
    const evidence: any = evidenceById.get(String(step.signature_evidence_id))
    const employee: any = employeeById.get(String(step.acted_by_employee_id))
    if (!evidence) continue
    if (y < 205) {
      page = pdf.addPage([595.28, 841.89])
      y = 770
    }
    page.drawRectangle({ x: 45, y: y - 118, width: 505, height: 126, borderColor: rgb(218 / 255, 224 / 255, 231 / 255), borderWidth: 1 })
    page.drawText(employeeName(employee) || evidence.typed_name, { x: 58, y: y - 18, size: 13, font: bold, color: dark })
    page.drawText(String(step.assigned_role || 'podepisující'), { x: 58, y: y - 34, size: 8, font: regular, color: muted })
    page.drawText(`Podepsáno: ${new Date(step.acted_at).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' })}`, { x: 58, y: y - 52, size: 8.5, font: regular, color: dark })
    page.drawText(`Metoda: ruční podpis v ověřeném účtu OLVEND`, { x: 58, y: y - 68, size: 8.5, font: regular, color: dark })
    const { data: signatureFile, error: signatureError } = await admin.storage.from('approval-signatures').download(evidence.signature_storage_path)
    if (!signatureError && signatureFile) {
      const signatureImage = await pdf.embedPng(new Uint8Array(await signatureFile.arrayBuffer()))
      const placement = signaturePlacementFor(caseRow, step, sourcePageCount, employee)
      if (placement) {
        const sourcePage = pdf.getPage(placement.pageIndex)
        const lineScale = Math.min(placement.width / signatureImage.width, placement.height / signatureImage.height)
        const lineWidth = signatureImage.width * lineScale
        const lineHeight = signatureImage.height * lineScale
        sourcePage.drawImage(signatureImage, {
          x: placement.x + (placement.width - lineWidth) / 2,
          y: placement.y,
          width: lineWidth,
          height: lineHeight,
        })
      }
      const scale = Math.min(150 / signatureImage.width, 48 / signatureImage.height)
      page.drawImage(signatureImage, { x: 370, y: y - 82, width: signatureImage.width * scale, height: signatureImage.height * scale })
    }
    page.drawText(`Otisk podpisu: ${String(evidence.signature_sha256).slice(0, 24)}…`, { x: 58, y: y - 92, size: 7.5, font: regular, color: muted })
    page.drawText(`Důkazní záznam: ${evidence.id}`, { x: 58, y: y - 107, size: 7.5, font: regular, color: muted })
    y -= 142
  }

  if (y < 150) {
    page = pdf.addPage([595.28, 841.89])
    y = 760
  }
  page.drawRectangle({ x: 45, y: y - 72, width: 505, height: 72, borderColor: red, borderWidth: 1.2 })
  page.drawText('OTISK PŮVODNÍHO PODEPISOVANÉHO PDF SHA-256', { x: 58, y: y - 20, size: 8, font: bold, color: red })
  page.drawText(source.sha256, { x: 58, y: y - 43, size: 7.5, font: regular, color: dark })
  page.drawText(`Doložka vytvořena ${new Date().toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' })}.`, { x: 58, y: y - 59, size: 7.5, font: regular, color: muted })

  pdf.setTitle(`${caseRow.title} – podepsané vyhotovení`)
  pdf.setAuthor('OLMIKA s.r.o. · OLVEND')
  pdf.setSubject(`Podpisový spis #${caseRow.case_number}; zdroj SHA-256 ${source.sha256}`)
  const signedBytes = await pdf.save({ useObjectStreams: false })
  const signedSha = await digest(signedBytes)
  const fileName = `${cleanName(source.file_name.replace(/\.pdf$/i, ''))}-${isFinal ? 'podepsano' : `podepsano-${steps.length}z`}.pdf`
  const storagePath = `${caseId}/${isFinal ? 'signed' : 'signed-snapshots'}/${Date.now()}-${fileName}`
  const { error: uploadError } = await admin.storage.from('approval-documents').upload(storagePath, signedBytes, { contentType: 'application/pdf', upsert: false })
  if (uploadError) throw new Error(uploadError.message)
  const { data: bundle, error: bundleError } = await admin.from('approval_case_documents_v71').insert({
    case_id: caseId,
    document_kind: documentKind,
    title: `${caseRow.title} – ${isFinal ? 'finální podepsané vyhotovení' : `podepsaná verze (${steps.length} podpis${steps.length === 1 ? '' : 'y'})`}`,
    file_name: fileName,
    mime_type: 'application/pdf',
    storage_path: storagePath,
    sha256: signedSha,
    version: Math.max(1, steps.length),
    locked_at: new Date().toISOString(),
  }).select('id,sha256').single()
  if (bundleError) {
    await admin.storage.from('approval-documents').remove([storagePath])
    throw new Error(bundleError.message)
  }
  const metadataKey = isFinal ? 'signed_bundle_document_id' : 'latest_signed_snapshot_document_id'
  await Promise.all([
    admin.from('approval_cases_v71').update({ metadata: { ...caseMetadata, [metadataKey]: bundle.id, source_document_sha256: source.sha256, signed_render_version: SIGNED_RENDER_VERSION } }).eq('id', caseId),
    admin.from('approval_events_v71').insert({
      case_id: caseId,
      event_type: isFinal ? 'signed_bundle_created' : 'signed_snapshot_created',
      actor_employee_id: steps.at(-1)?.acted_by_employee_id || null,
      document_sha256: signedSha,
      note: isFinal
        ? 'Bylo vytvořeno finální uzamčené PDF s podpisovou doložkou.'
        : `Bylo vytvořeno průběžné PDF s ${steps.length} vloženým podpisem.`,
      metadata: { [metadataKey]: bundle.id, source_document_sha256: source.sha256, signed_step_count: steps.length, signed_render_version: SIGNED_RENDER_VERSION },
    }),
  ])
  return {
    signed_document_id: bundle.id,
    signed_document_sha256: bundle.sha256,
    signed_document_kind: documentKind,
    bundle_document_id: isFinal ? bundle.id : null,
    bundle_sha256: isFinal ? bundle.sha256 : null,
  }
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
