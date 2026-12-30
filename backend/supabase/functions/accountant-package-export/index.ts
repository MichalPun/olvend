import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { PDFDocument, StandardFonts, rgb } from 'https://esm.sh/pdf-lib@1.17.1'
import JSZip from 'npm:jszip@3.10.1'
import * as XLSX from 'npm:xlsx@0.18.5'
import { attachmentRank, evidenceRows, isPdfAttachment, moneyReceivedBatchXml, normalizedLinesForMoney, packageReadme, safeFileName } from './export-core.mjs'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { ...CORS, 'Content-Type': 'application/json' },
})

const bytesToHex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
const sha256 = async (bytes: Uint8Array) => bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
const dateOnly = (value: unknown, fallback = '') => String(value || fallback || '').slice(0, 10)
const roundMoney = (value: unknown) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100
const nowPragueParts = () => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
}).formatToParts(new Date()).reduce((result, part) => ({ ...result, [part.type]: part.value }), {} as Record<string, string>)

function packageNumber() {
  const part = nowPragueParts()
  const random = crypto.randomUUID().replace(/-/g, '').slice(0, 4).toUpperCase()
  return `UCT-${part.year}${part.month}${part.day}-${part.hour}${part.minute}${part.second}-${random}`
}

function worksheet(rows: Record<string, unknown>[], widths: number[]) {
  const sheet = XLSX.utils.json_to_sheet(rows)
  sheet['!cols'] = widths.map((wch) => ({ wch }))
  if (rows.length && sheet['!ref']) sheet['!autofilter'] = { ref: sheet['!ref'] }
  return sheet
}

function buildWorkbook(documents: any[], linesByInvoice: Map<string, any[]>, stampResults: Map<string, any>, generatedAt: string, moneyFiles: string[]) {
  const book = XLSX.utils.book_new()
  const overview = evidenceRows(documents, stampResults)
  const lineRows = documents.flatMap((document) => normalizedLinesForMoney(document, linesByInvoice.get(String(document.id)) || []).map((line, index) => ({
    'Evidenční číslo': document.internal_number,
    'Dodavatel': document.supplier_name,
    'Číslo dokladu': document.document_number,
    'Pořadí': Number(line.line_number || index + 1),
    'Kód dodavatele': line.supplier_item_code || '',
    'Popis položky': line.description || '',
    'Množství': Number(line.quantity || 0),
    'Jednotka': line.unit_code || '',
    'Cena za jednotku bez DPH': Number(line.unit_price_net || 0),
    'Sazba DPH %': Number(line.vat_rate || 0),
    'Bez DPH': Number(line.net_amount || 0),
    'DPH': Number(line.vat_amount || 0),
    'Celkem': Number(line.total_amount || 0),
    'Kategorie OLVEND': line.category_key || document.category || '',
  })))
  const totals = new Map<string, { count: number; net: number; vat: number; total: number }>()
  documents.forEach((document) => {
    const currency = String(document.currency || 'CZK')
    const current = totals.get(currency) || { count: 0, net: 0, vat: 0, total: 0 }
    current.count += 1
    current.net += Number(document.net_amount || 0)
    current.vat += Number(document.vat_amount || 0)
    current.total += Number(document.total_amount || 0)
    totals.set(currency, current)
  })
  const controlRows: Record<string, unknown>[] = [
    { 'Kontrola': 'Vygenerováno', 'Hodnota': generatedAt, 'Poznámka': 'OLVEND účetní portál' },
    { 'Kontrola': 'Počet faktur', 'Hodnota': documents.length, 'Poznámka': 'Shodný počet v Excelu, PDF a Money XML' },
    { 'Kontrola': 'Orazítkované PDF', 'Hodnota': [...stampResults.values()].filter((item) => item.stamped).length, 'Poznámka': 'Razítko obsahuje evidenční číslo OLVEND / Money' },
    { 'Kontrola': 'Money XML', 'Hodnota': moneyFiles.length, 'Poznámka': moneyFiles.join(', ') },
    { 'Kontrola': 'MD/D a předkontace', 'Hodnota': 'NEVYPLNĚNO', 'Poznámka': 'Doplní účetní v Money' },
  ]
  totals.forEach((value, currency) => controlRows.push({
    'Kontrola': `Součet ${currency}`,
    'Hodnota': value.total,
    'Poznámka': `${value.count} dokladů · základ ${value.net.toFixed(2)} · DPH ${value.vat.toFixed(2)}`,
  }))
  XLSX.utils.book_append_sheet(book, worksheet(overview, [19, 22, 30, 13, 16, 15, 13, 13, 18, 24, 55, 24, 9, 11, 15, 15, 15, 20, 42, 14, 32]), 'Přehled faktur')
  XLSX.utils.book_append_sheet(book, worksheet(lineRows, [19, 30, 22, 8, 18, 48, 12, 11, 22, 13, 15, 15, 15, 22]), 'Položky')
  XLSX.utils.book_append_sheet(book, worksheet(controlRows, [30, 24, 70]), 'Kontrola')
  return new Uint8Array(XLSX.write(book, { bookType: 'xlsx', type: 'array', compression: true }))
}

