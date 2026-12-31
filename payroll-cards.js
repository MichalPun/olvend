import { supabase } from './supabase.js'
import { csszTasksForMonth, registrationTaskUrl } from './payroll-registration-queue.mjs?v=cssz-outbox-status'

const $ = (id) => document.getElementById(id)
const el = {
  body: $('cardsBody'), search: $('searchInput'), activity: $('activityFilter'), year: $('yearInput'), refresh: $('refreshBtn'), saveState: $('saveState'),
  personCount: $('personCount'), incompleteCount: $('incompleteCount'), waitingCount: $('waitingCount'), readyCount: $('readyCount'), issueCount: $('issueCount'), rowSummary: $('rowSummary'),
  profileDialog: $('profileDialog'), directoryEmployeeLink: $('directoryEmployeeLink'), profileForm: $('profileForm'), profileEmployeeId: $('profileEmployeeId'), profileTitle: $('profileTitle'), profileSubtitle: $('profileSubtitle'), saveProfile: $('saveProfileBtn'), closeProfile: $('closeProfileBtn'),
  contractList: $('contractList'), addContract: $('addContractBtn'), contractDialog: $('contractDialog'), contractForm: $('contractForm'), contractDialogTitle: $('contractDialogTitle'), saveContract: $('saveContractBtn'), closeContract: $('closeContractBtn'), cancelContract: $('cancelContractBtn'),
  taxPanel: $('taxDeclarationPanel'), childList: $('childList'), prepareTax: $('prepareTaxBtn'), addChild: $('addChildBtn'), taxDialog: $('taxDialog'), taxForm: $('taxForm'), saveTax: $('saveTaxBtn'), closeTax: $('closeTaxBtn'), cancelTax: $('cancelTaxBtn'),
  documentList: $('documentList'), createDocument: $('createDocumentBtn'), uploadDocument: $('uploadDocumentBtn'), uploadInput: $('documentUploadInput'), documentDialog: $('documentDialog'), documentForm: $('documentForm'), documentContractSelect: $('documentContractSelect'), generateDocument: $('generateDocumentBtn'), closeDocument: $('closeDocumentBtn'), cancelDocument: $('cancelDocumentBtn'),
  historyList: $('historyList'), personTabState: $('personTabState'), contractTabCount: $('contractTabCount'), taxTabState: $('taxTabState'), documentTabCount: $('documentTabCount'),
  mobileSubmissionList: $('mobileSubmissionList'), mobileSubmissionCount: $('mobileSubmissionCount'), mobileSubmissionFeedback: $('mobileSubmissionFeedback'),
  complianceBtn: $('complianceBtn'), complianceDialog: $('complianceDialog'), closeCompliance: $('closeComplianceBtn'), issueList: $('issueList'), ruleList: $('ruleList'), rulesReviewed: $('rulesReviewed')
}

const cardLink = new URLSearchParams(location.search)
let linkedEmployeeId = cardLink.get('employee')

const state = { employees: [], profiles: [], contracts: [], taxes: [], children: [], documents: [], signingRequests: [], audits: [], issues: [], rules: [], mobileSubmissions: [], taxChoices: [], activeEmployeeId: null }
let cardFilter = 'all'
let registrationTasks = []
const esc = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const emptyToNull = (value) => String(value ?? '').trim() || null
const numberOrNull = (value) => value === '' || value == null ? null : Number(value)
const boolOrNull = (value) => value === '' || value == null ? null : value === true || value === 'true'
const normalizeSearch = (value) => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLocaleLowerCase('cs-CZ')
const fullName = (employee) => [employee?.name, employee?.surname].filter(Boolean).join(' ')
const employeeSortName = (employee) => normalizeSearch(`${employee.surname ?? ''} ${employee.name ?? ''}`)
const dateLabel = (value) => value ? new Date(`${String(value).slice(0, 10)}T12:00:00`).toLocaleDateString('cs-CZ') : 'neuvedeno'
const dateTimeLabel = (value) => value ? new Date(value).toLocaleString('cs-CZ') : 'neuvedeno'
const money = (value) => value == null ? 'neuvedeno' : `${Number(value).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Kč`
const kindLabel = { hpp: 'HPP', dpp: 'DPP', dpc: 'DPČ', executive: 'Výkon funkce', other: 'Jiný vztah' }
const payLabel = { monthly: 'měsíčně', hourly: 'za hodinu', task: 'úkolově' }
const documentLabel = { employment_contract: 'Pracovní smlouva', dpp: 'Dohoda o provedení práce', dpc: 'Dohoda o pracovní činnosti', amendment: 'Dodatek', wage_notice: 'Mzdový výměr', termination: 'Ukončení', tax_declaration: 'Prohlášení poplatníka', annual_settlement: 'Roční zúčtování', identity: 'Doklad totožnosti', health_insurance: 'Zdravotní pojištění', social_insurance: 'Sociální pojištění', student_confirmation: 'Potvrzení o studiu', disability_confirmation: 'Potvrzení invalidity', pension_confirmation: 'Potvrzení důchodu', child_document: 'Doklad dítěte', other: 'Jiný dokument' }
const autoContractTemplate = 'olmika_contract_v1'
const informationTemplate = 'olmika_employment_info_v1'
const stateLabel = { draft: 'Rozpracováno', prepared: 'Připraveno', sent_for_signature: 'Čeká na podpis', signed: 'Podepsáno', rejected: 'Odmítnuto', superseded: 'Nahrazeno', archived: 'Archivováno' }

function setState(message, type = '') { el.saveState.textContent = message; el.saveState.className = `save-state ${type}`.trim() }
function employeeFor(id) { return state.employees.find((row) => String(row.id) === String(id)) }
function profileFor(id) { return state.profiles.find((row) => String(row.employee_id) === String(id)) || {} }
function contractsFor(id) { return state.contracts.filter((row) => String(row.employee_id) === String(id) && row.record_state !== 'superseded') }
function documentsFor(id) { return state.documents.filter((row) => String(row.employee_id) === String(id)) }
function taxFor(id) { return state.taxes.filter((row) => String(row.employee_id) === String(id)).sort((a, b) => Number(b.version_no) - Number(a.version_no))[0] || null }
function choicesForTax(tax) { return tax && state.taxChoices.find((row) => row.declaration_id === tax.id) }

function taxCardStatus(tax, choices = choicesForTax(tax)) {
  const pdfStatus = { label: stateLabel[tax?.status] || tax?.status || 'Není připraveno', done: tax?.status === 'signed' }
  if (tax?.status !== 'draft' || !choices) return pdfStatus

  const mobileLabels = { open: 'Čeká na odeslání z mobilu', submitted: 'Ke kontrole', returned: 'Vráceno k doplnění' }
  if (choices.status !== 'reviewed') return { label: mobileLabels[choices.status] || pdfStatus.label, done: false }
  if (choices.choice === 'decline') return { label: 'U OLMIKY neučiní · hotovo', done: true }
  if (choices.choice === 'elsewhere') return { label: 'U jiného zaměstnavatele · hotovo', done: true }
  return choices.choice === 'olmika' ? { label: 'Zkontrolováno · připravit PDF', done: false } : pdfStatus
}

function isRelevantCardIssue(issue) {
  if (issue.rule_code !== 'TAX_DECLARATION' || issue.severity !== 'warning') return true
  const tax = taxFor(issue.employee_id)
  return !(tax?.status === 'draft' && taxCardStatus(tax).done)
}

function issuesFor(id) { return state.issues.filter((row) => String(row.employee_id) === String(id)) }
function mobileSubmissionsFor(id) { return state.mobileSubmissions.filter((row) => String(row.employee_id) === String(id)).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || ''))) }
function isReferenceCopy(document) {
  return document.lifecycle_state === 'prepared' && document.document_type === 'other' &&
    !document.contract_id && !document.template_code && Boolean(document.storage_path)
}

function overviewTasks(employee, contracts) {
  const { id } = employee
  const tax = taxCardStatus(taxFor(id))
  const profile = profileFor(id)
  const personalFields = [['birth_date', 'datum narození'], ['national_id', 'rodné číslo / identifikátor'], ['personal_number', 'osobní číslo']]
  const missingPersonal = personalFields.filter(([field]) => !profile[field]).map(([, label]) => label)
  const tasks = issuesFor(id).filter(issue => issue.rule_code !== 'TAX_DECLARATION').map(issue => ({
    label: issue.rule_code === 'PERSONAL_DATA' && missingPersonal.length ? `Doplnit ${missingPersonal.join(', ')}` : issue.message,
    state: 'attention', tab: issue.contract_id || issue.rule_code === 'NO_CONTRACT' ? 'contracts' :
      issue.rule_code === 'TAX_DECLARATION_CONFLICT' ? 'tax' : 'person',
  }))
  if (employee.active === true && !contracts.length && !issuesFor(id).some(issue => issue.rule_code === 'NO_CONTRACT')) {
    tasks.push({ label: 'Chybí pracovní vztah', state: 'attention', tab: 'contracts' })
  }
  if (mobileSubmissionsFor(id).some(submission => submission.status === 'submitted')) {
    tasks.push({ label: 'Zkontrolovat změny z mobilu', state: 'attention', tab: 'mobile' })
  }
  if ((employee.active === true || tax.label !== 'Není připraveno') && !tax.done) {
    tasks.push({ label: `Daňové prohlášení · ${tax.label}`, tab: 'tax',
      state: ['Čeká na odeslání z mobilu', 'Čeká na podpis'].includes(tax.label) ? 'waiting' : 'attention' })
  }
  const openDocuments = documentsFor(id).filter(document => document.document_type !== 'tax_declaration' &&
    !isReferenceCopy(document) && document.template_code !== informationTemplate &&
    ['prepared', 'sent_for_signature'].includes(document.lifecycle_state))
  for (const document of openDocuments) {
    const type = document.template_code === informationTemplate ? 'Písemná informace k úvazku' :
      (document.document_type === 'other' ? document.title : documentLabel[document.document_type]) || 'Dokument'
    const waiting = document.lifecycle_state === 'sent_for_signature'
    tasks.push({ label: `${type} · ${waiting ? 'Čeká na podpis' : 'Předat k podpisu'}`,
      tab: 'documents', state: waiting ? 'waiting' : 'attention' })
  }
  for (const task of registrationTasks.filter(task => String(task.contract.employee_id) === String(id))) {
    if (task.contract.record_state !== 'locked' && task.action === 'start') continue
    const position = task.contract.job_title ? ` · ${task.contract.job_title}` : ''
    tasks.push({ label: `${task.label} ČSSZ${position}${task.date ? ` · ${dateLabel(task.date)}` : ''}`,
      note: task.note, state: task.state, date: task.date, href: registrationTaskUrl(task, task.month) })
  }
  return tasks.sort((a, b) => Number(a.state === 'waiting') - Number(b.state === 'waiting') ||
    (a.date || '9999').localeCompare(b.date || '9999'))
}

