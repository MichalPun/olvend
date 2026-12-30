import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { PDFDocument, rgb } from 'https://esm.sh/pdf-lib@1.17.1'
import fontkit from 'https://esm.sh/@pdf-lib/fontkit@1.1.1'
import {
  describeContractDraft, describeEmploymentInformation, draftTypes, missingContractDraftFields,
  missingEmploymentInformationFields, renderContractDraft,
} from './contract-draft.mjs'
import { fillTaxDeclaration, showTaxDeclarationSigner } from './tax-declaration-layout.mjs'
import { drawSignatureAtRole } from './signature-placement.mjs'
import { sendHiringReviewNotice } from './hiring-review-notice.mjs'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
const APP_URL = Deno.env.get('APP_PUBLIC_URL') || 'https://olvend.onrender.com'
const TAX_FORM_2027 = 'https://financnisprava.gov.cz/assets/cs/prilohy/dt-databaze-aktualnich-danovych-tiskopis/5457_28.pdf'
const COMPANY = { name: 'OLMIKA s.r.o.', ico: '04579968', registeredAddress: 'Lidická 700/19, 602 00 Brno', workplace: 'Blučina 627, 664 56 Blučina' }

const hiringSigningActions = new Set(['list_role_signing', 'open_role_signing', 'open_signed_role_document', 'sign_role_document'])

async function actorFor(req: Request, admin: ReturnType<typeof createClient>, action: string) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim()
  if (!token) return null
  const { data: userData } = await admin.auth.getUser(token)
  if (!userData.user) return null
  const { data: employee } = await admin.from('employees').select('id,name,surname,email,auth_user_id,role,permissions,active').eq('auth_user_id', userData.user.id).maybeSingle()
  if (employee && employee.active !== false) {
    return { ...employee, can_manage_payroll: String(employee.role || '').toLowerCase() === 'admin' || employee.permissions?.payroll === true }
  }
  if (!hiringSigningActions.has(action) || !userData.user.app_metadata?.olvend_hiring_id) return null
  const { data: hiring, error } = await admin.rpc('payroll_verified_hiring_signer', {
    p_employee_id: null, p_auth_user_id: userData.user.id,
  }).maybeSingle()
  if (error || !hiring) return null
  const { data: person } = await admin.from('employees').select('id,name,surname')
    .eq('id', hiring.employee_id).eq('role', 'onboarding').is('auth_user_id', null).eq('active', true).maybeSingle()
  if (!person) return null
  return { ...person, auth_user_id: userData.user.id, can_manage_payroll: false, hiring_signer: true }
}

const hash = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('')
const cleanName = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
const dateCz = (value: unknown) => value ? new Date(`${String(value).slice(0, 10)}T12:00:00Z`).toLocaleDateString('cs-CZ', { timeZone: 'UTC' }) : ''
const money = (value: unknown) => `${Number(value || 0).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč`
const employeeName = (employee: any) => [employee?.name, employee?.surname].filter(Boolean).join(' ')
const CONTRACT_DOCUMENTS = new Set(['employment_contract', 'dpp', 'dpc', 'amendment', 'termination'])
const RESTRICTED_DELIVERY_DOCUMENTS = new Set(['wage_notice'])
const PAYROLL_READING_COPIES = 'payroll-reading-copies'

function bytesToBase64(bytes: Uint8Array) {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)))
  }
  return btoa(binary)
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

const htmlEscape = (value: unknown) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;')

async function sendSignedCopy(request: any, document: any, signedBytes: Uint8Array) {
  const resendApiKey = Deno.env.get('RESEND_API_KEY') || ''
  const emailFrom = Deno.env.get('EMAIL_FROM') || ''
  const email = String(request.delivery_email || '').trim().toLowerCase()
  if (!resendApiKey || !emailFrom) throw new Error('Na serveru chybí konfigurace e-mailové služby.')
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('V žádosti chybí platný soukromý e-mail zaměstnance.')
  const fileName = cleanName(String(document.file_name || document.title || 'podepsany-dokument').replace(/\.pdf$/i, '')) + '-podepsano.pdf'
  const withdrawalNotice = document.document_type === 'termination'
    ? ''
    : ' Do 7 dnů ode dne jeho doručení můžete od dokumentu písemně odstoupit, pokud jste ještě nezačal(a) plnit.'
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST', signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: `Bearer ${resendApiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': `payroll-signed-${request.id}`,
    },
    body: JSON.stringify({
      from: emailFrom,
      to: [email],
      subject: `Podepsané vyhotovení: ${document.title}`,
      html: `<p>Dobrý den,</p><p>v příloze zasíláme konečné podepsané vyhotovení dokumentu <strong>${htmlEscape(document.title)}</strong>, který jste elektronicky uzavřel(a) v zaměstnaneckém portálu OLVEND.</p><p>Dokument si prosím uschovejte.${withdrawalNotice}</p><p>S pozdravem<br>${htmlEscape(COMPANY.name)}</p>`,
      attachments: [{ filename: fileName, content: bytesToBase64(signedBytes), content_type: 'application/pdf' }],
    }),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok) throw new Error(String(result?.message || result?.error || 'E-mailová služba zprávu odmítla.'))
  if (typeof result?.id !== 'string' || !result.id) throw new Error('E-mailová služba nevrátila identifikátor zprávy.')
  return result.id
}

async function loadFonts() {
  const [regular, bold] = await Promise.all([
    fetch(`${APP_URL}/assets/fonts/Aptos-Narrow.ttf`),
    fetch(`${APP_URL}/assets/fonts/Aptos-Narrow-Bold.ttf`),
  ])
  if (!regular.ok || !bold.ok) throw new Error('Nepodařilo se načíst písmo pro personální PDF.')
  return { regular: new Uint8Array(await regular.arrayBuffer()), bold: new Uint8Array(await bold.arrayBuffer()) }
}

async function insertDocument(admin: ReturnType<typeof createClient>, payload: Record<string, unknown>, bytes: Uint8Array, fileName: string) {
  const employeeId = String(payload.employee_id)
  const path = `${employeeId}/${crypto.randomUUID()}-${cleanName(fileName)}`
  const digest = await hash(bytes)
  const { error: uploadError } = await admin.storage.from('payroll-employee-documents').upload(path, bytes, { contentType: 'application/pdf', upsert: false })
  if (uploadError) throw new Error(uploadError.message)
  const { data, error } = await admin.from('payroll_employee_documents').insert({
    ...payload, storage_bucket: 'payroll-employee-documents', storage_path: path, mime_type: 'application/pdf', file_name: fileName, file_sha256: digest,
  }).select().single()
  if (error) {
    await admin.storage.from('payroll-employee-documents').remove([path])
    throw Object.assign(new Error(error.message), { code: error.code })
  }
  return data
}

function fit(font: any, value: unknown, maxWidth: number, size = 8.5) {
  let text = String(value || '')
  while (text.length > 1 && font.widthOfTextAtSize(text, size) > maxWidth) text = `${text.slice(0, -2)}…`
  return text
}