function asciiPdfText(value: unknown, fallback = '') {
  const normalized = String(value ?? fallback).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '?').trim()
  return normalized || fallback
}

async function stampPdf(source: Uint8Array, invoice: any) {
  const pdf = await PDFDocument.load(source, { updateMetadata: false })
  const page = pdf.getPages()[0]
  if (!page) throw new Error('PDF neobsahuje žádnou stránku.')
  const regular = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const { width, height } = page.getSize()
  const bandHeight = 42
  page.setSize(width, height + bandHeight)
  page.drawRectangle({ x: 0, y: height, width, height: bandHeight, color: rgb(0.985, 0.985, 0.99), borderColor: rgb(0.83, 0.05, 0.08), borderWidth: 1.5 })
  page.drawText('OLVEND / MONEY - EVIDENCNI CISLO:', { x: 14, y: height + 24, size: 8.5, font: regular, color: rgb(0.18, 0.2, 0.25) })
  page.drawText(asciiPdfText(invoice.internal_number), { x: 14, y: height + 8, size: 13, font: bold, color: rgb(0.83, 0.05, 0.08) })
  const supplierDocument = `DOKLAD DODAVATELE: ${asciiPdfText(invoice.document_number)}`
  const textWidth = regular.widthOfTextAtSize(supplierDocument, 8.5)
  page.drawText(supplierDocument, { x: Math.max(14, width - textWidth - 14), y: height + 12, size: 8.5, font: regular, color: rgb(0.18, 0.2, 0.25) })
  pdf.setProducer('OLVEND Finance')
  pdf.setCreator('OLVEND Finance')
  pdf.setSubject(`Evidenční číslo OLVEND / Money: ${invoice.internal_number}`)
  return new Uint8Array(await pdf.save({ useObjectStreams: false }))
}

async function authorize(req: Request, admin: ReturnType<typeof createClient>) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim()
  if (!token) throw Object.assign(new Error('Chybí přihlášení.'), { status: 401 })
  const { data: authData, error: authError } = await admin.auth.getUser(token)
  if (authError || !authData.user) throw Object.assign(new Error('Přihlášení není platné.'), { status: 401 })
  const user = authData.user
  const { data: employee } = await admin.from('employees').select('id,role,active').eq('auth_user_id', user.id).maybeSingle()
  if (employee?.active !== false && /(admin|manager|manaž|manaz|vedouc|majitel|finance|accountant|účet|ucet)/i.test(String(employee?.role || ''))) {
    return { authUserId: user.id, actorId: employee.id, kind: 'internal' }
  }
  const today = new Date().toISOString().slice(0, 10)
  const { data: portal } = await admin.from('finance_portal_users').select('id,active,access_from,access_until').eq('auth_user_id', user.id).maybeSingle()
  if (!portal?.active || (portal.access_from && portal.access_from > today) || (portal.access_until && portal.access_until < today)) {
    throw Object.assign(new Error('Účet nemá přístup k účetním podkladům.'), { status: 403 })
  }
  return { authUserId: user.id, actorId: null, kind: 'accountant' }
}