async function load() {
  setState('Načítám mzdové karty…')
  el.refresh.disabled = true
  try {
    const year = Number(el.year.value)
    const results = await Promise.all([
      supabase.from('employees').select('id,name,surname,email,phone,active,position,employment_type,employment_start_date,employment_end_date,contracted_weekly_hours,annual_hours_limit'),
      supabase.from('payroll_employee_profiles').select('*'),
      supabase.from('payroll_employment_contracts').select('*').order('primary_contract', { ascending: false }).order('valid_from', { ascending: false, nullsFirst: false }),
      supabase.from('payroll_tax_declaration_versions').select('*').eq('tax_year', year).order('version_no', { ascending: false }),
      supabase.from('payroll_tax_declaration_children').select('*'),
      supabase.from('payroll_employee_documents').select('*').order('created_at', { ascending: false }),
      supabase.from('payroll_signing_requests').select('*').order('created_at', { ascending: false }),
      supabase.from('payroll_card_audit').select('*').order('changed_at', { ascending: false }).limit(1000),
      supabase.rpc('payroll_card_compliance_issues', { p_year: year }),
      supabase.from('payroll_legislation_rules').select('*').eq('active', true).lte('valid_from', `${year}-12-31`).or(`valid_to.is.null,valid_to.gte.${year}-01-01`).order('valid_from', { ascending: false }),
      supabase.rpc('payroll_list_employee_profile_submissions'),
      supabase.from('payroll_tax_self_service').select('*'),
      supabase.from('payroll_cssz_registration_drafts').select('contract_id,action,fields'),
      supabase.rpc('payroll_regzec_status'),
    ])
    const cardResults = results.slice(0, -2)
    const [csszDraftResult, csszStatusResult] = results.slice(-2)
    for (const result of cardResults) if (result.error) throw result.error
    ;[state.employees, state.profiles, state.contracts, state.taxes, state.children, state.documents, state.signingRequests,
      state.audits, state.issues, state.rules, state.mobileSubmissions, state.taxChoices] = cardResults.map(({ data }) => data || [])
    state.issues = state.issues.filter(isRelevantCardIssue)
    const csszUnavailable = Boolean(csszDraftResult.error || csszStatusResult.error)
    registrationTasks = csszUnavailable ? [] : currentRegistrationTasks(csszDraftResult.data, csszStatusResult.data)
    const requestedId = linkedEmployeeId
    linkedEmployeeId = null
    const linkedEmployee = requestedId ? employeeFor(requestedId) : null
    if (linkedEmployee && linkedEmployee.active !== true) el.activity.value = 'inactive'
    renderOverview()
    renderCompliance()
    if (linkedEmployee) {
      const onboarding = cardLink.get('onboarding') === '1' && linkedEmployee.active === true
      const review = cardLink.get('review')
      const firstTab = onboarding ? 'contracts' : ['mobile', 'documents', 'contracts'].includes(review) ? review : 'person'
      openProfile(linkedEmployee.id, firstTab)
      if (onboarding && isFirstContract(linkedEmployee.id)) openContractEditor()
    } else if (state.activeEmployeeId) renderActiveCard()
    if (requestedId && !linkedEmployee) setState('Tento zaměstnanec není v dostupné evidenci.', 'warning')
    else if (csszUnavailable) setState('Stavy registrací ČSSZ se nepodařilo načíst.', 'warning')
    else setState(`Načteno pro rok ${year}.`, 'success')
  } catch (error) {
    console.error(error)
    const missing = error?.code === 'PGRST205' || String(error?.message || '').includes('payroll_tax_declaration_versions')
    setState(missing ? 'Nová databázová část úplné mzdové karty ještě není nasazená.' : `Načtení selhalo: ${error.message}`, 'error')
    el.body.innerHTML = `<tr><td colspan="4" class="empty">Mzdové karty se nepodařilo načíst.</td></tr>`
  } finally { el.refresh.disabled = false }
}

function currentRegistrationTasks(drafts = [], submissionStates = []) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague', dateStyle: 'short' }).format(new Date())
  const [year, month] = today.split('-').map(Number)
  const next = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7)
  const periods = [today.slice(0, 7), next]
  const options = { employees: state.employees, submissionStates }
  const tasks = periods.flatMap(period => csszTasksForMonth(period, state.contracts, drafts, options)
    .map(task => [`${task.contract.id}:${task.action}`, { ...task, month: period }]))
  return [...new Map(tasks).values()]
}

function rowMatches(employee, contracts) {
  const query = normalizeSearch(el.search.value)
  if (!query) return true
  const profile = profileFor(employee.id)
  return normalizeSearch([
    fullName(employee), `${employee.surname ?? ''} ${employee.name ?? ''}`, employee.position,
    `${employee.name ?? ''} ${profile.birth_surname ?? ''}`, profile.personal_number,
    ...contracts.flatMap((c) => [c.job_title, c.contract_code, c.employment_kind])
  ].filter(Boolean).join(' ')).includes(query)
}

function renderOverview() {
  const people = state.employees.filter((employee) => {
    if (el.activity.value === 'all') return true
    return (employee.active === true) === (el.activity.value === 'active')
  })
  const counts = { attention: 0, waiting: 0, ready: 0 }
  const rows = people.map(employee => {
    const contracts = contractsFor(employee.id).filter(contract => contract.current_version)
    const tasks = overviewTasks(employee, contracts)
    const status = tasks[0]?.state || 'ready'
    counts[status]++
    return { employee, contracts, tasks, status }
  })
  const visible = rows.filter(({ employee, contracts, status }) =>
    (cardFilter === 'all' || cardFilter === status) && rowMatches(employee, contracts))
  const priority = { attention: 0, waiting: 1, ready: 2 }
  visible.sort((a, b) => priority[a.status] - priority[b.status] ||
    (a.tasks[0]?.date || '9999').localeCompare(b.tasks[0]?.date || '9999') ||
    employeeSortName(a.employee).localeCompare(employeeSortName(b.employee), 'cs'))
  el.personCount.textContent = people.length
  el.incompleteCount.textContent = counts.attention
  el.waitingCount.textContent = counts.waiting
  el.readyCount.textContent = counts.ready
  el.issueCount.textContent = state.issues.length || ''
  el.rowSummary.textContent = `${visible.length} z ${people.length} osob`
  el.body.innerHTML = visible.map(overviewRow).join('') || '<tr><td colspan="4" class="empty">Filtru neodpovídá žádná karta.</td></tr>'
}

function overviewRow({ employee, contracts, tasks, status }) {
  const id = esc(employee.id)
  const name = esc(fullName(employee))
  const profile = profileFor(employee.id)
  const identifier = [profile.personal_number && `Os. č. ${profile.personal_number}`, employee.active !== true && 'Neaktivní']
    .filter(Boolean).join(' · ')
  const shownContracts = contracts.filter(contract => contract.status !== 'ended')
  const contractList = (shownContracts.length ? shownContracts : contracts).map(contract =>
    `<li><span>${esc(kindLabel[contract.employment_kind] || contract.employment_kind)}</span>${esc(contract.job_title || 'Pozice neuvedena')}</li>`)
  const statusLabel = { attention: 'K řešení', waiting: 'Čeká se', ready: 'Bez otevřených kroků' }
  const items = tasks.map(task => {
    const label = esc(task.label)
    const action = task.href ? `<a href="${esc(task.href)}">${label}</a>` :
      `<button type="button" data-open-card="${id}" data-card-tab="${task.tab}">${label}</button>`
    return `<li>${action}${task.note ? `<small>${esc(task.note)}</small>` : ''}</li>`
  })
  return `<tr>
    <td class="overview-person"><button type="button" data-open-card="${id}">${name}</button>${identifier ? `<small>${esc(identifier)}</small>` : ''}</td>
    <td class="overview-relations">${contractList.length ? `<ul>${contractList.join('')}</ul>` : '<span class="overview-muted">—</span>'}</td>
    <td class="overview-steps"><strong class="overview-status ${status}">${statusLabel[status]}</strong>
      ${items.length ? `<ul>${items.slice(0, 2).join('')}</ul>` : ''}
      ${items.length > 2 ? `<details><summary>Další kroky (${items.length - 2})</summary><ul>${items.slice(2).join('')}</ul></details>` : ''}</td>
    <td class="overview-open"><button type="button" class="btn small" data-open-card="${id}" aria-label="Otevřít kartu: ${name}">Otevřít</button></td>
  </tr>`
}

function activateTab(name) {
  document.querySelectorAll('[data-tab]').forEach((button) => button.classList.toggle('active', button.dataset.tab === name))
  document.querySelectorAll('[data-panel]').forEach((panel) => panel.classList.toggle('active', panel.dataset.panel === name))
}

function openProfile(employeeId, tab = 'person') {
  state.activeEmployeeId = employeeId
  $('contractDraftFeedback').hidden = true
  const employee = employeeFor(employeeId); const profile = profileFor(employeeId)
  el.directoryEmployeeLink.href = `./employees.html?employee=${encodeURIComponent(employeeId)}`
  el.profileEmployeeId.value = employeeId; el.profileTitle.textContent = fullName(employee)
  for (const field of el.profileForm.elements) {
    if (!field.name) continue
    if (field.type === 'checkbox') field.checked = Boolean(profile[field.name])
    else field.value = profile[field.name] ?? (['citizenship_code', 'tax_residency_code', 'country_code'].includes(field.name) ? 'CZ' : '')
  }
  renderActiveCard(); activateTab(tab); el.profileDialog.showModal()
}

