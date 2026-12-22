import type { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { PDFDocument, rgb } from 'https://esm.sh/pdf-lib@1.17.1'
import fontkit from 'https://esm.sh/@pdf-lib/fontkit@1.1.1'

const APP_URL = Deno.env.get('APP_PUBLIC_URL') || 'https://olvend.onrender.com'
const SIGNED_RENDER_VERSION = 'v74-signature-on-document-line'

type Client = ReturnType<typeof createClient>

export const employeeName = (employee: any) => [employee?.name, employee?.surname].filter(Boolean).join(' ')
const cleanName = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
export const digest = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('')

type SignaturePlacement = { pageIndex: number; x: number; y: number; width: number; height: number; nameBaseline?: number }

function signaturePlacementFor(caseRow: any, step: any, sourcePageCount: number): SignaturePlacement | null {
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
      nameBaseline: typeof configured.name_baseline === 'number' ? configured.name_baseline : undefined,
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
  if (title.includes('podpisovy a schvalovaci rad olmika 2026') || policyCode.includes('psr-01/2026')) {
    const xBySequence: Record<number, number> = { 1: 63, 2: 225, 3: 388 }
    const x = xBySequence[Number(step.sequence_no)]
    if (Number.isFinite(x)) return { pageIndex: sourcePageCount - 1, x, y: 100, width: 145, height: 48 }
  }
  return null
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

export async function createSignedVersion(admin: Client, caseId: string, forceSnapshot = false, requireFinal = false) {
  const { data: caseRow, error: caseError } = await admin.from('approval_cases_v71').select('*').eq('id', caseId).single()
  if (caseError || !caseRow) throw new Error(caseError?.message || 'Podpisový spis nebyl nalezen.')
  const isFinal = caseRow.state === 'completed'
  if (requireFinal && !isFinal) throw new Error('Spis dosud nemá uzavřené podpisy.')
  const immutableFinal = isFinal && caseRow.case_type === 'board_contract' && Boolean(caseRow.subject_employee_id)
  const documentKind = isFinal ? 'signed_bundle' : 'signed_snapshot'
  const caseMetadata = caseRow.metadata && typeof caseRow.metadata === 'object' ? caseRow.metadata : {}

  const { data: existingRows, error: existingError } = await admin.from('approval_case_documents_v71')
    .select('id,sha256,storage_path')
    .eq('case_id', caseId)
    .eq('document_kind', documentKind)
    .order('created_at', { ascending: false })
    .limit(1)
  if (existingError) throw new Error(existingError.message)
  const existing = existingRows?.[0]
  const hasCurrentRender = caseMetadata.signed_render_version === SIGNED_RENDER_VERSION
  if (existing && (immutableFinal || (hasCurrentRender && (isFinal || !forceSnapshot)))) return {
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
  const sourceBytes = new Uint8Array(await storedSource.arrayBuffer())
  if (await digest(sourceBytes) !== source.sha256) throw new Error('Zdrojové PDF neodpovídá uloženému otisku.')
  const pdf = await PDFDocument.load(sourceBytes, { updateMetadata: false })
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
    if (!evidence || evidence.case_id !== caseId || evidence.step_id !== step.id || evidence.document_id !== source.id ||
        evidence.employee_id !== step.acted_by_employee_id || evidence.document_sha256 !== source.sha256 ||
        !evidence.used_at || evidence.revoked_at) throw new Error('Chybí platný podpisový důkaz pro tuto verzi PDF.')
    if (y < 205) {
      page = pdf.addPage([595.28, 841.89])
      y = 770
    }
    page.drawRectangle({ x: 45, y: y - 118, width: 505, height: 126, borderColor: rgb(218 / 255, 224 / 255, 231 / 255), borderWidth: 1 })
    const signerName = employeeName(employee) || evidence.typed_name
    page.drawText(signerName, { x: 58, y: y - 18, size: 13, font: bold, color: dark })
    page.drawText(String(step.assigned_role || 'podepisující'), { x: 58, y: y - 34, size: 8, font: regular, color: muted })
    page.drawText(`Podepsáno: ${new Date(step.acted_at).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' })}`, { x: 58, y: y - 52, size: 8.5, font: regular, color: dark })
    page.drawText(`Metoda: ruční podpis v ověřeném účtu OLVEND`, { x: 58, y: y - 68, size: 8.5, font: regular, color: dark })
    const { data: signatureFile, error: signatureError } = await admin.storage.from('approval-signatures').download(evidence.signature_storage_path)
    if (signatureError || !signatureFile) throw new Error('Nepodařilo se načíst obrázek podpisu.')
    const signatureBytes = new Uint8Array(await signatureFile.arrayBuffer())
    if (await digest(signatureBytes) !== evidence.signature_sha256) throw new Error('Obrázek podpisu neodpovídá uloženému otisku.')
    const signatureImage = await pdf.embedPng(signatureBytes)
    const placement = signaturePlacementFor(caseRow, step, sourcePageCount)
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
      if (placement.nameBaseline !== undefined && placement.nameBaseline >= 0 &&
          placement.nameBaseline < sourcePage.getHeight() - 10) {
        const nameWidth = bold.widthOfTextAtSize(signerName, 10)
        const size = nameWidth > placement.width ? 10 * placement.width / nameWidth : 10
        sourcePage.drawText(signerName, {
          x: placement.x + (placement.width - bold.widthOfTextAtSize(signerName, size)) / 2,
          y: placement.nameBaseline, size, font: bold, color: dark,
        })
      }
    }
    const scale = Math.min(150 / signatureImage.width, 48 / signatureImage.height)
    page.drawImage(signatureImage, { x: 370, y: y - 82, width: signatureImage.width * scale, height: signatureImage.height * scale })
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
  let signedBytes = await pdf.save({ useObjectStreams: false })
  const fileName = `${cleanName(source.file_name.replace(/\.pdf$/i, ''))}-${isFinal ? 'podepsano' : `podepsano-${steps.length}z`}.pdf`
  const storagePath = `${caseId}/${isFinal ? 'signed' : 'signed-snapshots'}/${immutableFinal ? 'final' : Date.now()}-${fileName}`
  const { error: uploadError } = await admin.storage.from('approval-documents').upload(storagePath, signedBytes, { contentType: 'application/pdf', upsert: false })
  if (uploadError) {
    if (!immutableFinal) throw new Error(uploadError.message)
    const { data: saved } = await admin.storage.from('approval-documents').download(storagePath)
    if (!saved) throw new Error(uploadError.message)
    signedBytes = new Uint8Array(await saved.arrayBuffer())
  }
  const signedSha = await digest(signedBytes)
  const { data: created, error: bundleError } = await admin.from('approval_case_documents_v71').insert({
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
  let bundle = created
  if (bundleError && immutableFinal && bundleError.code === '23505') {
    const { data: saved } = await admin.from('approval_case_documents_v71').select('id,sha256')
      .eq('case_id', caseId).eq('document_kind', documentKind).eq('storage_path', storagePath).eq('sha256', signedSha).maybeSingle()
    bundle = saved
  }
  if (!bundle) {
    if (!immutableFinal) await admin.storage.from('approval-documents').remove([storagePath])
    throw new Error(bundleError?.message || 'Podepsané PDF se nepodařilo připojit ke spisu.')
  }
  const metadataKey = isFinal ? 'signed_bundle_document_id' : 'latest_signed_snapshot_document_id'
  await Promise.all([
    admin.from('approval_cases_v71').update({ metadata: { ...caseMetadata, [metadataKey]: bundle.id, source_document_sha256: source.sha256, signed_render_version: SIGNED_RENDER_VERSION } }).eq('id', caseId),
    created && admin.from('approval_events_v71').insert({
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