async function handlePortalAction(action: string, payload: any, actor: { kind: string }, admin: ReturnType<typeof createClient>) {
  if (action === 'scope') return json({ ok: true, scope: actor.kind })

  if (action === 'bootstrap') {
    const [{ data: ready, error: readyError }, { data: packages, error: packagesError }] = await Promise.all([
      admin.from('finance_accountant_workbench_v2').select('*').eq('queue_status', 'ready').order('ready_at'),
      admin.from('finance_accounting_packages').select('*').neq('status', 'draft').order('period_end', { ascending: false }).limit(36),
    ])
    if (readyError) throw new Error(readyError.message)
    if (packagesError) throw new Error(packagesError.message)
    return json({ ok: true, scope: actor.kind, ready: ready || [], packages: packages || [] })
  }

  if (action === 'package_detail') {
    const packageId = Number(payload?.package_id)
    if (!Number.isInteger(packageId) || packageId <= 0) throw Object.assign(new Error('Neplatný účetní balíček.'), { status: 400 })
    const { data, error } = await admin.rpc('finance_get_accounting_package_v1', { p_package_id: packageId })
    if (error) throw new Error(error.message)
    if (!data?.package) throw Object.assign(new Error('Účetní balíček nebyl nalezen.'), { status: 404 })
    return json({ ok: true, ...data })
  }

  if (action === 'download_existing') {
    const packageId = Number(payload?.package_id)
    if (!Number.isInteger(packageId) || packageId <= 0) throw Object.assign(new Error('Neplatný účetní balíček.'), { status: 400 })
    const { data: audit, error: auditError } = await admin.rpc('finance_accountant_package_downloaded_v2', { p_package_id: packageId })
    if (auditError) throw new Error(auditError.message)
    const { data: signed, error: signedError } = await admin.storage.from('finance-private').createSignedUrl(audit.storage_path, 300, { download: audit.file_name })
    if (signedError || !signed?.signedUrl) throw new Error(signedError?.message || 'Odkaz ke stažení se nepodařilo vytvořit.')
    return json({ ok: true, package: audit, signed_url: signed.signedUrl, file_name: audit.file_name })
  }

  throw Object.assign(new Error('Neznámá operace účetního portálu.'), { status: 400 })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405)
  const supabaseUrl = Deno.env.get('SUPABASE_URL') || ''
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
  if (!supabaseUrl || !serviceRoleKey) return json({ error: 'Chybí serverová konfigurace.' }, 500)
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } })
  let uploadedPath = ''
  try {
    const actor = await authorize(req, admin)
    const payload = await req.json().catch(() => ({}))
    const action = String(payload?.action || 'export')
    if (action !== 'export') return await handlePortalAction(action, payload, actor, admin)
    const requestedIds = Array.from(new Set((Array.isArray(payload?.invoice_ids) ? payload.invoice_ids : []).map(Number).filter((id) => Number.isInteger(id) && id > 0)))
    let queueQuery = admin.from('finance_accountant_queue_v2').select('invoice_id,status').eq('status', 'ready').order('ready_at')
    if (requestedIds.length) queueQuery = queueQuery.in('invoice_id', requestedIds)
    const { data: queueRows, error: queueError } = await queueQuery
    if (queueError) throw new Error(queueError.message)
    const invoiceIds = (queueRows || []).map((row) => Number(row.invoice_id))
    if (!invoiceIds.length) throw Object.assign(new Error('Žádná faktura už nečeká na předání účetní.'), { status: 409 })
    if (requestedIds.length && invoiceIds.length !== requestedIds.length) throw Object.assign(new Error('Některá vybraná faktura už byla převzata nebo vrácena.'), { status: 409 })

    const [{ data: invoices, error: invoiceError }, { data: lines, error: lineError }, { data: attachments, error: attachmentError }, { data: companySetting }] = await Promise.all([
      admin.from('finance_received_invoices').select('id,internal_number,supplier_name,supplier_company_id,supplier_tax_id,document_number,document_type,issue_date,taxable_date,due_date,document_period_from,document_period_to,source_received_at,currency,exchange_rate,net_amount,vat_amount,total_amount,variable_symbol,constant_symbol,specific_symbol,category,category_key,cost_center,operational_summary,payment_status,paid_at,requires_physical_receipt').in('id', invoiceIds).order('taxable_date').order('internal_number'),
      admin.from('finance_invoice_lines_v2').select('invoice_id,line_number,supplier_item_code,description,quantity,unit_code,unit_price_net,net_amount,vat_rate,vat_amount,total_amount,category_key').in('invoice_id', invoiceIds).order('invoice_id').order('line_number'),
      admin.from('finance_invoice_attachments').select('invoice_id,storage_bucket,storage_path,file_name,mime_type,size_bytes,sha256,id').in('invoice_id', invoiceIds).eq('kind', 'original').order('id'),
      admin.from('app_settings').select('value').eq('key', 'company_profile').maybeSingle(),
    ])
    if (invoiceError) throw new Error(invoiceError.message)
    if (lineError) throw new Error(lineError.message)
    if (attachmentError) throw new Error(attachmentError.message)
    if ((invoices || []).length !== invoiceIds.length) throw new Error('Některá faktura se nepodařila načíst.')
    const attachmentByInvoice = new Map<string, any>()
    ;(attachments || []).forEach((attachment) => {
      const key = String(attachment.invoice_id)
      const current = attachmentByInvoice.get(key)
      if (!current || attachmentRank(attachment) > attachmentRank(current)) attachmentByInvoice.set(key, attachment)
    })
    for (const invoice of invoices || []) if (!attachmentByInvoice.has(String(invoice.id))) throw new Error(`Faktura ${invoice.internal_number} nemá originál.`)
    const linesByInvoice = new Map<string, any[]>()
    ;(lines || []).forEach((line) => {
      const key = String(line.invoice_id)
      if (!linesByInvoice.has(key)) linesByInvoice.set(key, [])
      linesByInvoice.get(key)!.push(line)
    })
    for (const invoice of invoices || []) {
      const exportLines = normalizedLinesForMoney(invoice, linesByInvoice.get(String(invoice.id)) || [])
      const exportTotal = roundMoney(exportLines.reduce((sum: number, line: any) => sum + Number(line.net_amount || 0) + Number(line.vat_amount || 0), 0))
      if (Math.abs(exportTotal - roundMoney(invoice.total_amount)) >= 0.005) {
        throw new Error(`Kontrola částky ${invoice.internal_number} selhala: položky ${exportTotal.toFixed(2)}, k úhradě ${Number(invoice.total_amount).toFixed(2)}.`)
      }
      if (!dateOnly(invoice.taxable_date, invoice.issue_date).match(/^\d{4}-\d{2}-\d{2}$/)) {
        throw new Error(`Faktura ${invoice.internal_number} nemá datum pro určení účetního roku.`)
      }
    }

    const zip = new JSZip()
    const stampResults = new Map<string, any>()
    for (const invoice of invoices || []) {
      const attachment = attachmentByInvoice.get(String(invoice.id))
      const { data: original, error: originalError } = await admin.storage.from(attachment.storage_bucket || 'finance-private').download(attachment.storage_path)
      if (originalError || !original) throw new Error(`Originál ${invoice.internal_number} nelze načíst: ${originalError?.message || 'soubor chybí'}`)
      const source = new Uint8Array(await original.arrayBuffer())
      const base = `${safeFileName(invoice.internal_number)}-${safeFileName(invoice.supplier_name, 'dodavatel')}`
      let note = 'U dokladu je k dispozici originál v jiném formátu než PDF.'
      if (isPdfAttachment(attachment)) {
        try {
          const stamped = await stampPdf(source, invoice)
          const fileName = `${base}-evidence.pdf`
          zip.file(`02_FAKTURY_ORAZITKOVANE/${fileName}`, stamped)
          stampResults.set(String(invoice.id), { stamped: true, fileName })
          continue
        } catch (error) {
          note = error instanceof Error && error.message.startsWith('Input document to `PDFDocument.load` is encrypted.')
            ? 'Originální PDF je chráněné a nelze do něj vložit razítko.'
            : 'Do originálního PDF se nepodařilo vložit razítko.'
        }
      }
      const originalName = `${base}-${safeFileName(attachment.file_name, 'original')}`
      zip.file(`03_ORIGINALY_NEORAZITKOVANE/${originalName}`, source)
      stampResults.set(String(invoice.id), { stamped: false, fileName: originalName, error: note })
    }

    const company = companySetting?.value || {}
    const groups = new Map<string, any[]>()
    ;(invoices || []).forEach((invoice) => {
      const year = dateOnly(invoice.taxable_date, invoice.issue_date).slice(0, 4)
      if (!groups.has(year)) groups.set(year, [])
      groups.get(year)!.push(invoice)
    })
    const exportDate = new Date().toISOString().slice(0, 10)
    const moneyFiles: string[] = []
    groups.forEach((yearDocuments, year) => {
      const fileName = `OLVEND_prijate_${year}.xml`
      moneyFiles.push(fileName)
      zip.file(`01_MONEY/${fileName}`, moneyReceivedBatchXml(yearDocuments, linesByInvoice, company, exportDate))
    })
    const generatedAt = new Date().toISOString()
    zip.file('00_PREHLED.xlsx', buildWorkbook(invoices || [], linesByInvoice, stampResults, generatedAt, moneyFiles))
    const numberValue = packageNumber()
    zip.file('README.txt', packageReadme(numberValue, (invoices || []).length, moneyFiles))
    const zipBytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } })
    const checksum = await sha256(zipBytes)
    const dates = (invoices || []).map((invoice) => dateOnly(invoice.taxable_date, invoice.issue_date)).filter(Boolean).sort()
    const periodStart = dates[0] || exportDate
    const periodEnd = dates[dates.length - 1] || exportDate
    const manifest = {
      generated_at: generatedAt,
      generated_by: actor.kind,
      invoice_ids: invoiceIds,
      invoice_numbers: Object.fromEntries((invoices || []).map((invoice) => [invoice.id, invoice.internal_number])),
      money_xml_files: moneyFiles,
      stamped_count: [...stampResults.values()].filter((item) => item.stamped).length,
      unstamped_count: [...stampResults.values()].filter((item) => !item.stamped).length,
      sha256: checksum,
      size_bytes: zipBytes.byteLength,
      official_money_format: '_FP / SeznamFaktPrij',
      includes_md_d: false,
    }
    if (payload?.dry_run === true) {
      return json({ ok: true, dry_run: true, package_number: numberValue, period_start: periodStart, period_end: periodEnd, manifest })
    }
    uploadedPath = `accountant-packages/${exportDate.slice(0, 4)}/${numberValue}.zip`
    const { error: uploadError } = await admin.storage.from('finance-private').upload(uploadedPath, zipBytes, { contentType: 'application/zip', upsert: false })
    if (uploadError) throw new Error(uploadError.message)
    const { data: signed, error: signedError } = await admin.storage.from('finance-private').createSignedUrl(uploadedPath, 300, { download: `${numberValue}.zip` })
    if (signedError || !signed?.signedUrl) throw new Error(signedError?.message || 'Odkaz ke stažení se nepodařilo vytvořit.')
    const { data: finalized, error: finalizeError } = await admin.rpc('finance_finalize_accounting_package_v2', {
      p_package_number: numberValue,
      p_period_start: periodStart,
      p_period_end: periodEnd,
      p_invoice_ids: invoiceIds,
      p_storage_path: uploadedPath,
      p_sha256: checksum,
      p_money_xml_files: moneyFiles,
      p_manifest: manifest,
      p_created_by: actor.actorId,
    })
    if (finalizeError) throw new Error(finalizeError.message)
    uploadedPath = ''
    return json({ ok: true, package: finalized, signed_url: signed.signedUrl, file_name: `${numberValue}.zip`, manifest })
  } catch (error) {
    if (uploadedPath) {
      try { await admin.storage.from('finance-private').remove([uploadedPath]) } catch { /* best-effort rollback */ }
    }
    const status = Number((error as { status?: number })?.status || 500)
    return json({ error: error instanceof Error ? error.message : String(error) }, status)
  }
})