function renderActiveCard() {
  if (!state.activeEmployeeId) return
  const profile = profileFor(state.activeEmployeeId); const contracts = contractsFor(state.activeEmployeeId); const tax = taxFor(state.activeEmployeeId); const documents = documentsFor(state.activeEmployeeId)
  $('personalNumber').value = profile.personal_number || ''
  el.profileSubtitle.textContent = `${profile.personal_number ? `Osobní číslo ${profile.personal_number}` : 'Osobní číslo se přidělí při uložení karty'} · ${contracts.length} pracovních vztahů`
  const profileComplete = profile.birth_date && profile.national_id && profile.street && profile.city && profile.postal_code && profile.health_insurer_code
  el.personTabState.textContent = profileComplete ? '✓' : '!'; el.contractTabCount.textContent = contracts.length; el.taxTabState.textContent = taxCardStatus(tax).done ? '✓' : '!'; el.documentTabCount.textContent = documents.length
  el.mobileSubmissionCount.textContent = mobileSubmissionsFor(state.activeEmployeeId).filter((row) => row.status === 'submitted').length || ''
  renderMobileSubmissions(); renderContracts(); renderTax(); renderDocuments(); renderHistory()
}

const mobileFieldLabels = {
  birth_surname:'Rodné příjmení', birth_date:'Datum narození', national_id:'Rodné číslo / identifikátor', place_of_birth:'Místo narození', country_of_birth_code:'Země narození', citizenship_code:'Občanství', tax_residency_code:'Daňová rezidence',
  street:'Trvalý pobyt – ulice', city:'Trvalý pobyt – obec', postal_code:'Trvalý pobyt – PSČ', country_code:'Trvalý pobyt – země', residence_street:'Skutečné bydliště – ulice', residence_city:'Skutečné bydliště – obec', residence_postal_code:'Skutečné bydliště – PSČ', correspondence_street:'Korespondence – ulice', correspondence_city:'Korespondence – obec', correspondence_postal_code:'Korespondence – PSČ',
  personal_email:'Soukromý e-mail', personal_phone:'Soukromý telefon', payment_method:'Způsob výplaty', bank_account_prefix:'Předčíslí účtu', bank_account_number:'Číslo účtu', bank_code:'Kód banky', iban:'IBAN', health_insurer_code:'Zdravotní pojišťovna', disability_level:'Invalidita', ztp_p_holder:'ZTP/P', pension_recipient:'Pobírání důchodu', pension_type:'Typ důchodu', emergency_contact_name:'Nouzový kontakt', emergency_contact_phone:'Telefon nouzového kontaktu'
}
function proposedValue(value) { if (typeof value === 'boolean') return value ? 'Ano' : 'Ne'; if (value == null || value === '') return '—'; return String(value) }
function setMobileSubmissionFeedback(message = '', type = '') {
  if (!el.mobileSubmissionFeedback) return
  el.mobileSubmissionFeedback.hidden = !message
  el.mobileSubmissionFeedback.textContent = message
  el.mobileSubmissionFeedback.className = `mobile-review-feedback ${type}`.trim()
}
function renderMobileSubmissions() {
  const rows = mobileSubmissionsFor(state.activeEmployeeId)
  if (!el.mobileSubmissionList) return
  el.mobileSubmissionList.innerHTML = rows.map((row) => {
    const data = row.submitted_data || {}
    const fields = Object.entries(data).map(([key, value]) => `<div class="data-point"><span>${esc(mobileFieldLabels[key] || key)}</span><strong>${esc(proposedValue(value))}</strong></div>`).join('')
    const actions = row.status === 'submitted' ? `<div class="record-actions"><button class="btn small" data-reject-mobile="${row.id}" type="button">Vrátit k doplnění</button><button class="btn small primary" data-approve-mobile="${row.id}" type="button">Schválit a převzít</button></div>` : ''
    const status = { draft:'Rozepsáno', submitted:'Čeká na kontrolu', approved:'Schváleno', rejected:'Vráceno' }[row.status] || row.status
    return `<article class="record-card ${row.status}"><div class="record-card-head"><div><h4>${esc(status)}</h4><p>${dateTimeLabel(row.submitted_at || row.updated_at)} · úplnost ${Number(row.completion_percent || 0)} %${row.review_note ? ` · ${esc(row.review_note)}` : ''}</p></div>${actions}</div><div class="record-body">${fields || '<div class="data-point"><span>Údaje</span><strong>Bez změn</strong></div>'}</div></article>`
  }).join('') || '<div class="empty-state">Zaměstnanec zatím z mobilní aplikace nic neodeslal.</div>'
  document.querySelectorAll('[data-approve-mobile]').forEach((button) => button.addEventListener('click', () => reviewMobileSubmission(button.dataset.approveMobile, 'approved', button)))
  document.querySelectorAll('[data-reject-mobile]').forEach((button) => button.addEventListener('click', () => reviewMobileSubmission(button.dataset.rejectMobile, 'rejected', button)))
}

async function reviewMobileSubmission(id, decision, button = null) {
  const approved = decision === 'approved'
  const employeeId = state.activeEmployeeId
  if (approved && !confirm('Schválené údaje se přenesou do ostré mzdové karty a změna se zapíše do historie. Pokračovat?')) return
  const note = approved ? null : prompt('Co má zaměstnanec doplnit nebo opravit?')
  if (!approved && !note) return
  const pendingMessage = approved ? 'Přenáším schválené údaje…' : 'Vracím údaje k doplnění…'
  const successMessage = approved ? 'Údaje byly zkontrolovány a převzaty do mzdové karty.' : 'Údaje byly vráceny zaměstnanci k doplnění.'
  const originalLabel = button?.textContent || ''
  if (button) { button.disabled = true; button.textContent = approved ? 'Schvaluji…' : 'Vracím…' }
  setState(pendingMessage)
  setMobileSubmissionFeedback(pendingMessage)
  try {
    const { error } = await supabase.rpc('payroll_review_employee_profile_submission', { p_submission_id: id, p_decision: decision, p_note: note })
    if (error) throw error
    const preparation = approved ? await tryContractDrafts(employeeId) : {}
    await load()
    reportContractDraftPreparation(successMessage, employeeId, preparation)
    setMobileSubmissionFeedback(preparation.message || successMessage, preparation.type || 'success')
  } catch (error) {
    console.error(error)
    const message = `Vyřízení selhalo: ${error.message || 'Neznámá chyba'}`
    setState(message, 'error')
    setMobileSubmissionFeedback(message, 'error')
  } finally {
    if (button?.isConnected) { button.disabled = false; button.textContent = originalLabel }
  }
}

function renderContracts() {
  const contracts = contractsFor(state.activeEmployeeId)
  el.contractList.innerHTML = contracts.map((c) => `<article class="record-card ${c.record_state}"><div class="record-card-head"><div><h4>${esc(kindLabel[c.employment_kind] || c.employment_kind)} · ${esc(c.job_title || 'Bez pozice')}</h4><p>Verze ${c.version_no || 1}${c.contract_code ? ` · ${esc(c.contract_code)}` : ''} · ${c.status === 'ended' ? 'ukončeno' : c.record_state === 'locked' ? 'uzamčeno' : 'rozpracováno'}</p></div><div class="record-actions">${c.current_version && c.record_state === 'locked' && ['hpp', 'dpp', 'dpc', 'executive'].includes(c.employment_kind) ? `<a class="btn small" href="./payroll-registration.html?contract=${encodeURIComponent(c.id)}">Registrace ČSSZ</a>` : ''}${c.generate_contract_draft ? `<button class="btn small" data-information-details="${c.id}" type="button">Podklady k písemné informaci</button><button class="btn small" data-refresh-contract-draft="${c.id}" type="button">Připravit dokumenty</button>` : ''}${c.record_state === 'draft' ? `<button class="btn small" data-edit-contract="${c.id}" type="button">Upravit</button>${c.generate_contract_draft ? '' : `<button class="btn small primary" data-approve-contract="${c.id}" type="button">Schválit a uzamknout</button>`}` : `<button class="btn small" data-amend-contract="${c.id}" type="button">Vytvořit dodatek</button><button class="btn small" data-contract-document="${c.id}" type="button">Vytvořit dokument</button>`}</div></div><div class="record-body"><div class="data-point"><span>Platnost</span><strong>${dateLabel(c.valid_from)}${c.valid_to ? ` - ${dateLabel(c.valid_to)}` : ' - bez konce'}</strong></div><div class="data-point"><span>Odměna</span><strong>${money(c.base_amount)} ${payLabel[c.pay_type] || ''}</strong></div><div class="data-point"><span>Rozsah</span><strong>${c.weekly_hours != null ? `${c.weekly_hours} h týdně` : 'neuvedeno'}${c.schedule_days_per_week != null ? ` · ${c.schedule_days_per_week} dnů týdně` : ''}</strong></div><div class="data-point"><span>Místo práce</span><strong>${esc(c.workplace || 'neuvedeno')}</strong></div><div class="data-point"><span>Mzda platná od</span><strong>${dateLabel(c.wage_effective_from)}</strong></div><div class="data-point"><span>Pojištění</span><strong>${esc(c.insurer_registration_state || 'pending')}</strong></div><div class="data-point"><span>JMHZ</span><strong>${esc(c.jmhz_employment_id || 'ID zatím chybí')}</strong></div><div class="data-point"><span>Dokumenty</span><strong>${documentsFor(state.activeEmployeeId).filter((d) => String(d.contract_id) === String(c.id)).length}</strong></div></div></article>`).join('') || '<div class="empty-state">Zaměstnanec zatím nemá založený pracovní vztah.</div>'
  document.querySelectorAll('[data-refresh-contract-draft]').forEach((button) => button.addEventListener('click', async () => {
    const employeeId = state.activeEmployeeId
    button.disabled = true
    try {
      const preparation = await tryContractDrafts(employeeId, button.dataset.refreshContractDraft, true)
      await load()
      reportContractDraftPreparation('Návrh je v dokumentech zaměstnance.', employeeId, preparation)
    } finally { button.disabled = false }
  }))
  document.querySelectorAll('[data-information-details]').forEach((button) => {
    button.addEventListener('click', () => openInformationDetails(button.dataset.informationDetails))
  })
  document.querySelectorAll('[data-edit-contract]').forEach((b) => b.addEventListener('click', () => openContractEditor(b.dataset.editContract)))
  document.querySelectorAll('[data-approve-contract]').forEach((b) => b.addEventListener('click', () => approveContract(b.dataset.approveContract)))
  document.querySelectorAll('[data-amend-contract]').forEach((b) => b.addEventListener('click', () => startAmendment(b.dataset.amendContract)))
  document.querySelectorAll('[data-contract-document]').forEach((b) => b.addEventListener('click', () => openDocumentEditor(b.dataset.contractDocument)))
}