async function buildTaxDeclaration(admin: ReturnType<typeof createClient>, employeeId: string, declarationId: string) {
  const [{ data: employee, error: employeeError }, { data: profile, error: profileError }, { data: declaration, error: declarationError }] = await Promise.all([
    admin.from('employees').select('id,name,surname').eq('id', employeeId).single(),
    admin.from('payroll_employee_profiles').select('*').eq('employee_id', employeeId).single(),
    admin.from('payroll_tax_declaration_versions').select('*').eq('id', declarationId).eq('employee_id', employeeId).single(),
  ])
  if (employeeError || profileError || declarationError) throw new Error(employeeError?.message || profileError?.message || declarationError?.message)
  if (declaration.status !== 'draft' || declaration.document_id) throw new Error('PDF lze připravit z rozpracovaného prohlášení bez dokumentu.')
  if (Number(declaration.tax_year) < 2027 || String(declaration.form_version) !== '28') throw new Error('Automatické PDF je nyní nastaveno pro oficiální vzor 28 od roku 2027.')
  if (declaration.other_employer_declaration) throw new Error('Zaměstnanec uvedl prohlášení u jiného plátce za stejné období.')
  const { data: children, error: childrenError } = await admin.from('payroll_tax_declaration_children').select('*').eq('declaration_version_id', declarationId).order('claim_order')
  if (childrenError) throw new Error(childrenError.message)
  const { data: choices, error: choicesError } = await admin.from('payroll_tax_self_service')
    .select('status,choice,from_month,taxpayer_credit,disability_level,ztp_p_credit,claims_children,student_credit')
    .eq('declaration_id', declarationId).maybeSingle()
  if (choicesError) throw new Error('Odpověď zaměstnance se nepodařilo ověřit.')
  if (choices) {
    if (choices.status !== 'reviewed' || choices.choice !== 'olmika') {
      throw new Error('Prohlášení vyžaduje zkontrolovanou odpověď zaměstnance pro OLMIKU.')
    }
    if (choices.from_month !== declaration.valid_from_month || choices.taxpayer_credit !== declaration.taxpayer_credit ||
        choices.disability_level !== declaration.disability_credit_level || choices.ztp_p_credit !== declaration.ztp_p_credit ||
        choices.student_credit !== declaration.student_credit || declaration.other_employer_declaration) {
      throw new Error('Údaje neodpovídají potvrzené odpovědi zaměstnance. Případnou změnu vraťte k doplnění.')
    }
    if (choices.claims_children !== Boolean(children?.some(child => child.claimed))) {
      throw new Error('Zkontrolujte evidenci dětí podle odpovědi zaměstnance.')
    }
  }

  if (children?.some(child => child.claimed)) {
    if (declaration.spouse_shared_household == null) throw new Error('U zvýhodnění na děti vyplňte, zda stejné děti v domácnosti vyživuje i druhý poplatník.')
    if (declaration.spouse_shared_household && (!declaration.statement_data?.spouse_name ||
        !declaration.statement_data?.spouse_national_id || !declaration.statement_data?.spouse_address ||
        declaration.spouse_claims_child_credit == null || declaration.spouse_employed == null ||
        (declaration.spouse_employed && (!declaration.spouse_employer_name || !declaration.spouse_employer_address)))) {
      throw new Error('Doplňte údaje druhého poplatníka, který vyživuje stejné děti.')
    }

  }

  const templateResponse = await fetch(TAX_FORM_2027)
  if (!templateResponse.ok) throw new Error('Oficiální tiskopis Finanční správy se nepodařilo načíst.')
  const templateBytes = new Uint8Array(await templateResponse.arrayBuffer())
  // The placement is calibrated against this exact edition of the official PDF.
  if (await hash(templateBytes) !== 'a9753171d6787f3c18d583c48a4ee9dd822ea47be6a94f98922fecd14d3cc632') {
    throw new Error('Oficiální tiskopis se změnil. Před vytvořením PDF ověřte rozložení nového vydání.')
  }
  let identity
  if (profile.tax_residency_code && profile.tax_residency_code.toUpperCase() !== 'CZ') {
    const { data: records, error } = await admin.from('payroll_identity_documents')
      .select('document_type,document_number,issuing_country_code').eq('employee_id', employeeId)
      .in('document_type', ['passport', 'id_card']).not('verified_at', 'is', null)
      .or(`valid_until.is.null,valid_until.gte.${new Date().toISOString().slice(0, 10)}`)
      .order('verified_at', { ascending: false }).limit(1)
    if (error) throw new Error('Nepodařilo se ověřit identifikační doklad daňového nerezidenta.')
    const record = records?.[0]
    if (record) identity = {
      label: record.document_type === 'passport' ? 'Cestovní pas' : 'Průkaz totožnosti',
      number: record.document_number, country: record.issuing_country_code,
    }
  }
  const doc = await PDFDocument.load(templateBytes, { updateMetadata: false })
  doc.registerFontkit(fontkit)
  const fonts = await loadFonts()
  const regular = await doc.embedFont(fonts.regular, { subset: true })
  const bold = await doc.embedFont(fonts.bold, { subset: true })
  fillTaxDeclaration(doc, { regular, bold }, { company: COMPANY, employee, profile, declaration, children: children || [], identity })
  doc.setTitle(`Prohlášení poplatníka ${declaration.tax_year} - ${employeeName(employee)}`); doc.setAuthor(COMPANY.name); doc.setSubject('MFin 25 5457 - vzor č. 28')
  const bytes = await doc.save({ useObjectStreams: false })
  const fileName = `Prohlaseni-poplatnika-${declaration.tax_year}-${cleanName(employeeName(employee))}-v${declaration.version_no}.pdf`
  const document = await insertDocument(admin, { employee_id: employeeId, document_type: 'tax_declaration', title: `Prohlášení poplatníka ${declaration.tax_year}`, tax_year: declaration.tax_year, version_no: declaration.version_no, lifecycle_state: 'prepared', effective_from: `${declaration.tax_year}-01-01`, effective_to: `${declaration.tax_year}-12-31`, template_code: 'MFin 25 5457', template_version: '28', generated_data: { declaration_id: declaration.id, source_url: TAX_FORM_2027, layout_version: 2, declaration_type: declaration.declaration_type } }, bytes, fileName)
  const { data: linked, error: updateError } = await admin.from('payroll_tax_declaration_versions')
    .update({ document_id: document.id, status: 'prepared' }).eq('id', declaration.id)
    .eq('status', 'draft').is('document_id', null).eq('updated_at', declaration.updated_at).select('id').maybeSingle()
  if (updateError || !linked) {
    const { error: removeError } = await admin.from('payroll_employee_documents').delete().eq('id', document.id)
    if (!removeError) await admin.storage.from(document.storage_bucket).remove([document.storage_path])
    throw new Error(updateError?.message || 'Prohlášení se během přípravy změnilo. Otevřete kartu znovu.')
  }
  return document
}

async function buildEmploymentDocument(admin: ReturnType<typeof createClient>, body: any) {
  const [{ data: employee, error: employeeError }, { data: profile, error: profileError }, { data: contract, error: contractError }] = await Promise.all([
    admin.from('employees').select('id,name,surname').eq('id', body.employee_id).single(),
    admin.from('payroll_employee_profiles').select('*').eq('employee_id', body.employee_id).single(),
    admin.from('payroll_employment_contracts').select('*').eq('id', body.contract_id).eq('employee_id', body.employee_id).single(),
  ])
  if (employeeError || profileError || contractError) throw new Error(employeeError?.message || profileError?.message || contractError?.message)
  if (contract.record_state !== 'locked') throw new Error('Dokument lze vytvářet pouze z uzamčeného pracovního vztahu.')
  if (contract.generate_contract_draft && draftTypes[contract.employment_kind as keyof typeof draftTypes]?.documentType === body.document_type) {
    throw new Error('Pro tento úvazek použijte automaticky připravený návrh v Dokumentech.')
  }
  const typeNames: Record<string, string> = { employment_contract: 'PRACOVNÍ SMLOUVA', dpp: 'DOHODA O PROVEDENÍ PRÁCE', dpc: 'DOHODA O PRACOVNÍ ČINNOSTI', amendment: 'DODATEK K PRACOVNÍMU VZTAHU', wage_notice: 'MZDOVÝ VÝMĚR', termination: 'DOHODA O UKONČENÍ PRACOVNÍHO VZTAHU' }
  const title = typeNames[body.document_type] || 'PERSONÁLNÍ DOKUMENT'
  const doc = await PDFDocument.create(); doc.registerFontkit(fontkit); const fonts = await loadFonts(); const regular = await doc.embedFont(fonts.regular, { subset: true }); const bold = await doc.embedFont(fonts.bold, { subset: true })
  const pageSize: [number, number] = [595.28, 841.89]; const dark = rgb(23 / 255, 33 / 255, 43 / 255); const muted = rgb(95 / 255, 107 / 255, 124 / 255); const red = rgb(213 / 255, 16 / 255, 26 / 255); const line = rgb(218 / 255, 224 / 255, 231 / 255)
  let page = doc.addPage(pageSize); let y = 790
  const text = (value: unknown, x: number, yy: number, size = 10, font = regular, color = dark) => page.drawText(String(value || ''), { x, y: yy, size, font, color })
  const paragraph = (value: string, yy: number, size = 10) => { const words = value.split(/\s+/); let lineText = ''; let cursor = yy; for (const word of words) { const candidate = lineText ? `${lineText} ${word}` : word; if (regular.widthOfTextAtSize(candidate, size) > 500) { text(lineText, 48, cursor, size); cursor -= size + 5; lineText = word } else lineText = candidate } if (lineText) text(lineText, 48, cursor, size); return cursor - size - 8 }
  const heading = (value: string) => { if (y < 110) { page = doc.addPage(pageSize); y = 790 } text(value, 48, y, 12, bold); y -= 22 }
  const field = (label: string, value: unknown) => { text(label.toUpperCase(), 48, y, 7.5, bold, muted); text(value || '—', 180, y - 1, 10, regular); y -= 22; page.drawLine({ start: { x: 48, y: y + 7 }, end: { x: 547, y: y + 7 }, thickness: 0.4, color: line }) }
  page.drawRectangle({ x: 0, y: 808, width: 595.28, height: 34, color: dark }); text('OLVEND · PERSONÁLNÍ DOKUMENT', 48, 820, 10, bold, rgb(1, 1, 1)); text('NÁVRH K PODPISU', 465, 820, 8, bold, rgb(1, 1, 1))
  text(title, 48, y, 22, bold); y -= 25; text(`Verze ${contract.version_no} · vytvořeno ${new Date().toLocaleDateString('cs-CZ')}`, 48, y, 9, regular, muted); y -= 32
  heading('Smluvní strany'); field('Zaměstnavatel', `${COMPANY.name}, IČO ${COMPANY.ico}, ${COMPANY.registeredAddress}`); field('Zaměstnanec', `${employeeName(employee)}, nar. ${dateCz(profile.birth_date)}, ${profile.street || ''}, ${profile.postal_code || ''} ${profile.city || ''}`)
  heading('Sjednané podmínky'); field('Druh pracovního vztahu', contract.employment_kind.toUpperCase()); field('Druh práce / pozice', contract.job_title); field('Místo výkonu práce', contract.workplace); field('Den nástupu / účinnost', dateCz(body.effective_from || contract.valid_from)); field('Doba trvání', contract.contract_term === 'indefinite' ? 'na dobu neurčitou' : contract.valid_to ? `do ${dateCz(contract.valid_to)}` : 'dle pracovního vztahu'); field('Rozsah pracovní doby', contract.weekly_hours != null ? `${contract.weekly_hours} hodin týdně, režim ${contract.work_pattern}` : 'dle sjednané dohody'); field('Mzda / odměna', `${money(contract.base_amount)} ${contract.pay_type === 'hourly' ? 'za hodinu' : contract.pay_type === 'task' ? 'úkolově' : 'měsíčně'}`); field('Výplatní termín', contract.payday_day ? `${contract.payday_day}. den následujícího měsíce` : 'dle interního mzdového předpisu'); field('Zkušební doba', contract.probation_until ? `do ${dateCz(contract.probation_until)}` : 'nesjednána')
  heading('Další ujednání'); y = paragraph(contract.work_description || 'Zaměstnanec bude vykonávat práci podle pokynů zaměstnavatele v rozsahu sjednaného druhu práce a dodržovat právní a interní předpisy vztahující se k vykonávané práci.', y); y = paragraph(contract.notice_terms || 'Pracovní vztah lze ukončit způsoby a za podmínek stanovených zákoníkem práce a sjednaným druhem pracovního vztahu.', y); y = paragraph('Zaměstnavatel poskytne zaměstnanci zákonné písemné informace o právech a povinnostech, které nejsou obsaženy v tomto dokumentu, ve lhůtě stanovené zákoníkem práce.', y)
  if (y < 180) { page = doc.addPage(pageSize); y = 760 }
  y -= 22; page.drawLine({ start: { x: 48, y }, end: { x: 547, y }, thickness: 0.8, color: line }); y -= 30; text('V __________________ dne ________________', 48, y); y -= 65; page.drawLine({ start: { x: 48, y }, end: { x: 250, y }, thickness: 0.8, color: dark }); page.drawLine({ start: { x: 345, y }, end: { x: 547, y }, thickness: 0.8, color: dark }); text('zaměstnavatel', 48, y - 15, 8, regular, muted); text('zaměstnanec', 345, y - 15, 8, regular, muted)
  doc.setTitle(`${title} - ${employeeName(employee)}`); doc.setAuthor(COMPANY.name); doc.setSubject(`Pracovní vztah ${contract.id}`)
  const bytes = await doc.save({ useObjectStreams: false }); const fileName = `${cleanName(title)}-${cleanName(employeeName(employee))}-v${contract.version_no}.pdf`
  return await insertDocument(admin, { employee_id: body.employee_id, contract_id: contract.id, document_type: body.document_type, title: body.title || `${title} - ${employeeName(employee)}`, version_no: contract.version_no, lifecycle_state: 'prepared', effective_from: body.effective_from || contract.valid_from, effective_to: contract.valid_to, template_code: `OLVEND-${body.document_type}`, template_version: '2027.1', generated_data: { contract_snapshot: contract, employer: COMPANY } }, bytes, fileName)
}