function isFirstContract(employeeId) {
  return !state.contracts.some((contract) => String(contract.employee_id) === String(employeeId))
}

function newContractDefaults(employeeId) {
  const defaults = {
    employee_id: employeeId, employment_kind: 'hpp', work_pattern: 'regular', pay_type: 'monthly',
    work_location_type: 'fixed', insurer_registration_state: 'pending', record_state: 'draft',
    attendance_tracking: true, generate_contract_draft: true, dpp_max_hours: 300
  }
  const employee = employeeFor(employeeId)
  if (!employee || !isFirstContract(employeeId)) return defaults
  const kind = employee.employment_type === 'external' ? 'other' : employee.employment_type || defaults.employment_kind
  const weeklyHours = numberOrNull(employee.contracted_weekly_hours)
  const annualHours = numberOrNull(employee.annual_hours_limit)
  return {
    ...defaults,
    employment_kind: kind,
    job_title: employee.position,
    valid_from: employee.employment_start_date,
    valid_to: employee.employment_end_date,
    contract_term: employee.employment_end_date ? 'fixed' : null,
    wage_effective_from: employee.employment_start_date,
    primary_contract: true,
    weekly_hours: weeklyHours !== null && weeklyHours <= 40 ? weeklyHours : null,
    information_expected_weekly_hours: kind === 'dpp' && weeklyHours > 0 && weeklyHours <= 40 ? weeklyHours : null,
    dpp_max_hours: annualHours === null ? defaults.dpp_max_hours
      : Number.isInteger(annualHours) && annualHours >= 1 && annualHours <= 300 ? annualHours : null
  }
}

let representativeChoicesRequest
function openContractEditor(contractId = null) {
  el.contractForm.reset()
  const contract = contractId ? state.contracts.find((row) => String(row.id) === String(contractId)) : null
  el.contractDialogTitle.textContent = contract ? `Upravit ${kindLabel[contract.employment_kind] || 'vztah'}` : 'Nový pracovní vztah'
  const source = contract || newContractDefaults(state.activeEmployeeId)
  for (const field of el.contractForm.elements) {
    if (!field.name) continue
    if (field.type === 'checkbox') field.checked = Boolean(source[field.name])
    else if (['social_insurance_participation', 'health_insurance_participation'].includes(field.name)) field.value = source[field.name] == null ? '' : String(source[field.name])
    else field.value = source[field.name] ?? ''
  }
  updateContractDraftFields()
  el.contractDialog.showModal()
  loadContractRepresentativeChoices(source.employee_id, source.employer_director_id)
}

async function loadContractRepresentativeChoices(employeeId, selectedId) {
  const request = Symbol()
  representativeChoicesRequest = request
  const select = el.contractForm.elements.employer_director_id
  const status = $('employerRepresentativesStatus')
  select.disabled = true
  select.replaceChildren(new Option('Vyberte jednatele', ''))
  $('employerChairName').textContent = '—'
  status.textContent = 'Načítám oprávněné zástupce…'
  try {
    const { data, error } = await supabase.functions.invoke('payroll-document-generator', {
      body: { action: 'contract_representative_choices', employee_id: employeeId },
    })
    if (representativeChoicesRequest !== request || !el.contractDialog.open) return
    if (error) throw new Error(await signingServiceError(error))
    $('employerChairName').textContent = data.chair
    select.append(...data.directors.map(person => new Option(person.name, person.id, false, person.id === selectedId)))
    select.disabled = !data.directors.length
    status.textContent = data.directors.length ? 'Obě jména se vyplní do PDF i do podpisových rolí.' : 'Pro tuto smlouvu není dostupný druhý jednatel.'
  } catch (error) {
    if (representativeChoicesRequest === request) status.textContent = error.message
  }
}

function updateContractDraftFields() {
  const fields = el.contractForm.elements
  const eligible = ['hpp', 'dpp'].includes(fields.employment_kind.value) && !fields.signed_on.value
  $('employerRepresentativesField').hidden = !eligible || !fields.generate_contract_draft.checked
  $('autoContractDraftField').hidden = !eligible
  $('dppMaxHoursField').hidden = fields.employment_kind.value !== 'dpp'
  $('autoContractDraftField').style.display = eligible ? '' : 'none'
  $('dppMaxHoursField').style.display = $('dppMaxHoursField').hidden ? 'none' : ''
  fields.dpp_max_hours.disabled = $('dppMaxHoursField').hidden
  toggleInformationField('informationExpectedHoursField', fields.information_expected_weekly_hours, eligible && fields.generate_contract_draft.checked && fields.employment_kind.value === 'dpp')
  toggleInformationField('informationAveragingField', fields.information_averaging_weeks, eligible && fields.generate_contract_draft.checked && fields.employment_kind.value === 'hpp' && fields.work_pattern.value === 'irregular')

}

function contractPayload() {
  const form = new FormData(el.contractForm); const payload = Object.fromEntries(form.entries())
  const numeric = ['weekly_hours', 'schedule_days_per_week', 'base_amount', 'payday_day', 'vacation_hours', 'dpp_max_hours', 'information_expected_weekly_hours', 'information_averaging_weeks']; const nullable = ['contract_code', 'valid_to', 'signed_on', 'probation_until', 'department', 'cz_isco_code', 'work_description', 'shift_pattern', 'notice_terms', 'collective_agreement', 'social_security_authority', 'jmhz_employment_id', 'payroll_notes', 'contract_term', 'information_development']
  numeric.forEach((key) => { payload[key] = numberOrNull(payload[key]) }); nullable.forEach((key) => { payload[key] = emptyToNull(payload[key]) })
  if (!payload.id && payload.employment_kind === 'hpp' && payload.work_pattern === 'regular' && payload.schedule_days_per_week == null) {
    payload.schedule_days_per_week = 5
  }
  payload.social_insurance_participation = boolOrNull(payload.social_insurance_participation); payload.health_insurance_participation = boolOrNull(payload.health_insurance_participation)
  ;['small_scale_employment', 'primary_contract', 'attendance_tracking', 'route_bonus_eligible'].forEach((key) => { payload[key] = el.contractForm.elements[key].checked })
  payload.generate_contract_draft = !$('autoContractDraftField').hidden && el.contractForm.elements.generate_contract_draft.checked
  if (!payload.generate_contract_draft) delete payload.employer_director_id
  else if (Object.hasOwn(payload, 'employer_director_id')) payload.employer_director_id = emptyToNull(payload.employer_director_id)
  payload.schedule_hours_per_week = payload.weekly_hours; payload.status = payload.valid_from ? 'active' : 'draft'; delete payload.id
  return payload
}

async function saveContractDraft() {
  if (!el.contractForm.reportValidity()) return
  el.saveContract.disabled = true; setState('Ukládám pracovní vztah…')
  try {
    const id = el.contractForm.elements.id.value; const payload = contractPayload()
    const table = supabase.from('payroll_employment_contracts')
    const query = id ? table.update(payload).eq('id', id) : table.insert(payload)
    const { data, error } = await query.select('id').single()
    if (error) throw error
    el.contractDialog.close()
    const preparation = payload.generate_contract_draft ? await tryContractDrafts(payload.employee_id, data.id, true) : {}
    await load()
    reportContractDraftPreparation('Pracovní vztah byl uložen.', payload.employee_id, preparation)
  } catch (error) { setState(`Uložení selhalo: ${error.message}`, 'error') } finally { el.saveContract.disabled = false }
}

async function tryContractDrafts(employeeId, contractId, force = false) {
  if (!force && !contractsFor(employeeId).some((contract) => contract.generate_contract_draft)) return {}
  try {
    const { data, error } = await supabase.functions.invoke('payroll-document-generator', {
      body: { action: 'prepare_contract_drafts', employee_id: employeeId, contract_id: contractId },
    })
    if (error) throw new Error(await signingServiceError(error))
    const results = data.results || []
    const updated = results.filter((result) => result.status === 'generated')
    const messages = updated.map((result) => result.kind === 'information' ? 'Písemná informace' : 'Smlouva')
    const ready = updated.length ? `${[...new Set(messages)].join(' a ')} v Dokumentech ke kontrole.` : ''
    const missing = (kind) => [...new Set(results.filter((item) => (item.kind || 'contract') === kind).flatMap((item) => item.missing || []))]
    const contractMissing = missing('contract')
    const infoMissing = missing('information').filter((field) => !contractMissing.includes(field))
    const notices = data.review_notices || []
    const mailFailed = notices.some((notice) => notice.status === 'failed')
    return {
      message: [
        ready,
        contractMissing.length ? `Ke smlouvě doplňte ${contractMissing.join(', ')}.` : '',
        infoMissing.length ? `K písemné informaci doplňte ${infoMissing.join(', ')}.` : '',
        notices.some((notice) => notice.status === 'sent') ? 'Autorovi pozvánky byl odeslán e-mail ke kontrole.' : '',
        mailFailed ? 'E-mail s upozorněním se nepodařilo odeslat. V pracovních vztazích znovu zvolte Připravit dokumenty.' : '',
      ].filter(Boolean).join(' '),
      type: contractMissing.length || infoMissing.length || mailFailed ? 'warning' : 'success',
      showDocuments: updated.length > 0 || (force && results.some((result) => result.status === 'unchanged')),
    }
  } catch (error) {
    return { message: `Příprava návrhu selhala. V pracovních vztazích ji můžete zopakovat. ${error.message}`, type: 'error' }
  }
}

function reportContractDraftPreparation(savedMessage, employeeId, preparation) {
  const message = [savedMessage, preparation.message].filter(Boolean).join(' ')
  setState(message, preparation.type || 'success')
  if (state.activeEmployeeId !== employeeId || !el.profileDialog.open) return
  const feedback = $('contractDraftFeedback')
  feedback.hidden = !preparation.message
  feedback.textContent = message
  feedback.className = `mobile-review-feedback ${preparation.type || ''}`.trim()
  if (preparation.showDocuments) activateTab('documents')
}

function toggleInformationField(id, input, visible) {
  const field = $(id)
  field.hidden = !visible
  field.style.display = visible ? '' : 'none'
  input.disabled = !visible
}

const informationDetailsDialog = $('informationDetailsDialog')
const informationDetailsForm = $('informationDetailsForm')
const informationFields = [
  'information_expected_weekly_hours', 'information_averaging_weeks',
  'collective_agreement', 'social_security_authority', 'information_development',
]

function openInformationDetails(id) {
  const contract = contractsFor(state.activeEmployeeId).find((row) => row.id === id)
  if (!contract) return
  const fields = informationDetailsForm.elements
  fields.contract_id.value = id
  for (const field of informationFields) fields[field].value = contract[field] ?? ''
  toggleInformationField('detailsExpectedHoursField', fields.information_expected_weekly_hours, contract.employment_kind === 'dpp')
  toggleInformationField('detailsAveragingField', fields.information_averaging_weeks, contract.employment_kind === 'hpp' && contract.work_pattern === 'irregular')
  $('informationDetailsSubtitle').textContent = `${kindLabel[contract.employment_kind]} · ${contract.job_title}`
  $('informationDetailsError').hidden = true
  informationDetailsDialog.showModal()
}

$('closeInformationDetails').addEventListener('click', () => informationDetailsDialog.close())
$('cancelInformationDetails').addEventListener('click', () => informationDetailsDialog.close())
informationDetailsForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  const data = new FormData(informationDetailsForm)
  const employeeId = state.activeEmployeeId
  const id = data.get('contract_id')
  event.submitter.disabled = true
  try {
    const { error } = await supabase.rpc('payroll_save_employment_information_details', {
      p_contract_id: id,
      p_expected_weekly_hours: numberOrNull(data.get('information_expected_weekly_hours')),
      p_averaging_weeks: numberOrNull(data.get('information_averaging_weeks')),
      p_collective_agreement: emptyToNull(data.get('collective_agreement')),
      p_social_security_authority: emptyToNull(data.get('social_security_authority')),
      p_development: emptyToNull(data.get('information_development')),
    })
    if (error) throw error
    informationDetailsDialog.close()
    const preparation = await tryContractDrafts(employeeId, id, true)
    await load()
    reportContractDraftPreparation('Podklady k písemné informaci byly uloženy.', employeeId, preparation)
  } catch (error) {
    const feedback = $('informationDetailsError')
    feedback.textContent = error.message
    feedback.hidden = false
  } finally { event.submitter.disabled = false }
})

async function approveContractDraft(id, button) {
  const document = state.documents.find((item) => String(item.id) === String(id))
  if (!document) return
  const information = document.template_code === informationTemplate
  const question = information
    ? 'Potvrďte, že jste zkontrolovali údaje v tomto PDF písemné informace.'
    : 'Potvrďte, že jste si přečetli a zkontrolovali toto PDF. Schválením se uzamknou údaje úvazku a zpřístupní se předání k podpisu.'
  if (!confirm(question)) return
  button.disabled = true
  try {
    const { error } = await supabase.rpc(information ? 'payroll_review_employment_information' : 'payroll_review_contract_draft', {
      p_document_id: document.id, p_sha256: document.file_sha256,
    })
    if (error) throw error
    await load()
    const message = information ? 'Písemná informace je zkontrolovaná a připravená k samostatnému předání zaměstnanci.'
      : 'PDF bylo schváleno. Dokument můžete předat k podpisu.'
    reportContractDraftPreparation('', document.employee_id, { message, type: 'success' })
  } catch (error) {
    reportContractDraftPreparation('', document.employee_id, { message: `Schválení PDF se nepodařilo. ${error.message}`, type: 'error' })
  } finally { button.disabled = false }
}

async function approveContract(id) {
  if (!confirm('Schválením se údaje uzamknou. Další změna bude možná pouze dodatkem. Pokračovat?')) return
  setState('Kontroluji a uzamykám pracovní vztah…')
  const { error } = await supabase.rpc('payroll_approve_contract', { p_contract_id: id })
  if (error) return setState(`Schválení selhalo: ${error.message}`, 'error')
  await load(); setState('Pracovní vztah je uzamčený a jeho verze byla archivována.', 'success')
}

async function startAmendment(id) {
  const effective = prompt('Od kterého data má být dodatek účinný? (RRRR-MM-DD)', new Date().toISOString().slice(0, 10))
  if (!effective) return
  const { data, error } = await supabase.rpc('payroll_start_contract_amendment', { p_contract_id: id, p_effective_from: effective })
  if (error) return setState(`Dodatek nelze založit: ${error.message}`, 'error')
  await load(); openContractEditor(data.id)
}

async function saveProfileForm() {
  if (!el.profileForm.reportValidity()) return
  const employeeId = state.activeEmployeeId
  const form = new FormData(el.profileForm); const payload = {}
  for (const [key, value] of form.entries()) payload[key] = emptyToNull(value)
  ;['health_insurance_minimum_exemption', 'ztp_p_holder', 'student_status'].forEach((key) => { payload[key] = el.profileForm.elements[key].checked })
  payload.disability_level = Number(payload.disability_level || 0)
  el.saveProfile.disabled = true; setState('Ukládám osobní kartu…')
  try {
    const { error } = await supabase.from('payroll_employee_profiles').upsert({ employee_id: employeeId, ...payload }, { onConflict: 'employee_id' })
    if (error) throw error
    const preparation = await tryContractDrafts(employeeId)
    await load()
    reportContractDraftPreparation('Osobní karta byla uložena.', employeeId, preparation)
  } catch (error) { setState(`Uložení selhalo: ${error.message}`, 'error') } finally { el.saveProfile.disabled = false }
}

const taxCollection = {
  dialog: $('taxCollectionDialog'), status: $('taxCollectionStatus'),
  people: $('taxCollectionPeople'), publish: $('publishTaxCollection'), refresh: $('refreshTaxCollection'),
  year: null, targets: [],
}

async function loadTaxCollection(publish = false) {
  taxCollection.refresh.disabled = true
  taxCollection.publish.disabled = true
  taxCollection.status.textContent = publish ? 'Připravuji upozornění…' : 'Načítám přehled…'
  try {
    const { data, error } = await supabase.rpc('payroll_start_tax_collection', {
      p_year: taxCollection.year, p_employee_ids: publish ? taxCollection.targets : null,
    })
    if (error) throw error
    const people = data || []
    const canPublish = person => person.eligible && person.notice_status === 'ready'
    const labels = {
      ready: 'Připraveno k rozeslání', missing_email: 'Chybí e-mail', mobile_only: 'Zpřístupněno v mobilu, chybí e-mail', no_account: 'Chybí účet do mobilu',
      completed: 'Už vyplněno', queued: 'Čeká na odeslání', sending: 'Odesílá se',
      sent: 'Odesláno', failed: 'Odeslání selhalo', cancelled: 'Upozornění zrušeno',
    }
    taxCollection.targets = people.filter(canPublish).map(person => person.employee_id)
    taxCollection.people.innerHTML = people.length ? people.map(person => `<div class="data-point"><strong>${esc(person.employee_name)}</strong><span>${esc(labels[person.notice_status])}</span></div>`).join('')
      : '<p>Pro tento rok nejsou způsobilé mzdové karty.</p>'
    taxCollection.status.textContent = `${taxCollection.year} · Otázka se zobrazí automaticky v mobilní sekci Moje. E-mailové upozornění odešlete samostatně.`
    taxCollection.publish.disabled = !taxCollection.targets.length
    if (publish) await load()
  } catch (error) {
    taxCollection.status.textContent = error.message
  } finally { taxCollection.refresh.disabled = false }
}

$('taxCollectionBtn').addEventListener('click', () => {
  taxCollection.year = Number(el.year.value)
  taxCollection.people.textContent = ''
  taxCollection.dialog.showModal()
  loadTaxCollection()
})
$('closeTaxCollection').addEventListener('click', () => taxCollection.dialog.close())
taxCollection.refresh.addEventListener('click', () => loadTaxCollection())
taxCollection.publish.addEventListener('click', () => loadTaxCollection(true))

function renderTax() {
  const tax = taxFor(state.activeEmployeeId)
  const choices = choicesForTax(tax)
  const reviewRequired = Boolean(choices && (choices.status !== 'reviewed' || choices.choice !== 'olmika'))
  el.prepareTax.disabled = reviewRequired
  el.taxPanel.innerHTML = tax ? `<article class="tax-summary">
    <div><h4>25 5457 · vzor ${esc(tax.form_version)} · verze ${tax.version_no}</h4>
      <p>${esc(taxCardStatus(tax, choices).label)} · období ${tax.tax_year}${tax.signed_at ? ` · podepsáno ${dateTimeLabel(tax.signed_at)}` : ''}</p></div>
    <div class="record-actions">
      ${tax.status === 'draft' && !reviewRequired ? '<button class="btn small" id="editTaxBtn" type="button">Upravit</button>' : ''}
      ${tax.document_id ? `<button class="btn small" data-open-document="${tax.document_id}" type="button">Otevřít PDF</button>` : ''}
      ${tax.status === 'prepared' ? '<button class="btn small primary" id="sendTaxSignBtn" type="button">Odeslat k podpisu</button>' : ''}
    </div></article>` : '<div class="empty-state">Pro zvolený rok zatím není připravené Prohlášení poplatníka.</div>'
  if (choices) renderTaxChoices(tax, choices)
  const children = tax ? state.children.filter((c) => String(c.declaration_version_id) === String(tax.id)) : []
  el.childList.innerHTML = children.map((child) => `<article class="record-card"><div class="record-card-head"><div><h4>${esc(child.full_name)}</h4><p>${esc(child.national_id || dateLabel(child.birth_date))}</p></div><span class="badge">${child.claimed ? `${child.claim_order || '—'}. dítě` : 'neuplatňuje se'}</span></div><div class="record-body"><div class="data-point"><span>Měsíce</span><strong>${esc((child.months || []).join(', ') || 'neuvedeno')}</strong></div><div class="data-point"><span>ZTP/P</span><strong>${child.ztp_p ? 'Ano' : 'Ne'}</strong></div><div class="data-point"><span>Zletilé dítě</span><strong>${child.adult_child ? 'Ano' : 'Ne'}</strong></div></div></article>`).join('') || '<div class="empty-state">Žádné vyživované dítě není evidováno.</div>'
  $('editTaxBtn')?.addEventListener('click', () => openTaxEditor(tax))
  $('sendTaxSignBtn')?.addEventListener('click', () => sendForSignature(tax.document_id))
  el.taxPanel.querySelector('[data-open-document]')?.addEventListener('click', () => openDocument(tax.document_id))
}