const contractTemplate = 'olmika_contract_v1'
const informationTemplate = 'olmika_employment_info_v1'
const draftDocuments = [
  { kind: 'contract', template: contractTemplate, snapshot: 'payroll_contract_draft_snapshot',
    fields: missingContractDraftFields, describe: describeContractDraft },
  { kind: 'information', template: informationTemplate, snapshot: 'payroll_employment_information_snapshot',
    fields: missingEmploymentInformationFields, describe: describeEmploymentInformation },
]

async function prepareContractDrafts(admin: ReturnType<typeof createClient>, actor: any, body: any) {
  let query = admin.from('payroll_employment_contracts').select('id,signed_on')
    .eq('employee_id', body.employee_id).eq('generate_contract_draft', true)
    .eq('current_version', true).is('parent_contract_id', null)
    .in('employment_kind', ['hpp', 'dpp']).in('record_state', ['draft', 'locked'])
    .neq('status', 'ended')
  if (body.contract_id) query = query.eq('id', body.contract_id)
  const { data: contracts, error: contractsError } = await query
  if (contractsError) throw new Error(contractsError.message)

  let assets: Promise<{ fonts: Awaited<ReturnType<typeof loadFonts>>, logo: Uint8Array }> | undefined
  const getAssets = () => assets ??= Promise.all([
    loadFonts(),
    fetch(`${APP_URL}/assets/olmika-payroll-logo.png`).then(async (response) => {
      if (!response.ok) throw new Error('Logo OLMIKA pro personální PDF se nepodařilo načíst.')
      return new Uint8Array(await response.arrayBuffer())
    }),
  ]).then(([fonts, logo]) => ({ fonts, logo }))

  const results = []
  const reviewNotices = []
  for (const { id, signed_on } of contracts || []) {
    const readyDocuments = new Map<string, string>()
    for (const draft of draftDocuments) {
      const result = await prepareEmploymentDraft(admin, actor, id, !signed_on, draft, getAssets)
      if (!result) continue
      results.push({ contract_id: id, kind: draft.kind, ...result })
      if (result.document_id && ['generated', 'unchanged'].includes(result.status)) {
        readyDocuments.set(draft.kind, result.document_id)
      }
    }
    const agreementId = readyDocuments.get('contract')
    const informationId = readyDocuments.get('information')
    if (agreementId && informationId) {
      const status = await sendHiringReviewNotice(admin, id, agreementId, informationId, {
        key: Deno.env.get('RESEND_API_KEY'),
        from: Deno.env.get('EMAIL_FROM'),
      })
      if (status) reviewNotices.push({ contract_id: id, status })
    }
  }
  return { results, review_notices: reviewNotices }
}

async function prepareEmploymentDraft(
  admin: ReturnType<typeof createClient>, actor: any, id: string, unsigned: boolean, draft: typeof draftDocuments[number],
  getAssets: () => Promise<{ fonts: Awaited<ReturnType<typeof loadFonts>>, logo: Uint8Array }>,
) {
  const { data: snapshot, error: sourceError } = await admin.rpc(draft.snapshot, { p_contract_id: id })
  if (sourceError) throw new Error(sourceError.message)
  if (!snapshot) return null
  const { source, fingerprint } = snapshot
  const information = draft.kind === 'information'
  const type = information ? 'other' : draftTypes[source.kind as keyof typeof draftTypes].documentType
  const { data: documents, error: documentsError } = await admin.from('payroll_employee_documents')
    .select('id,template_code,generated_data,lifecycle_state,version_no')
    .eq('contract_id', id).eq('document_type', type)
  if (documentsError) throw new Error(documentsError.message)
  const termsDocuments = (documents || []).filter(d => d.template_code === draft.template)
  if (!information && documents?.some(d =>
    ['sent_for_signature','signed'].includes(d.lifecycle_state)
    || (['draft','prepared'].includes(d.lifecycle_state) && d.template_code !== draft.template)
  )) return { status: 'existing' }
  const active = termsDocuments.filter(d => ['draft','prepared'].includes(d.lifecycle_state))
  const representatives = source.employer_representatives
  const missing = draft.fields(source)
  if (!representatives && (unsigned || Object.hasOwn(source, 'employer_representatives'))) {
    missing.push('oprávněného druhého jednatele za OLMIKU v pracovním vztahu')
  }
  if (missing.length) {
    if (information && active.length) {
      const { error } = await admin.from('payroll_employee_documents').update({ lifecycle_state: 'superseded' })
        .in('id', active.map((d) => d.id)).in('lifecycle_state', ['draft','prepared'])
      if (error) throw new Error(error.message)
    }
    return { status: 'incomplete', missing }
  }
  const previous = active.find((d) => d.generated_data?.source_fingerprint === fingerprint)
  if (previous) return { status: 'unchanged', document_id: previous.id }
  const { data: code, error: codeError } = await admin.rpc('payroll_reserve_contract_document_number', { p_contract_id: id })
  if (codeError) throw new Error(codeError.message)
  const model = draft.describe(source, code)
  const version = Math.max(0, ...termsDocuments.map(d => d.version_no)) + 1
  const edition = `${version}.0`
  const { bytes, signaturePlacements } = await renderContractDraft({ ...model, edition, representatives }, { PDFDocument, rgb, fontkit, ...await getAssets(), company: COMPANY })
  let document
  try {
    document = await insertDocument(admin, {
      employee_id: source.employee_id, contract_id: id, document_type: type,
      title: `${code} · ${model.label} · vydání ${edition}`, version_no: version,
      lifecycle_state: 'draft', effective_from: source.valid_from, effective_to: source.valid_to,
      template_code: draft.template, template_version: representatives ? '1.2' : '1.0',
      generated_data: {
        source_fingerprint: fingerprint, signature_placements: signaturePlacements,
        ...(representatives && { employer_representatives: representatives }),
      },
      updated_by: actor.id,
    }, bytes, `${code}_${cleanName(model.label)}_${cleanName(model.name)}_v${edition}.pdf`)
  } catch (error) {
    if ((error as { code?: string }).code !== '23505') throw error
    const { data: raced, error: raceError } = await admin.from('payroll_employee_documents')
      .select('id').eq('contract_id', id).eq('template_code', draft.template)
      .eq('generated_data->>source_fingerprint', fingerprint)
      .in('lifecycle_state', ['draft','prepared','sent_for_signature','signed']).maybeSingle()
    if (raceError || !raced) throw error
    return { status: 'unchanged', document_id: raced.id }
  }
  const { error: supersedeError } = await admin.from('payroll_employee_documents').update({ lifecycle_state: 'superseded' })
    .eq('contract_id', id).eq('template_code', draft.template)
    .in('lifecycle_state', ['draft','prepared']).lt('created_at', document.created_at)
  if (supersedeError) console.error('Could not supersede an earlier employment draft', supersedeError.code)
  return { status: 'generated', document_id: document.id }
}