function renderTaxChoices(tax, choices) {
  const statuses = { open: 'Čeká na zaměstnance', submitted: 'Ke kontrole', returned: 'Vráceno k doplnění', reviewed: 'Zkontrolováno' }
  const answers = { olmika: 'Učiní prohlášení u OLMIKY', elsewhere: 'Prohlášení ve stejném období u jiného zaměstnavatele', decline: 'Nyní prohlášení u OLMIKY neučiní' }
  const credits = [choices.taxpayer_credit && 'Poplatník', choices.disability_level && (choices.disability_level === 3 ? 'Invalidita III.' : 'Invalidita I./II.'),
    choices.ztp_p_credit && 'ZTP/P', choices.student_credit && 'Student', choices.claims_children && 'Děti'].filter(Boolean)
  el.taxPanel.insertAdjacentHTML('beforeend', `<article class="record-card">
    <div class="record-card-head"><div><h4>Odpověď z mobilu</h4><p>${esc(statuses[choices.status])}${choices.submitted_at ? ` · ${dateTimeLabel(choices.submitted_at)}` : ''}</p></div>
      <div class="record-actions">${choices.status === 'submitted' ? '<button class="btn small primary" id="approveTaxChoices" type="button">Potvrdit kontrolu</button>' : ''}
        ${tax.status === 'draft' && ['submitted','reviewed'].includes(choices.status) ? '<button class="btn small" id="returnTaxChoices" type="button">Vrátit k doplnění</button>' : ''}</div>
    </div>
    ${choices.choice ? `<div class="record-body"><div class="data-point"><span>Rozhodnutí</span><strong>${esc(answers[choices.choice])}</strong></div>
      ${choices.choice === 'olmika' ? `<div class="data-point"><span>Od měsíce</span><strong>${esc(choices.from_month)} / ${tax.tax_year}</strong></div>
      <div class="data-point"><span>Zvolené slevy a zvýhodnění</span><strong>${esc(credits.join(', ') || 'Žádné')}</strong></div>` : ''}
    </div>` : ''}
    ${choices.review_note ? `<p>${esc(choices.review_note)}</p>` : ''}
    ${choices.claims_children ? '<p>Před vytvořením PDF doplňte a ověřte údaje o dětech a související doklady.</p>' : ''}
  </article>`)
  $('approveTaxChoices')?.addEventListener('click', () => reviewTaxChoices(tax.id, true))
  $('returnTaxChoices')?.addEventListener('click', () => {
    const note = window.prompt('Co má zaměstnanec doplnit?')?.trim()
    if (note) reviewTaxChoices(tax.id, false, note)
  })
}

async function reviewTaxChoices(declarationId, accepted, note = null) {
  const { error } = await supabase.rpc('payroll_review_tax_choices', {
    p_declaration_id: declarationId, p_accept: accepted, p_note: note,
  })
  if (error) return setState(error.message, 'error')
  await load()
  setState(accepted ? 'Kontrola je uložená.' : 'Odpověď byla vrácena k doplnění.', 'success')
}

function openTaxEditor(tax = null) {
  el.taxForm.reset(); const profile = profileFor(state.activeEmployeeId)
  const source = tax || { tax_year: Number(el.year.value), declaration_type: 'regular', form_version: Number(el.year.value) >= 2027 ? '28' : '27', taxpayer_credit: true, disability_credit_level: profile.disability_level || 0, ztp_p_credit: profile.ztp_p_holder, student_credit: profile.student_status, statement_data: {} }
  const extra = source.statement_data || {}
  for (const field of el.taxForm.elements) {
    if (!field.name) continue
    const value = source[field.name] ?? extra[field.name]
    if (field.type === 'checkbox') field.checked = Boolean(value)
    else if (['spouse_shared_household', 'spouse_employed', 'spouse_claims_child_credit'].includes(field.name)) field.value = value == null ? '' : String(value)
    else field.value = value ?? ''
  }
  el.taxDialog.showModal()
}

async function saveTaxAndGenerate() {
  if (!el.taxForm.reportValidity()) return
  const form = new FormData(el.taxForm); const current = taxFor(state.activeEmployeeId); const statementData = {}
  ;['spouse_name', 'spouse_national_id', 'spouse_address'].forEach((key) => { statementData[key] = emptyToNull(form.get(key)) })
  const payload = { employee_id: state.activeEmployeeId, tax_year: Number(form.get('tax_year')), version_no: current?.status === 'signed' ? Number(current.version_no) + 1 : Number(current?.version_no || 1), form_version: Number(form.get('tax_year')) >= 2027 ? '28' : '27', declaration_type: form.get('declaration_type'), valid_from_month: numberOrNull(form.get('valid_from_month')), valid_to_month: numberOrNull(form.get('valid_to_month')), status: 'draft', taxpayer_credit: el.taxForm.elements.taxpayer_credit.checked, disability_credit_level: Number(form.get('disability_credit_level') || 0), ztp_p_credit: el.taxForm.elements.ztp_p_credit.checked, student_credit: el.taxForm.elements.student_credit.checked, other_employer_declaration: el.taxForm.elements.other_employer_declaration.checked, spouse_shared_household: boolOrNull(form.get('spouse_shared_household')), spouse_employed: boolOrNull(form.get('spouse_employed')), spouse_claims_child_credit: boolOrNull(form.get('spouse_claims_child_credit')), spouse_employer_name: emptyToNull(form.get('spouse_employer_name')), spouse_employer_address: emptyToNull(form.get('spouse_employer_address')), statement_data: statementData }
  const choices = choicesForTax(current)
  if (choices && (choices.status !== 'reviewed' || choices.choice !== 'olmika' ||
      choices.from_month !== payload.valid_from_month || choices.taxpayer_credit !== payload.taxpayer_credit ||
      choices.disability_level !== payload.disability_credit_level || choices.ztp_p_credit !== payload.ztp_p_credit ||
      choices.student_credit !== payload.student_credit || payload.other_employer_declaration)) {
    return setState('Údaje neodpovídají potvrzené odpovědi. Případnou změnu vraťte zaměstnanci k doplnění.', 'error')
  }
  if (payload.other_employer_declaration) return setState('Nelze vytvořit běžné prohlášení: zaměstnanec označil souběžné prohlášení u jiného plátce.', 'error')
  el.saveTax.disabled = true; setState('Připravuji oficiální tiskopis k podpisu…')
  try {
    let taxId = current?.status === 'draft' ? current.id : null
    const result = taxId ? await supabase.from('payroll_tax_declaration_versions').update(payload).eq('id', taxId).select().single() : await supabase.from('payroll_tax_declaration_versions').insert(payload).select().single()
    if (result.error) throw result.error
    taxId = result.data.id
    const generated = await supabase.functions.invoke('payroll-document-generator', { body: { action: 'generate_tax_declaration', employee_id: state.activeEmployeeId, declaration_id: taxId } })
    if (generated.error) {
      const details = await generated.error.context?.json?.().catch(() => null)
      throw new Error(details?.error || generated.error.message)
    }
    el.taxDialog.close(); await load(); setState('Prohlášení bylo předvyplněno a připraveno k podpisu.', 'success')
  } catch (error) { setState(`Příprava formuláře selhala: ${error.message}`, 'error') } finally { el.saveTax.disabled = false }
}

function addChildInline() {
  const tax = taxFor(state.activeEmployeeId)
  if (!tax || tax.status !== 'draft') return setState('Dítě lze doplnit pouze do rozpracovaného prohlášení. Otevřete nebo vytvořte jeho novou verzi.', 'error')
  el.childList.insertAdjacentHTML('afterbegin', `<article class="record-card draft" id="newChildCard"><div class="record-body"><label class="data-point"><span>Jméno a příjmení</span><input id="childName" /></label><label class="data-point"><span>Rodné číslo</span><input id="childNationalId" /></label><label class="data-point"><span>Datum narození</span><input id="childBirthDate" type="date" /></label><label class="data-point"><span>Pořadí</span><select id="childOrder"><option value="1">1. dítě</option><option value="2">2. dítě</option><option value="3">3. a další</option></select></label><label class="data-point"><span>Měsíce (např. 1,2,3)</span><input id="childMonths" value="1,2,3,4,5,6,7,8,9,10,11,12" /></label><label class="check"><input id="childZtp" type="checkbox" /><span>ZTP/P</span></label><label class="check"><input id="childAdult" type="checkbox" /><span>Zletilé dítě</span></label></div><div class="record-card-head"><span></span><div class="record-actions"><button class="btn small" id="cancelChildBtn" type="button">Zrušit</button><button class="btn small primary" id="saveChildBtn" type="button">Uložit dítě</button></div></div></article>`)
  $('cancelChildBtn').addEventListener('click', () => $('newChildCard').remove()); $('saveChildBtn').addEventListener('click', saveChild)
}