async function prepareSigningRequest(admin: ReturnType<typeof createClient>, actor: any, body: any) {
  if (!actor.can_manage_payroll) throw new Error('Přístup k přípravě podpisu byl odepřen.')
  const { data: document, error: documentError } = await admin.from('payroll_employee_documents').select('*').eq('id', body.document_id).single()
  if (documentError || !document) throw new Error(documentError?.message || 'Dokument nebyl nalezen.')
  if (document.template_code === informationTemplate) {
    throw new Error('Zkontrolovanou písemnou informaci zaměstnanci samostatně předejte.')
  }
  if (document.document_type === 'amendment' || /^HPP_.*Dodatek_02_/i.test(document.file_name || '')) {
    throw new Error('Tento dodatek vystavte se samostatnými rolemi zaměstnance a zástupců OLMIKA.')
  }
  if (document.generated_data?.employer_representatives) {
    throw new Error('Použijte podpisové role jmenovitě uvedené ve smlouvě.')
  }
  if (document.lifecycle_state !== 'prepared') throw new Error('K podpisu lze předat pouze zkontrolovaný dokument ve stavu Připraveno.')
  if (RESTRICTED_DELIVERY_DOCUMENTS.has(document.document_type)) {
    throw new Error('Mzdový výměr nelze předat k obyčejnému podpisu v portálu. Vyžaduje samostatný režim doručení zaměstnavatelem podle § 334–335 zákoníku práce.')
  }
  const [{ data: profile, error: profileError }, { data: openRequest, error: requestLookupError }] = await Promise.all([
    admin.from('payroll_employee_profiles').select('personal_email').eq('employee_id', document.employee_id).maybeSingle(),
    admin.from('payroll_signing_requests').select('id').eq('document_id', document.id).in('status', ['prepared', 'sent', 'opened']).limit(1).maybeSingle(),
  ])
  if (profileError || requestLookupError) throw new Error(profileError?.message || requestLookupError?.message)
  if (openRequest) throw new Error('Pro tento dokument už existuje otevřená žádost o podpis.')
  const regime = CONTRACT_DOCUMENTS.has(document.document_type) ? 'contract_conclusion' : document.document_type === 'tax_declaration' ? 'tax_declaration' : 'other'
  const deliveryEmail = String(profile?.personal_email || '').trim().toLowerCase()
  if (regime === 'contract_conclusion' && !/^\S+@\S+\.\S+$/.test(deliveryEmail)) {
    throw new Error('Nejdříve doplňte do karty zaměstnance jeho soukromý e-mail. Na něj musí být po elektronickém uzavření zasláno vyhotovení dokumentu.')
  }
  const employerSignedAt = new Date().toISOString()
  const consent = regime === 'contract_conclusion'
    ? `Potvrzuji, že jsem celý dokument přečetl(a), souhlasím s jeho obsahem a elektronicky jej uzavírám. Současně potvrzuji, že ${deliveryEmail} je moje osobní elektronická adresa sdělená zaměstnavateli pro zaslání vyhotovení tohoto dokumentu.`
    : 'Potvrzuji, že jsem celý dokument přečetl(a), údaje jsou pravdivé a projevuji vůli jej elektronicky podepsat.'
  const legalNotice = regime === 'contract_conclusion'
    ? 'Podepsané vyhotovení musí být zasláno na uvedenou osobní elektronickou adresu. Do 7 dnů od jeho dodání lze písemně odstoupit, pokud zaměstnanec ještě nezačal s plněním.'
    : 'Elektronický podpis bude spojen s přihlášeným účtem, časem a kontrolním otiskem dokumentu.'
  const { data: request, error: insertError } = await admin.from('payroll_signing_requests').insert({
    document_id: document.id,
    employee_id: document.employee_id,
    status: 'prepared',
    expires_at: new Date(Date.now() + 14 * 86400000).toISOString(),
    consent_text: consent,
    document_regime: regime,
    delivery_email: regime === 'contract_conclusion' ? deliveryEmail : null,
    delivery_status: regime === 'contract_conclusion' ? 'pending' : 'not_required',
    employer_signer_employee_id: actor.id,
    employer_signer_name: employeeName(actor),
    employer_signed_at: employerSignedAt,
    employer_signature_evidence: { auth_user_id: actor.auth_user_id, approved_at: employerSignedAt, document_sha256: document.file_sha256 },
    legal_notice: legalNotice,
    updated_by: actor.id,
  }).select().single()
  if (insertError) throw new Error(insertError.message)
  const { error: updateError } = await admin.from('payroll_employee_documents').update({ lifecycle_state: 'sent_for_signature', updated_by: actor.id }).eq('id', document.id)
  if (updateError) throw new Error(updateError.message)
  return { ...request, file_name: document.file_name, lifecycle_state: 'sent_for_signature' }
}

async function signDocument(admin: ReturnType<typeof createClient>, actor: any, body: any, req: Request) {
  const { data: request, error: requestError } = await admin.from('payroll_signing_requests').select('*').eq('id', body.request_id).single()
  if (requestError) throw new Error(requestError.message)
  if (request.role_signing) throw new Error('Tento dokument podepište v samostatné roli v mobilu.')
  if (String(request.employee_id) !== String(actor.id)) throw new Error('Podepsat lze pouze vlastní dokument.')
  if (!['prepared', 'sent', 'opened'].includes(request.status)) throw new Error('Žádost už není možné podepsat.')
  if (request.expires_at && new Date(request.expires_at).getTime() < Date.now()) throw new Error('Platnost žádosti o podpis vypršela.')
  if (!body.consent || !body.document_opened || !String(body.signer_name || '').trim()) throw new Error('Je nutné otevřít dokument, potvrdit souhlas a uvést celé jméno.')
  const signatureBytes = parsePngDataUrl(body.signature_data)
  const signatureSha256 = await hash(signatureBytes)

  const [{ data: document, error: documentError }, { data: employee, error: employeeError }] = await Promise.all([
    admin.from('payroll_employee_documents').select('*').eq('id', request.document_id).eq('employee_id', actor.id).single(),
    admin.from('employees').select('id,name,surname').eq('id', actor.id).single(),
  ])
  if (documentError || employeeError) throw new Error(documentError?.message || employeeError?.message)
  if (document.lifecycle_state !== 'sent_for_signature') throw new Error('Dokument není ve stavu čekajícím na podpis.')
  const expectedName = employeeName(employee).toLocaleLowerCase('cs-CZ').replace(/\s+/g, ' ').trim()
  const suppliedName = String(body.signer_name).toLocaleLowerCase('cs-CZ').replace(/\s+/g, ' ').trim()
  if (expectedName !== suppliedName) throw new Error(`Jméno musí přesně odpovídat kartě zaměstnance: ${employeeName(employee)}.`)

  const { data: source, error: downloadError } = await admin.storage.from(document.storage_bucket).download(document.storage_path)
  if (downloadError || !source) throw new Error(downloadError?.message || 'Zdrojový dokument se nepodařilo načíst.')
  const sourceBytes = new Uint8Array(await source.arrayBuffer())
  const sourceSha256 = await hash(sourceBytes)
  if (document.file_sha256 && document.file_sha256 !== sourceSha256) throw new Error('Obsah dokumentu neodpovídá původnímu otisku.')
  const pdf = await PDFDocument.load(sourceBytes, { updateMetadata: false })
  pdf.registerFontkit(fontkit); const fonts = await loadFonts(); const regular = await pdf.embedFont(fonts.regular, { subset: true }); const bold = await pdf.embedFont(fonts.bold, { subset: true })
  const signedAt = new Date(); const signedLabel = signedAt.toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' }); const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim()
  if (document.document_type === 'tax_declaration' && pdf.getPageCount() >= 2) {
    showTaxDeclarationSigner(pdf.getPage(1), { regular, bold }, {
      name: body.signer_name, date: signedLabel, additional: document.generated_data?.declaration_type === 'additional',
    })
  }
  const evidencePage = pdf.addPage([595.28, 841.89]); const dark = rgb(23 / 255, 33 / 255, 43 / 255); const muted = rgb(95 / 255, 107 / 255, 124 / 255); const red = rgb(213 / 255, 16 / 255, 26 / 255)
  evidencePage.drawRectangle({ x: 0, y: 807, width: 595.28, height: 35, color: dark })
  evidencePage.drawText('OLVEND · DŮKAZ O ELEKTRONICKÉM PODPISU', { x: 45, y: 819, size: 11, font: bold, color: rgb(1, 1, 1) })
  evidencePage.drawText('Dokument byl elektronicky potvrzen v zaměstnaneckém portálu.', { x: 45, y: 760, size: 16, font: bold, color: dark })
  const evidenceRows = [
    ['Dokument', document.title], ['Podepisující', body.signer_name], ['Datum a čas', signedLabel],
    ['Způsob', 'Ruční podpis + přihlášený účet + výslovný souhlas'],
    ['Za zaměstnavatele', request.employer_signer_name || 'neuvedeno'],
    ['Schváleno zaměstnavatelem', request.employer_signed_at ? new Date(request.employer_signed_at).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' }) : 'neuvedeno'],
    ['Žádost', request.id], ['Dokument', document.id],
  ]
  let y = 714
  for (const [label, value] of evidenceRows) { evidencePage.drawText(label.toUpperCase(), { x: 45, y, size: 8, font: bold, color: muted }); evidencePage.drawText(String(value), { x: 170, y, size: 10, font: regular, color: dark }); y -= 32 }
  evidencePage.drawText(String(request.consent_text || ''), { x: 45, y: y - 10, size: 9, font: regular, color: dark, maxWidth: 500, lineHeight: 13 })
  evidencePage.drawText('VLASTNORUČNÍ PODPIS', { x: 45, y: 348, size: 8, font: bold, color: muted })
  const signatureImage = await pdf.embedPng(signatureBytes)
  if (document.template_code === contractTemplate) {
    drawSignatureAtRole(pdf, document.generated_data?.signature_placements, 'employee', signatureImage, {
      signerName: employeeName(employee), font: bold, color: dark,
    })
  }
  const signatureScale = Math.min(205 / signatureImage.width, 72 / signatureImage.height)
  evidencePage.drawImage(signatureImage, { x: 45, y: 265, width: signatureImage.width * signatureScale, height: signatureImage.height * signatureScale })
  evidencePage.drawText(`Otisk podpisu SHA-256: ${signatureSha256.slice(0, 32)}…`, { x: 270, y: 292, size: 7.5, font: regular, color: muted })
  evidencePage.drawRectangle({ x: 45, y: 180, width: 505, height: 60, borderColor: red, borderWidth: 1.2 })
  evidencePage.drawText('OTISK PODEPISOVANÉHO OBSAHU SHA-256', { x: 58, y: 218, size: 8, font: bold, color: red })
  evidencePage.drawText(sourceSha256, { x: 58, y: 195, size: 7.5, font: regular, color: dark })
  const signedBytes = await pdf.save({ useObjectStreams: false }); const finalDigest = await hash(signedBytes)
  const signedPath = `${actor.id}/${crypto.randomUUID()}-${cleanName(String(document.file_name || document.title).replace(/\.pdf$/i, ''))}-signed.pdf`
  const { error: uploadError } = await admin.storage.from(document.storage_bucket).upload(signedPath, signedBytes, { contentType: 'application/pdf', upsert: false })
  if (uploadError) throw new Error(uploadError.message)
  const withdrawalDeadline = request.document_regime === 'contract_conclusion' ? new Date(signedAt.getTime() + 7 * 86400000) : null
  const evidence = { request_id: request.id, actor_employee_id: actor.id, auth_user_id: actor.auth_user_id, signed_at: signedAt.toISOString(), ip, user_agent: req.headers.get('user-agent') || '', device_info: body.device_info && typeof body.device_info === 'object' ? body.device_info : {}, document_opened: true, consent_text: request.consent_text, legal_notice: request.legal_notice, unsigned_storage_path: document.storage_path, unsigned_sha256: sourceSha256, signature_sha256: signatureSha256, signature_method: 'drawn_signature_authenticated_portal', delivery_email: request.delivery_email, employer_signer_name: request.employer_signer_name, employer_signed_at: request.employer_signed_at }
  const { error: updateDocumentError } = await admin.from('payroll_employee_documents').update({ lifecycle_state: 'signed', storage_path: signedPath, file_name: signedPath.split('/').pop(), file_sha256: finalDigest, signed_at: signedAt.toISOString(), signed_by_employee_id: actor.id, signature_method: 'drawn_signature_authenticated_portal', signature_evidence: evidence, locked_at: signedAt.toISOString(), locked_by: actor.id }).eq('id', document.id)
  if (updateDocumentError) throw new Error(updateDocumentError.message)
  const { error: updateRequestError } = await admin.from('payroll_signing_requests').update({ status: 'signed', opened_at: request.opened_at || signedAt.toISOString(), completed_at: signedAt.toISOString(), signer_name: body.signer_name, signer_ip: ip || null, signer_user_agent: req.headers.get('user-agent') || '', evidence, withdrawal_deadline: withdrawalDeadline?.toISOString() || null }).eq('id', request.id)
  if (updateRequestError) throw new Error(updateRequestError.message)
  if (document.document_type === 'tax_declaration') await admin.from('payroll_tax_declaration_versions').update({ status: 'signed', signed_at: signedAt.toISOString() }).eq('document_id', document.id)

  let deliveryStatus = request.document_regime === 'contract_conclusion' ? 'pending' : 'not_required'
  let sentAt: string | null = null
  let deliveryProviderId: string | null = null
  let deliveryWarning: string | null = null
  if (request.document_regime === 'contract_conclusion') {
    try {
      deliveryProviderId = await sendSignedCopy(request, { ...document, file_name: signedPath.split('/').pop() }, signedBytes)
      sentAt = new Date().toISOString()
      deliveryStatus = 'sent'
      const { error: deliveryUpdateError } = await admin.from('payroll_signing_requests').update({
        delivery_status: 'sent', delivered_at: null, delivery_provider_id: deliveryProviderId,
        evidence: { ...evidence, delivery: { method: 'automatic_email', email: request.delivery_email, sent_at: sentAt, provider_id: deliveryProviderId } },
      }).eq('id', request.id)
      if (deliveryUpdateError) throw new Error(`E-mail byl odeslán, ale potvrzení odeslání se nepodařilo uložit: ${deliveryUpdateError.message}`)
    } catch (error) {
      deliveryStatus = 'failed'
      deliveryWarning = error instanceof Error ? error.message : String(error)
      await admin.from('payroll_signing_requests').update({
        delivery_status: 'failed',
        evidence: { ...evidence, delivery: { method: 'automatic_email', email: request.delivery_email, failed_at: new Date().toISOString(), error: deliveryWarning } },
      }).eq('id', request.id)
    }
  }
  return { ...document, lifecycle_state: 'signed', file_sha256: finalDigest, storage_path: signedPath, delivery_email: request.delivery_email, delivery_status: deliveryStatus, delivered_at: null, delivery_provider_id: deliveryProviderId, delivery_warning: deliveryWarning }
}

async function retrySignedDelivery(admin: ReturnType<typeof createClient>, actor: any, body: any) {
  if (!actor.can_manage_payroll) throw new Error('Přístup k opakování doručení byl odepřen.')
  const { data: request, error: requestError } = await admin.from('payroll_signing_requests').select('*').eq('id', body.request_id).single()
  if (requestError || !request) throw new Error(requestError?.message || 'Žádost nebyla nalezena.')
  if (request.status !== 'signed' || request.document_regime !== 'contract_conclusion') throw new Error('E-mailem lze odeslat pouze podepsané vyhotovení elektronicky uzavřené smlouvy.')
  if (request.delivery_status === 'sent') return { ...request, lifecycle_state: 'signed' }
  if (!request.delivery_email) throw new Error('V žádosti chybí soukromý e-mail zaměstnance.')
  try {
    const { data: document, error: documentError } = await admin.from('payroll_employee_documents').select('*').eq('id', request.document_id).eq('lifecycle_state', 'signed').single()
    if (documentError || !document) throw new Error(documentError?.message || 'Podepsaný dokument nebyl nalezen.')
    const { data: storedFile, error: downloadError } = await admin.storage.from(document.storage_bucket).download(document.storage_path)
    if (downloadError || !storedFile) throw new Error(downloadError?.message || 'Podepsané PDF se nepodařilo načíst.')
    const signedBytes = new Uint8Array(await storedFile.arrayBuffer())
    if (await hash(signedBytes) !== document.file_sha256) throw new Error('Podepsané PDF neodpovídá uloženému kontrolnímu otisku.')
    const providerId = await sendSignedCopy(request, document, signedBytes)
    const sentAt = new Date().toISOString()
    const evidence = { ...(request.evidence || {}), delivery: { method: 'automatic_email', email: request.delivery_email, sent_at: sentAt, provider_id: providerId, retried_by_employee_id: actor.id } }
    const { error: updateError } = await admin.from('payroll_signing_requests').update({ delivery_status: 'sent', delivered_at: null, delivery_provider_id: providerId, evidence, updated_by: actor.id }).eq('id', request.id)
    if (updateError) throw new Error(updateError.message)
    return { ...request, lifecycle_state: 'signed', file_name: document.file_name, delivery_status: 'sent', delivered_at: null, delivery_provider_id: providerId }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await admin.from('payroll_signing_requests').update({ delivery_status: 'failed', evidence: { ...(request.evidence || {}), delivery: { method: 'automatic_email', email: request.delivery_email, failed_at: new Date().toISOString(), error: message, retried_by_employee_id: actor.id } }, updated_by: actor.id }).eq('id', request.id).neq('delivery_status', 'sent')
    throw error
  }
}

async function recordManualDelivery(admin: ReturnType<typeof createClient>, actor: any, body: any) {
  if (!actor.can_manage_payroll) throw new Error('Přístup k evidenci doručení byl odepřen.')
  const { data: request, error: requestError } = await admin.from('payroll_signing_requests').select('*').eq('id', body.request_id).single()
  if (requestError || !request) throw new Error(requestError?.message || 'Žádost nebyla nalezena.')
  if (request.status !== 'signed' || request.document_regime !== 'contract_conclusion') throw new Error('Doručení lze evidovat až u podepsané elektronicky uzavřené smlouvy.')
  if (!request.delivery_email) throw new Error('V žádosti chybí osobní elektronická adresa zaměstnance.')
  const sentAt = new Date().toISOString()
  const { error: updateError } = await admin.from('payroll_signing_requests').update({
    delivery_status: 'sent', delivered_at: null, delivery_provider_id: 'manual-confirmation',
    evidence: { ...(request.evidence || {}), delivery: { method: 'manual_email', email: request.delivery_email, confirmed_at: sentAt, confirmed_by_employee_id: actor.id } },
    updated_by: actor.id,
  }).eq('id', request.id)
  if (updateError) throw new Error(updateError.message)
  return { ...request, delivery_status: 'sent', delivered_at: null, lifecycle_state: 'signed', file_name: null }
}

const signedCopyDeliveryEvents = new Set([
  'sent', 'delivered', 'delivery_delayed', 'bounced', 'failed', 'suppressed',
  'complained', 'opened', 'clicked', 'queued', 'scheduled', 'canceled',
])

async function verifySignedDelivery(admin: ReturnType<typeof createClient>, actor: any, body: any) {
  if (!actor.can_manage_payroll) throw new Error('Přístup ke kontrole doručení byl odepřen.')
  const { data: request, error: requestError } = await admin.from('payroll_signing_requests')
    .select('id,status,document_regime,delivery_status,delivery_provider_id,delivery_email,evidence')
    .eq('id', body.request_id).single()
  if (requestError || !request) throw new Error('Podpisová žádost nebyla nalezena.')
  const messageId = request.delivery_provider_id
  if (request.status !== 'signed' || request.document_regime !== 'contract_conclusion'
    || request.delivery_status !== 'sent' || !/^[0-9a-f-]{36}$/i.test(messageId || '')) {
    throw new Error('U této podepsané kopie není k dispozici identifikátor zprávy Resend.')
  }
  const apiKey = Deno.env.get('RESEND_DELIVERY_API_KEY') || Deno.env.get('RESEND_API_KEY') || ''
  if (!apiKey) throw new Error('OLVEND nemá nastavený přístup ke stavu zpráv v Resendu.')
  const response = await fetch(`https://api.resend.com/emails/${messageId}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(8000),
  })
  if (response.status === 401 || response.status === 403) {
    throw new Error('Resend nepovolil ověření stavu doručení. Nastavení odeslání zůstává platné.')
  }
  if (!response.ok) throw new Error('Stav doručení se teď v Resendu nepodařilo ověřit.')
  const email = await response.json()
  if (email.id !== messageId || !Array.isArray(email.to) || email.to.length !== 1
    || String(email.to[0]).trim().toLowerCase() !== String(request.delivery_email).trim().toLowerCase()) {
    throw new Error('Resend vrátil jinou zprávu nebo jiného příjemce.')
  }
  const event = signedCopyDeliveryEvents.has(email.last_event) ? email.last_event : 'unknown'
  const checkedAt = new Date().toISOString()
  const delivery = { ...(request.evidence?.delivery || {}), provider_event: event, checked_at: checkedAt }
  const { data: updated, error } = await admin.from('payroll_signing_requests')
    .update({ evidence: { ...(request.evidence || {}), delivery } })
    .eq('id', request.id).eq('delivery_provider_id', messageId).eq('delivery_status', 'sent').select('id').maybeSingle()
  if (error || !updated) throw new Error('Stav se mezitím změnil. Obnovte mzdovou kartu a zkuste ověření znovu.')
  return { provider_event: event, checked_at: checkedAt }
}

const payrollRoleLabels: Record<string, string> = {
  employee: 'Jako zaměstnanec',
  employer_chair: 'Za OLMIKA jako předseda sboru jednatelů',
  employer_director: 'Za OLMIKA jako jednatel',
}

function payrollRoleConsent(step: any, request: any) {
  const role = payrollRoleLabels[step.signer_role]
  const base = `Dokument jsem otevřel(a), přečetl(a) a souhlasím s jeho obsahem. Podepisuji jej ${role[0].toLowerCase() + role.slice(1)}.`
  return step.signer_role === 'employee'
    ? `${base} Pro zaslání vyhotovení tímto písemně sděluji svou soukromou elektronickou adresu, která není v dispozici zaměstnavatele ${request.delivery_email}.`
    : base
}

async function getRoleSigning(admin: ReturnType<typeof createClient>, actor: any, stepId: string) {
  const { data: step, error } = await admin.from('payroll_signature_steps')
    .select('id,request_id,signer_role,opened_at,signed_at,payroll_signing_requests(*,payroll_employee_documents(*))')
    .eq('id', stepId).eq('employee_id', actor.id).maybeSingle()
  const request = (step as any)?.payroll_signing_requests
  const document = request?.payroll_employee_documents
  if (error || !request?.role_signing || !document || (actor.hiring_signer && !isHiringSigningStep(step, document))) {
    throw new Error('Podpisový krok pro tento účet nebyl nalezen.')
  }
  return { step, request, document }
}

function readingCopyPath(request: any, document: any) {
  return request?.status === 'signed' && document?.lifecycle_state === 'signed' &&
    /^[0-9a-f]{64}$/.test(document.file_sha256 || '')
    ? `${request.id}/${document.file_sha256}.pdf` : null
}

function isHiringSigningStep(step: any, document: any) {
  return step?.signer_role === 'employee' && document?.template_code === 'olmika_contract_v1'
    && ['employment_contract', 'dpp'].includes(document.document_type)
}

async function listRoleSigning(admin: ReturnType<typeof createClient>, actor: any) {
  const select = 'id,signer_role,signed_at,payroll_signing_requests!inner(id,document_id,employee_id,status,expires_at,created_at,completed_at,delivery_email,delivery_status,role_signing,payroll_employee_documents(id,title,document_type,template_code,file_sha256,lifecycle_state,signed_at))'
  const assigned = () => admin.from('payroll_signature_steps').select(select)
    .eq('employee_id', actor.id).eq('payroll_signing_requests.role_signing', true)
  const results = await Promise.all([
    assigned().in('payroll_signing_requests.status', ['sent', 'opened']),
    assigned().eq('payroll_signing_requests.status', 'signed').not('signed_at', 'is', null)
      .order('signed_at', { ascending: false }),
  ])
  for (const result of results) if (result.error) throw new Error(result.error.message)
  const steps = results.flatMap(result => result.data || []).filter((step: any) =>
    !actor.hiring_signer || isHiringSigningStep(step, step.payroll_signing_requests?.payroll_employee_documents))
  const copyPaths = [...new Set(steps.flatMap((step: any) => {
    const request = step.payroll_signing_requests
    const path = readingCopyPath(request, request?.payroll_employee_documents)
    return step.signed_at && path ? [path] : []
  }))]
  const readingCopies = new Set<string>()
  if (copyPaths.length) {
    const { data, error } = await admin.from('payroll_reading_copy_files').select('storage_path').in('storage_path', copyPaths)
    if (error) console.error('Could not list payroll reading copies', error.code)
    for (const copy of data || []) readingCopies.add(copy.storage_path)
  }
  return steps.flatMap((step: any) => {
    const request = step.payroll_signing_requests
    const document = request?.payroll_employee_documents
    if (!document) return []
    const completed = request.status === 'signed' && document.lifecycle_state === 'signed'
    if (request.status === 'signed' && !completed) return []
    if (!step.signed_at && new Date(request.expires_at).getTime() <= Date.now()) return []
    const roleDetails = completed ? {
      completed_at: request.completed_at,
      delivery_status: step.signer_role === 'employee' ? request.delivery_status : null,
      has_reading_copy: step.signed_at != null && readingCopies.has(readingCopyPath(request, document) || ''),
    } : {
      consent_text: payrollRoleConsent(step, request),
      delivery_email: step.signer_role === 'employee' ? request.delivery_email : null,
      legal_notice: `Jeden ze tří podpisů. Podpis bude svázán s touto verzí dokumentu (${document.file_sha256?.slice(0, 16) || 'ověřený podpisovou službou'}…).`,
    }
    return [{
      id: step.id, document_id: document.id, document, role_signing: true,
      status: step.signed_at ? 'signed' : 'sent', created_at: request.created_at,
      signer_role: step.signer_role, role_label: payrollRoleLabels[step.signer_role],
      document_regime: 'contract_conclusion', ...roleDetails,
    }]
  })
}

async function openSignedRoleDocument(admin: ReturnType<typeof createClient>, actor: any, stepId: string, readingCopy: boolean) {
  const { step, request, document } = await getRoleSigning(admin, actor, stepId)
  if (!step.signed_at || request.status !== 'signed' || document.lifecycle_state !== 'signed' ||
      !document.locked_at || document.employee_id !== request.employee_id ||
      document.storage_bucket !== 'payroll-employee-documents' ||
      document.storage_path !== `${request.employee_id}/${request.id}-signed.pdf`) {
    throw new Error('Podepsané vyhotovení zatím není k dispozici.')
  }
  const path = readingCopy ? readingCopyPath(request, document) : document.storage_path
  const unavailable = readingCopy ? 'Čtecí kopie se nepodařila otevřít.' : 'Podepsané PDF se nepodařilo otevřít.'
  if (!path) throw new Error(unavailable)
  const bucket = readingCopy ? PAYROLL_READING_COPIES : document.storage_bucket
  const { data, error } = await admin.storage.from(bucket).createSignedUrl(path, 120)
  if (error || !data?.signedUrl) throw new Error(unavailable)
  return data.signedUrl
}

async function openRoleSigning(admin: ReturnType<typeof createClient>, actor: any, stepId: string) {
  const { step, request, document } = await getRoleSigning(admin, actor, stepId)
  if (!['sent', 'opened'].includes(request.status) || step.signed_at || new Date(request.expires_at).getTime() <= Date.now()) {
    throw new Error('Tento podpisový krok již nelze otevřít.')
  }
  const { data, error } = await admin.storage.from(document.storage_bucket).createSignedUrl(document.storage_path, 120)
  if (error || !data?.signedUrl) throw new Error('Podepisované PDF se nepodařilo otevřít.')
  const { error: openedError } = await admin.from('payroll_signature_steps').update({ opened_at: new Date().toISOString() })
    .eq('id', step.id).eq('employee_id', actor.id).is('signed_at', null)
  if (openedError) throw new Error(openedError.message)
  return data.signedUrl
}

async function finishRoleSigning(admin: ReturnType<typeof createClient>, request: any, document: any) {
  if (request.status === 'signed') return { lifecycle_state: 'signed', delivery_status: request.delivery_status }
  const { data: steps, error } = await admin.from('payroll_signature_steps')
    .select('signer_role,signed_at,evidence,signature_png').eq('request_id', request.id).order('signer_role')
  if (error) throw new Error(error.message)
  if (steps?.length !== 3 || steps.some(step => !step.signed_at)) return { lifecycle_state: 'sent_for_signature' }
  const { data: file, error: fileError } = await admin.storage.from(document.storage_bucket).download(document.storage_path)
  if (fileError || !file) throw new Error('Zdrojové PDF se nepodařilo načíst.')
  const source = new Uint8Array(await file.arrayBuffer())
  if (await hash(source) !== request.evidence.source_sha256) throw new Error('Obsah dokumentu neodpovídá původnímu otisku.')
  const pdf = await PDFDocument.load(source, { updateMetadata: false })
  pdf.registerFontkit(fontkit)
  const fonts = await loadFonts()
  const regular = await pdf.embedFont(fonts.regular, { subset: true })
  const bold = await pdf.embedFont(fonts.bold, { subset: true })
  const ink = rgb(0.09, 0.13, 0.18)
  const accent = rgb(0.84, 0.06, 0.10)
  const page = pdf.addPage([595.28, 841.89])
  page.drawText('OLVEND / Podpisová doložka', { x: 45, y: 792, size: 23, font: bold, color: ink })
  page.drawText(fit(regular, document.title, 500, 12), { x: 45, y: 759, size: 12, font: regular, color: ink })
  page.drawText('SHA-256 původního dokumentu', { x: 45, y: 725, size: 9, font: bold, color: accent })
  page.drawText(request.evidence.source_sha256, { x: 45, y: 706, size: 9, font: regular, color: ink })
  let y = 665
  for (const step of steps) {
    const ev = step.evidence
    const bytes = parsePngDataUrl(step.signature_png)
    if (await hash(bytes) !== ev.signature_sha256 || ev.document_sha256 !== request.evidence.source_sha256) {
      throw new Error('Kontrolní otisk podpisového záznamu nesouhlasí.')
    }
    const signature = await pdf.embedPng(bytes)
    if (document.template_code === contractTemplate) {
      drawSignatureAtRole(pdf, document.generated_data?.signature_placements, step.signer_role, signature, {
        signerName: ev.signer_name, font: bold, color: ink,
      })
    }
    const scale = Math.min(167 / signature.width, 59 / signature.height)
    page.drawText(payrollRoleLabels[step.signer_role], { x: 45, y, size: 13, font: bold, color: accent })
    page.drawText(`${ev.signer_name}  ·  ${new Date(step.signed_at).toLocaleString('cs-CZ', { timeZone: 'Europe/Prague' })}`, { x: 45, y: y - 22, size: 11, font: bold, color: ink })
    page.drawText('Ruční podpis, ověřený účet a výslovný souhlas', { x: 45, y: y - 43, size: 9, font: regular, color: ink })
    page.drawText(`Záznam ${ev.step_id}`, { x: 45, y: y - 60, size: 8, font: regular, color: ink })
    page.drawText(`SHA-256 podpisu ${ev.signature_sha256}`, { x: 45, y: y - 77, size: 8, font: regular, color: ink })
    page.drawImage(signature, { x: 381, y: y - 65, width: signature.width * scale, height: signature.height * scale })
    y -= 133
  }
  const path = `${request.employee_id}/${request.id}-signed.pdf`
  const fileName = `${cleanName(document.file_name.replace(/\.pdf$/i, ''))}-podepsano.pdf`
  let signedBytes = await pdf.save({ useObjectStreams: false })
  const { error: uploadError } = await admin.storage.from(document.storage_bucket).upload(path, signedBytes, { contentType: 'application/pdf', upsert: false })
  if (uploadError) {
    const { data: existing } = await admin.storage.from(document.storage_bucket).download(path)
    if (!existing) throw new Error(uploadError.message)
    signedBytes = new Uint8Array(await existing.arrayBuffer())
  }
  const { data: finalized, error: finishError } = await admin.rpc('payroll_finalize_role_signing', {
    p_request_id: request.id, p_path: path, p_sha256: await hash(signedBytes), p_file_name: fileName,
  })
  if (finishError) throw new Error(finishError.message)
  if (!finalized) return { lifecycle_state: 'signed', delivery_status: 'pending' }
  try {
    const result = await retrySignedDelivery(admin, { can_manage_payroll: true, id: request.updated_by }, { request_id: request.id })
    return { lifecycle_state: 'signed', delivery_status: result.delivery_status }
  } catch (error) {
    return { lifecycle_state: 'signed', delivery_status: 'failed', delivery_warning: String(error) }
  }
}

async function signRoleDocument(req: Request, admin: ReturnType<typeof createClient>, actor: any, body: any) {
  const { step, request, document } = await getRoleSigning(admin, actor, String(body.step_id))
  if (!step.signed_at) {
    if (body.consent !== true || body.document_opened !== true || !step.opened_at) {
      throw new Error('Otevřete PDF a potvrďte souhlas v konkrétní podpisové roli.')
    }
    const normalize = (value: string) => value.normalize('NFC').trim().toLocaleLowerCase('cs-CZ').replace(/\s+/g,' ')
    if (normalize(String(body.signer_name || '')) !== normalize(employeeName(actor))) {
      throw new Error('Uveďte jméno podle přihlášeného účtu.')
    }
    const { error } = await admin.rpc('payroll_accept_role_signature', {
      p_step_id: step.id, p_actor: actor.id, p_source_sha256: request.evidence.source_sha256,
      p_png: body.signature_data, p_evidence: {
        signer_name: employeeName(actor), auth_user_id: actor.auth_user_id, consent_text: payrollRoleConsent(step, request),
        ip: (req.headers.get('x-forwarded-for') || '').split(',')[0].trim(), user_agent: req.headers.get('user-agent') || '',
        signature_sha256: await hash(parsePngDataUrl(body.signature_data)),
      },
    })
    if (error) throw new Error(error.message)
  }
  return await finishRoleSigning(admin, request, document)
}

async function roleSigningOptions(admin: ReturnType<typeof createClient>, actor: any, documentId: string) {
  if (!actor.can_manage_payroll) throw new Error('Přístup k přípravě podpisu byl odepřen.')
  const { data: document, error: documentError } = await admin.from('payroll_employee_documents')
    .select('employee_id,contract_id,document_type,lifecycle_state,generated_data').eq('id', documentId).single()
  if (documentError || !document || document.lifecycle_state !== 'prepared' || !document.contract_id
    || !['employment_contract', 'dpp'].includes(document.document_type)) {
    throw new Error('Pracovní smlouva nebo dohoda není připravena k podpisu.')
  }
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Prague' })
  const { data: authorities, error } = await admin.from('approval_authorities_v71')
    .select('employee_id,authority_role,employees!inner(id,name,surname,active,auth_user_id)')
    .lte('active_from', today).or(`active_to.is.null,active_to.gte.${today}`)
  if (error) throw new Error(error.message)
  const eligible = (authorities || []).filter((row: any) => row.employees.active !== false && row.employees.auth_user_id)
  const chair = eligible.find(row => row.authority_role === 'chair')
  if (!chair) throw new Error('Předseda sboru jednatelů nemá aktivní účet pro podpis.')
  let directors = eligible.filter(row => row.authority_role === 'director' && row.employee_id !== document.employee_id)
    .map((row: any) => ({ id: row.employee_id, name: employeeName(row.employees) }))
  const named = document.generated_data?.employer_representatives
  if (named) {
    directors = directors.filter(d => d.id === named.employer_director.id && d.name === named.employer_director.name)
    if (!directors.length || chair.employee_id !== named.employer_chair.id || employeeName(chair.employees) !== named.employer_chair.name) {
      throw new Error('Zástupci uvedení v PDF se změnili. Připravte a zkontrolujte nové PDF.')
    }
  }
  if (!directors.length) throw new Error('Pro tuto smlouvu není dostupný druhý jednatel s účtem pro podpis.')
  const requiresApproval = (authorities || []).some(row => row.employee_id === document.employee_id)
  let approvals: any[] = []
  if (requiresApproval) {
    const { data, error: approvalError } = await admin.from('payroll_completed_board_approvals')
      .select('id,case_number,title')
      .or(`subject_employee_id.is.null,subject_employee_id.eq.${document.employee_id}`)
      .order('completed_at', { ascending: false }).limit(50)
    if (approvalError) throw new Error(approvalError.message)
    approvals = data || []
  }
  return { chair: employeeName((chair as any).employees), directors, requires_approval: requiresApproval, approvals }
}

async function prepareRoleSigning(admin: ReturnType<typeof createClient>, actor: any, body: any) {
  if (!actor.can_manage_payroll) throw new Error('Přístup k přípravě podpisu byl odepřen.')
  const { data: document, error } = await admin.from('payroll_employee_documents')
    .select('id,employee_id,contract_id,document_type,template_code,effective_from,title,storage_bucket,storage_path').eq('id', body.document_id).single()
  if (error || document.storage_bucket !== 'payroll-employee-documents' || !document.storage_path) {
    throw new Error('Zdroj dokumentu nebyl nalezen.')
  }
  const { data: file, error: fileError } = await admin.storage.from(document.storage_bucket).download(document.storage_path)
  if (fileError || !file) throw new Error('PDF dokumentu nebylo možné načíst.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  await PDFDocument.load(bytes, { updateMetadata: false })
  if (document.template_code === informationTemplate) throw new Error('Písemná informace se neposílá k podpisu smlouvy.')
  const isNewContract = ['employment_contract', 'dpp'].includes(document.document_type)
  if (isNewContract && body.approval_reference && body.approval_confirmed !== true) {
    throw new Error('Potvrďte, že zápis valné hromady schvaluje tuto verzi dokumentu.')
  }
  const { data: requestId, error: prepareError } = await admin.rpc('payroll_prepare_role_signing', {
    p_document_id: document.id, p_contract_id: isNewContract ? document.contract_id : body.contract_id, p_actor: actor.id,
    p_director: body.director_id, p_source_path: document.storage_path, p_source_sha256: await hash(bytes),
    p_effective_from: isNewContract ? document.effective_from : body.effective_from,
    p_title: isNewContract ? document.title : String(body.title || ''),
    p_approval_reference: String(body.approval_reference || ''),
  })
  if (prepareError) throw new Error(prepareError.message)
  return { request_id: requestId }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
    const body = await req.json()
    const actor = await actorFor(req, admin, body.action); if (!actor) return json({ error: 'Přístup odepřen.' }, 403)
    if (body.action === 'contract_representative_choices') {
      if (!actor.can_manage_payroll) return json({ error: 'Přístup k mzdovým dokumentům byl odepřen.' }, 403)
      const { data, error } = await admin.rpc('payroll_employer_signer_choices', { p_employee_id: body.employee_id })
      if (error) throw new Error(error.message)
      const chairs = (data || []).filter((choice: any) => choice.role === 'chair')
      if (chairs.length !== 1) throw new Error('Pro přípravu smlouvy musí být evidován jeden oprávněný předseda.')
      return json({ chair: chairs[0].name, directors: (data || []).filter((choice: any) => choice.role === 'director') })
    }
    if (body.action === 'prepare_contract_drafts') {
      if (!actor.can_manage_payroll) return json({ error: 'Přístup k mzdovým dokumentům byl odepřen.' }, 403)
      return json(await prepareContractDrafts(admin, actor, body))
    }
    if (body.action === 'role_signing_options') return json(await roleSigningOptions(admin, actor, String(body.document_id)))
    if (body.action === 'prepare_role_signing') return json(await prepareRoleSigning(admin, actor, body))
    if (body.action === 'list_role_signing') return json({ steps: await listRoleSigning(admin, actor) })
    if (body.action === 'open_signed_role_document') return json({ url: await openSignedRoleDocument(admin, actor, String(body.step_id), body.reading_copy === true) })
    if (body.action === 'open_role_signing') return json({ url: await openRoleSigning(admin, actor, String(body.step_id)) })
    if (body.action === 'sign_role_document') return json(await signRoleDocument(req, admin, actor, body))
    if (body.action === 'verify_signed_delivery') return json(await verifySignedDelivery(admin, actor, body))
    let document = null
    if (body.action === 'sign_document') document = await signDocument(admin, actor, body, req)
    else if (body.action === 'prepare_signing_request') document = await prepareSigningRequest(admin, actor, body)
    else if (body.action === 'retry_signed_delivery') document = await retrySignedDelivery(admin, actor, body)
    else if (body.action === 'record_manual_delivery') document = await recordManualDelivery(admin, actor, body)
    else {
      if (!actor.can_manage_payroll) return json({ error: 'Přístup k mzdovým dokumentům byl odepřen.' }, 403)
      document = body.action === 'generate_tax_declaration'
        ? await buildTaxDeclaration(admin, String(body.employee_id), String(body.declaration_id))
        : body.action === 'generate_employment_document'
          ? await buildEmploymentDocument(admin, body)
          : null
    }
    if (!document) return json({ error: 'Neznámá akce.' }, 400)
    return json({ ok: true, document_id: document.document_id || document.id, request_id: document.document_id ? document.id : null, file_name: document.file_name, lifecycle_state: document.lifecycle_state, delivery_email: document.delivery_email || null, delivery_status: document.delivery_status || null, delivered_at: document.delivered_at || null, delivery_provider_id: document.delivery_provider_id || null, delivery_warning: document.delivery_warning || null })
  } catch (error) {
    console.error(error)
    return json({ error: error instanceof Error ? error.message : String(error) }, 500)
  }
})