async function saveChild() {
  const tax = taxFor(state.activeEmployeeId); const name = $('childName').value.trim(); if (!name) return
  const months = $('childMonths').value.split(',').map((x) => Number(x.trim())).filter((x) => x >= 1 && x <= 12)
  const { error } = await supabase.from('payroll_tax_declaration_children').insert({ declaration_version_id: tax.id, full_name: name, national_id: emptyToNull($('childNationalId').value), birth_date: emptyToNull($('childBirthDate').value), claim_order: Number($('childOrder').value), claimed: true, ztp_p: $('childZtp').checked, adult_child: $('childAdult').checked, months })
  if (error) return setState(`Dítě se nepodařilo uložit: ${error.message}`, 'error')
  await load()
}

function signedCopyDelivery(request) {
  if (request?.document_regime !== 'contract_conclusion' || request.status !== 'signed') return null
  const delivery = request.evidence?.delivery || {}
  if (request.delivery_status === 'failed') return { label: 'Odeslání e-mailu se nezdařilo', tone: 'waiting' }
  if (request.delivery_status === 'pending') return { label: 'Čeká na odeslání kopie', tone: 'waiting' }
  if (request.delivery_status !== 'sent') return null
  if (request.delivery_provider_id === 'manual-confirmation') return { label: 'Ruční odeslání evidováno', tone: 'waiting' }
  const events = {
    delivered: ['Doručeno na poštovní server příjemce', 'signed'],
    opened: ['Doručeno · Resend zaznamenal otevření', 'signed'],
    clicked: ['Doručeno · Resend zaznamenal kliknutí', 'signed'],
    complained: ['Doručeno · označeno jako spam', 'waiting'],
    delivery_delayed: ['Doručení se zpozdilo', 'waiting'],
    bounced: ['Nedoručeno · poštovní server zprávu odmítl', 'waiting'],
    failed: ['Nedoručeno · Resend hlásí chybu odeslání', 'waiting'],
    suppressed: ['Nedoručeno · Resend odeslání potlačil', 'waiting'],
    canceled: ['Odeslání bylo zrušeno', 'waiting'],
  }
  const [label, tone] = events[delivery.provider_event] || ['Odesláno · doručení nepotvrzeno', 'waiting']
  return { label, tone, checkedAt: delivery.checked_at }
}

function renderDocuments() {
  const documents = documentsFor(state.activeEmployeeId)
  el.documentList.innerHTML = documents.map((d) => { const information = d.template_code === informationTemplate; const reference = isReferenceCopy(d); const reviewPending = (information || d.template_code === autoContractTemplate) && d.lifecycle_state === 'draft'; const request = state.signingRequests.find((row) => String(row.document_id) === String(d.id)); const deliveryNeedsAction = d.lifecycle_state === 'signed' && request?.document_regime === 'contract_conclusion' && ['pending', 'failed'].includes(request.delivery_status); const copyDelivery = signedCopyDelivery(request); const checkDelivery = copyDelivery && request.delivery_status === 'sent' && /^[0-9a-f-]{36}$/i.test(request.delivery_provider_id || ''); return `<article class="record-card ${d.lifecycle_state === 'signed' ? 'locked' : ''}"><div class="record-card-head"><div><h4>${esc(d.title)}</h4><p>${esc(information ? 'Písemná informace' : documentLabel[d.document_type] || d.document_type)} · verze ${d.version_no} · ${dateTimeLabel(d.created_at)}</p></div><div class="record-actions"><span class="badge ${d.lifecycle_state === 'signed' ? 'signed' : 'waiting'}">${d.lifecycle_state === 'signed' ? '🔒 ' : ''}${esc(reference ? 'Přiložená kopie' : reviewPending ? 'Ke kontrole' : information && d.lifecycle_state === 'prepared' ? 'Zkontrolováno' : stateLabel[d.lifecycle_state] || d.lifecycle_state)}</span>${copyDelivery ? `<span class="badge ${copyDelivery.tone}">${esc(copyDelivery.label)}</span>` : ''}${checkDelivery ? `<button class="btn small" data-verify-delivery="${request.id}" type="button">Ověřit doručení</button>` : ''}${d.storage_path ? `<button class="btn small" data-open-document="${d.id}" type="button">Otevřít</button>` : ''}${reviewPending ? `<button class="btn small primary" data-approve-contract-draft="${d.id}" type="button">${information ? 'Potvrdit kontrolu PDF' : 'Schválit PDF k podpisu'}</button>` : ''}${!information && d.lifecycle_state === 'prepared' ? `<button class="btn small primary" data-send-sign="${d.id}" type="button">${reference ? 'Použít k podpisu' : 'Odeslat k podpisu'}</button>` : ''}${deliveryNeedsAction ? `<button class="btn small primary" data-retry-delivery="${request.id}" type="button">Odeslat kopii e-mailem</button><button class="btn small" data-record-delivery="${request.id}" type="button">Evidovat ručně odesláno</button>` : ''}</div></div><div class="record-body"><div class="data-point"><span>Účinnost</span><strong>${dateLabel(d.effective_from)}</strong></div><div class="data-point"><span>Šablona</span><strong>${esc(d.template_code || 'nahraný dokument')} ${esc(d.template_version || '')}</strong></div><div class="data-point"><span>Otisk souboru</span><strong>${d.file_sha256 ? `${esc(d.file_sha256.slice(0, 12))}…` : 'zatím chybí'}</strong></div>${information || reference ? '' : `<div class="data-point"><span>Podpis</span><strong>${d.signed_at ? dateTimeLabel(d.signed_at) : 'čeká'}</strong></div>`}${request?.delivery_email ? `<div class="data-point"><span>Soukromý e-mail pro kopii</span><strong>${esc(request.delivery_email)}</strong></div>` : ''}${copyDelivery?.checkedAt ? `<div class="data-point"><span>Stav doručení ověřen</span><strong>${esc(dateTimeLabel(copyDelivery.checkedAt))}</strong></div>` : ''}</div></article>` }).join('') || '<div class="empty-state">V kartě zatím není žádný dokument.</div>'
  document.querySelectorAll('[data-open-document]').forEach((b) => b.addEventListener('click', () => openDocument(b.dataset.openDocument)))
  document.querySelectorAll('[data-approve-contract-draft]').forEach((button) => {
    button.addEventListener('click', () => approveContractDraft(button.dataset.approveContractDraft, button))
  })
  document.querySelectorAll('[data-send-sign]').forEach((b) => b.addEventListener('click', () => sendForSignature(b.dataset.sendSign)))
  el.documentList.querySelectorAll('[data-verify-delivery]').forEach((button) => {
    button.addEventListener('click', () => verifyDocumentDelivery(button))
  })
  document.querySelectorAll('[data-retry-delivery]').forEach((b) => b.addEventListener('click', () => retryAutomaticDelivery(b.dataset.retryDelivery)))
  document.querySelectorAll('[data-record-delivery]').forEach((b) => b.addEventListener('click', () => recordManualDelivery(b.dataset.recordDelivery)))
}

async function verifyDocumentDelivery(button) {
  button.disabled = true
  setState('Ověřuji stav doručení u e-mailové služby…')
  try {
    const { error } = await supabase.functions.invoke('payroll-document-generator', {
      body: { action: 'verify_signed_delivery', request_id: button.dataset.verifyDelivery },
    })
    if (error) {
      const details = await error.context?.json?.().catch(() => null)
      throw new Error(details?.error || error.message)
    }
    await load()
    setState('Stav doručení byl aktualizován.', 'success')
  } catch (error) {
    setState(error.message, 'error')
  } finally {
    button.disabled = false
  }
}

async function retryAutomaticDelivery(requestId) {
  setState('Odesílám podepsané vyhotovení zaměstnanci…')
  const { error } = await supabase.functions.invoke('payroll-document-generator', { body: { action: 'retry_signed_delivery', request_id: requestId } })
  if (error) return setState(`Podepsané vyhotovení se nepodařilo odeslat: ${error.message}`, 'error')
  await load(); setState('Podepsané vyhotovení bylo odesláno na soukromý e-mail zaměstnance.', 'success')
}

async function recordManualDelivery(requestId) {
  if (!window.confirm('Potvrďte pouze tehdy, pokud jste podepsané PDF skutečně odeslali na uvedený soukromý e-mail zaměstnance.')) return
  const { error } = await supabase.functions.invoke('payroll-document-generator', { body: { action: 'record_manual_delivery', request_id: requestId } })
  if (error) return setState(`Doručení se nepodařilo zapsat: ${error.message}`, 'error')
  await load(); setState('Ruční odeslání podepsaného vyhotovení bylo evidováno.', 'success')
}

function openDocumentEditor(contractId = '') {
  el.documentForm.reset(); const contracts = contractsFor(state.activeEmployeeId)
  el.documentContractSelect.innerHTML = contracts.map((c) => `<option value="${c.id}">${esc(kindLabel[c.employment_kind])} · ${esc(c.job_title)} · od ${dateLabel(c.valid_from)}</option>`).join('')
  if (contractId) el.documentContractSelect.value = contractId
  const selected = contracts.find((c) => String(c.id) === String(el.documentContractSelect.value))
  if (selected) { el.documentForm.elements.document_type.value = selected.employment_kind === 'dpp' ? 'dpp' : selected.employment_kind === 'dpc' ? 'dpc' : 'employment_contract'; el.documentForm.elements.effective_from.value = selected.valid_from || ''; el.documentForm.elements.title.value = `${documentLabel[el.documentForm.elements.document_type.value]} - ${fullName(employeeFor(state.activeEmployeeId))}` }
  el.documentDialog.showModal()
}

async function generateEmploymentDocument() {
  const form = new FormData(el.documentForm); el.generateDocument.disabled = true; setState('Vytvářím personální dokument…')
  try {
    const { data, error } = await supabase.functions.invoke('payroll-document-generator', { body: { action: 'generate_employment_document', employee_id: state.activeEmployeeId, contract_id: form.get('contract_id'), document_type: form.get('document_type'), title: form.get('title'), effective_from: form.get('effective_from') } })
    if (error) throw error
    el.documentDialog.close(); await load(); setState(`Dokument ${data?.file_name || ''} byl vytvořen a čeká na kontrolu.`, 'success')
  } catch (error) { setState(`Vytvoření dokumentu selhalo: ${error.message}`, 'error') } finally { el.generateDocument.disabled = false }
}

async function openDocument(id) {
  const document = state.documents.find((d) => String(d.id) === String(id)); if (!document?.storage_path) return
  const { data, error } = await supabase.storage.from(document.storage_bucket).createSignedUrl(document.storage_path, 120)
  if (error) return setState(`Dokument nelze otevřít: ${error.message}`, 'error')
  window.open(data.signedUrl, '_blank', 'noopener')
}

const roleSigningDialog = $('roleSigningDialog')
const roleSigningForm = $('roleSigningForm')
const roleSigningStatus = $('roleSigningStatus')
const roleSigningSubmit = roleSigningForm.querySelector('button[type="submit"]')
const roleSigningDirector = roleSigningForm.elements.director_id
const roleSigningReference = roleSigningForm.elements.approval_reference
const roleSigningConfirmed = roleSigningForm.elements.approval_confirmed

async function signingServiceError(error) {
  const details = await error.context?.json?.().catch(() => null)
  return details?.error || error.message
}

async function openRoleSigningDialog(document) {
  roleSigningForm.reset()
  roleSigningForm.dataset.documentId = document.id
  $('roleSigningDocument').textContent = document.title
  $('roleSigningEmployee').textContent = fullName(employeeFor(document.employee_id))
  $('roleSigningChair').textContent = '—'
  $('roleSigningApproval').hidden = true
  roleSigningDirector.replaceChildren()
  roleSigningReference.replaceChildren()
  roleSigningReference.required = false
  roleSigningConfirmed.required = false
  roleSigningSubmit.disabled = true
  roleSigningStatus.textContent = 'Načítám podpisující a schvalovací podklady…'
  roleSigningDialog.showModal()
  try {
    const { data, error } = await supabase.functions.invoke('payroll-document-generator', {
      body: { action: 'role_signing_options', document_id: document.id },
    })
    if (!roleSigningDialog.open || roleSigningForm.dataset.documentId !== document.id) return
    if (error) throw new Error(await signingServiceError(error))
    $('roleSigningChair').textContent = data.chair
    roleSigningDirector.replaceChildren(...data.directors.map(person => new Option(person.name, person.id)))
    if (data.directors.length > 1) roleSigningDirector.prepend(new Option('Vyberte jednatele', '', true, true))
    $('roleSigningApproval').hidden = !data.requires_approval
    roleSigningReference.required = data.requires_approval
    roleSigningConfirmed.required = data.requires_approval
    if (data.requires_approval) {
      roleSigningReference.replaceChildren(new Option('Vyberte dokončený spis', '', true, true),
        ...data.approvals.map(item => new Option(`#${item.case_number} · ${item.title}`, item.id)))
      if (!data.approvals.length) {
        roleSigningStatus.textContent = 'K předání vyberte dokončený spis valné hromady s podepsaným zápisem. Zatím žádný takový spis není k dispozici.'
        return
      }
    }
    roleSigningStatus.textContent = ''
    roleSigningSubmit.disabled = false
  } catch (error) {
    roleSigningStatus.textContent = error.message
  }
}

$('closeRoleSigningBtn').addEventListener('click', () => roleSigningDialog.close())
$('cancelRoleSigningBtn').addEventListener('click', () => roleSigningDialog.close())
roleSigningForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (roleSigningSubmit.disabled) return
  const documentId = roleSigningForm.dataset.documentId
  roleSigningSubmit.disabled = true
  roleSigningStatus.textContent = 'Předávám dokument podpisujícím…'
  try {
    const { error } = await supabase.functions.invoke('payroll-document-generator', {
      body: {
        action: 'prepare_role_signing', document_id: documentId,
        director_id: roleSigningDirector.value, approval_reference: roleSigningReference.value,
        approval_confirmed: roleSigningConfirmed.checked,
      },
    })
    if (error) throw new Error(await signingServiceError(error))
    if (roleSigningForm.dataset.documentId === documentId) roleSigningDialog.close()
    await load()
    setState('Dokument byl předán do mobilní aplikace ke třem samostatným podpisům.', 'success')
  } catch (error) {
    if (roleSigningForm.dataset.documentId === documentId) roleSigningStatus.textContent = error.message
  } finally {
    if (roleSigningForm.dataset.documentId === documentId) roleSigningSubmit.disabled = false
  }
})

async function sendForSignature(documentId) {
  const document = state.documents.find((d) => String(d.id) === String(documentId)); if (!document) return
  if (['employment_contract', 'dpp'].includes(document.document_type)) return openRoleSigningDialog(document)
  const { data, error } = await supabase.functions.invoke('payroll-document-generator', { body: { action: 'prepare_signing_request', document_id: document.id } })
  if (error) return setState(`Žádost o podpis se nepodařilo připravit: ${error.message}`, 'error')
  await load(); setState(data?.delivery_email
    ? `Dokument čeká na podpis. Po podpisu OLVEND automaticky odešle vyhotovení na ${data.delivery_email}.`
    : 'Dokument čeká na podpis v mobilní aplikaci zaměstnance.', 'success')
}

async function uploadDocument(file) {
  if (!file || !state.activeEmployeeId) return
  const path = `${state.activeEmployeeId}/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`
  setState('Nahrávám personální dokument…')
  const { error: uploadError } = await supabase.storage.from('payroll-employee-documents').upload(path, file, { contentType: file.type, upsert: false })
  if (uploadError) return setState(`Nahrání selhalo: ${uploadError.message}`, 'error')
  const { error } = await supabase.from('payroll_employee_documents').insert({ employee_id: state.activeEmployeeId, document_type: 'other', title: file.name, lifecycle_state: 'prepared', storage_path: path, mime_type: file.type, file_name: file.name })
  if (error) return setState(`Evidence dokumentu selhala: ${error.message}`, 'error')
  await load(); setState('Dokument byl uložen do personálního spisu.', 'success')
}

function renderHistory() {
  const items = state.audits.filter((a) => String(a.employee_id) === String(state.activeEmployeeId))
  el.historyList.innerHTML = items.map((a) => `<article class="timeline-item"><time>${dateTimeLabel(a.changed_at)}</time><div><strong>${esc(a.entity_type)} · ${esc(a.action)}</strong><small>Změněná pole: ${esc((a.changed_fields || []).join(', ') || 'bez rozpisu')}</small></div></article>`).join('') || '<div class="empty-state">Zatím není zaznamenána žádná změna.</div>'
}

function renderCompliance() {
  el.issueList.innerHTML = state.issues.map((issue) => `<article class="issue ${esc(issue.severity)}"><span class="status-dot ${issue.severity === 'error' ? 'error' : 'warning'}">${issue.severity === 'error' ? '×' : '!'}</span><div><strong>${esc(fullName(employeeFor(issue.employee_id)) || 'Neznámý zaměstnanec')}</strong><small>${esc(issue.message)}</small></div><span class="issue-badge">${esc(issue.rule_code)}</span></article>`).join('') || '<div class="empty">Kontrola nenašla žádné blokující chyby.</div>'
  el.ruleList.innerHTML = state.rules.map((rule) => `<article class="rule"><strong>${esc(rule.title)}</strong><a href="${esc(rule.authority_url)}" target="_blank" rel="noopener">${esc(rule.authority_name)}</a><p>${esc(rule.description)} · účinnost od ${dateLabel(rule.valid_from)}</p></article>`).join('') || '<div class="empty">Pro zvolený rok nejsou načtena pravidla.</div>'
  const reviewed = state.rules.map((r) => r.reviewed_at).filter(Boolean).sort().at(-1); el.rulesReviewed.textContent = reviewed ? `Ověřeno ${new Date(reviewed).toLocaleDateString('cs-CZ')}` : ''
}

el.year.value = String(new Date().getFullYear() + (new Date().getMonth() === 11 ? 1 : 0))
el.refresh.addEventListener('click', load); el.search.addEventListener('input', renderOverview); el.activity.addEventListener('change', renderOverview); el.year.addEventListener('change', load)
const cardFilterButtons = document.querySelectorAll('[data-card-filter]')
for (const button of cardFilterButtons) {
  button.addEventListener('click', () => {
    cardFilter = button.dataset.cardFilter
    for (const filter of cardFilterButtons) filter.setAttribute('aria-pressed', String(filter === button))
    renderOverview()
  })
}
el.body.addEventListener('click', event => {
  const action = event.target.closest('[data-open-card]')
  if (action) openProfile(action.dataset.openCard, action.dataset.cardTab || 'person')
})
el.closeProfile.addEventListener('click', () => el.profileDialog.close()); el.saveProfile.addEventListener('click', saveProfileForm); document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => activateTab(b.dataset.tab)))
el.contractForm.elements.employment_kind.addEventListener('change', updateContractDraftFields)
el.contractForm.elements.signed_on.addEventListener('change', updateContractDraftFields)
el.contractForm.elements.work_pattern.addEventListener('change', updateContractDraftFields)
el.contractForm.elements.generate_contract_draft.addEventListener('change', updateContractDraftFields)
el.addContract.addEventListener('click', () => openContractEditor()); el.closeContract.addEventListener('click', () => el.contractDialog.close()); el.cancelContract.addEventListener('click', () => el.contractDialog.close()); el.saveContract.addEventListener('click', saveContractDraft)
el.prepareTax.addEventListener('click', () => openTaxEditor(taxFor(state.activeEmployeeId)?.status === 'draft' ? taxFor(state.activeEmployeeId) : null)); el.closeTax.addEventListener('click', () => el.taxDialog.close()); el.cancelTax.addEventListener('click', () => el.taxDialog.close()); el.saveTax.addEventListener('click', saveTaxAndGenerate); el.addChild.addEventListener('click', addChildInline)
el.createDocument.addEventListener('click', () => openDocumentEditor()); el.closeDocument.addEventListener('click', () => el.documentDialog.close()); el.cancelDocument.addEventListener('click', () => el.documentDialog.close()); el.generateDocument.addEventListener('click', generateEmploymentDocument); el.uploadDocument.addEventListener('click', () => el.uploadInput.click()); el.uploadInput.addEventListener('change', () => uploadDocument(el.uploadInput.files?.[0]))
el.complianceBtn.addEventListener('click', () => el.complianceDialog.showModal()); el.closeCompliance.addEventListener('click', () => el.complianceDialog.close())

load()
