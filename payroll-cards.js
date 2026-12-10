import { supabase } from './supabase.js'

const el = {
  body: document.getElementById('cardsBody'),
  search: document.getElementById('searchInput'),
  filter: document.getElementById('statusFilter'),
  year: document.getElementById('yearInput'),
  refresh: document.getElementById('refreshBtn'),
  saveState: document.getElementById('saveState'),
  personCount: document.getElementById('personCount'),
  contractCount: document.getElementById('contractCount'),
  readyCount: document.getElementById('readyCount'),
  incompleteCount: document.getElementById('incompleteCount'),
  ruleCount: document.getElementById('ruleCount'),
  issueCount: document.getElementById('issueCount'),
  rowSummary: document.getElementById('rowSummary'),
  filterSummary: document.getElementById('filterSummary'),
  addContract: document.getElementById('addContractBtn'),
  contractDialog: document.getElementById('contractDialog'),
  contractForm: document.getElementById('contractForm'),
  contractEmployee: document.getElementById('contractEmployee'),
  saveContract: document.getElementById('saveContractBtn'),
  profileDialog: document.getElementById('profileDialog'),
  profileForm: document.getElementById('profileForm'),
  profileEmployeeId: document.getElementById('profileEmployeeId'),
  profileTitle: document.getElementById('profileTitle'),
  saveProfile: document.getElementById('saveProfileBtn'),
  complianceBtn: document.getElementById('complianceBtn'),
  complianceDialog: document.getElementById('complianceDialog'),
  closeCompliance: document.getElementById('closeComplianceBtn'),
  issueList: document.getElementById('issueList'),
  ruleList: document.getElementById('ruleList'),
  rulesReviewed: document.getElementById('rulesReviewed')
}

const state = { employees: [], profiles: [], contracts: [], taxes: [], issues: [], rules: [], rows: [] }
const esc = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const emptyToNull = (value) => String(value ?? '').trim() || null
const numberOrNull = (value) => value === '' || value == null ? null : Number(value)
const fullName = (employee) => [employee?.name, employee?.surname].filter(Boolean).join(' ')
const kindLabel = { hpp: 'HPP', dpp: 'DPP', dpc: 'DPČ', executive: 'Výkon funkce', other: 'Jiný' }
const payLabel = { monthly: 'Měsíční', hourly: 'Hodinová', task: 'Úkolová' }

function setState(message, type = '') {
  el.saveState.textContent = message
  el.saveState.className = `save-state ${type}`.trim()
}

function profileFor(employeeId) { return state.profiles.find((row) => String(row.employee_id) === String(employeeId)) || {} }
function taxFor(employeeId) { return state.taxes.find((row) => String(row.employee_id) === String(employeeId)) || null }
function employeeFor(employeeId) { return state.employees.find((row) => String(row.id) === String(employeeId)) }
function issuesFor(employeeId, contractId = null) {
  return state.issues.filter((issue) => String(issue.employee_id) === String(employeeId) && (!issue.contract_id || !contractId || String(issue.contract_id) === String(contractId)))
}

function cardStatus(employeeId) {
  const contracts = state.contracts.filter((row) => String(row.employee_id) === String(employeeId))
  const issues = issuesFor(employeeId)
  if (!contracts.length || issues.some((item) => item.severity === 'error')) return 'error'
  if (issues.length || contracts.some((item) => item.status === 'draft')) return 'warning'
  return 'ready'
}

async function load() {
  setState('Načítám mzdové karty…')
  el.refresh.disabled = true
  try {
    const year = Number(el.year.value)
    const [employees, profiles, contracts, taxes, issues, rules] = await Promise.all([
      supabase.from('employees').select('id,name,surname,email,phone,active').eq('active', true).order('surname').order('name'),
      supabase.from('payroll_employee_profiles').select('*'),
      supabase.from('payroll_employment_contracts').select('*').order('primary_contract', { ascending: false }).order('valid_from', { ascending: false, nullsFirst: false }),
      supabase.from('payroll_tax_declarations').select('*').eq('tax_year', year),
      supabase.rpc('payroll_card_compliance_issues', { p_year: year }),
      supabase.from('payroll_legislation_rules').select('*').eq('active', true).lte('valid_from', `${year}-12-31`).or(`valid_to.is.null,valid_to.gte.${year}-01-01`).order('valid_from', { ascending: false })
    ])
    for (const result of [employees, profiles, contracts, taxes, issues, rules]) if (result.error) throw result.error
    state.employees = employees.data || []
    state.profiles = profiles.data || []
    state.contracts = contracts.data || []
    state.taxes = taxes.data || []
    state.issues = issues.data || []
    state.rules = rules.data || []
    buildRows()
    render()
    setState(`Načteno pro rok ${year}.`, 'success')
  } catch (error) {
    console.error(error)
    const missing = error?.code === 'PGRST205' || String(error?.message || '').includes('payroll_employee_profiles')
    setState(missing ? 'Databázová část mzdových karet ještě není nasazená.' : `Načtení selhalo: ${error.message}`, 'error')
    el.body.innerHTML = `<tr><td class="cell" colspan="14">${esc(missing ? 'Po nasazení databázové migrace se zde zobrazí mzdové karty.' : error.message)}</td></tr>`
  } finally {
    el.refresh.disabled = false
  }
}

function buildRows() {
  state.rows = []
  state.employees.forEach((employee) => {
    const contracts = state.contracts.filter((row) => String(row.employee_id) === String(employee.id))
    if (!contracts.length) state.rows.push({ employee, contract: null, first: true })
    else contracts.forEach((contract, index) => state.rows.push({ employee, contract, first: index === 0 }))
  })
  el.contractEmployee.innerHTML = state.employees.map((employee) => `<option value="${esc(employee.id)}">${esc(fullName(employee))}</option>`).join('')
}

function rowMatches(row) {
  const query = el.search.value.trim().toLocaleLowerCase('cs-CZ')
  const status = cardStatus(row.employee.id)
  if (el.filter.value === 'ready' && status !== 'ready') return false
  if (el.filter.value === 'incomplete' && status === 'ready') return false
  if (!query) return true
  const profile = profileFor(row.employee.id)
  return [fullName(row.employee), profile.personal_number, row.contract?.job_title, row.contract?.contract_code, row.contract?.employment_kind]
    .filter(Boolean).join(' ').toLocaleLowerCase('cs-CZ').includes(query)
}

function render() {
  const visible = state.rows.filter(rowMatches)
  const readyEmployees = state.employees.filter((employee) => cardStatus(employee.id) === 'ready').length
  el.personCount.textContent = state.employees.length
  el.contractCount.textContent = state.contracts.length
  el.readyCount.textContent = readyEmployees
  el.incompleteCount.textContent = state.employees.length - readyEmployees
  el.ruleCount.textContent = state.rules.length
  el.issueCount.textContent = state.issues.length
  el.rowSummary.textContent = `${visible.length} z ${state.rows.length} řádků`
  el.filterSummary.textContent = el.filter.value === 'all' ? '' : el.filter.options[el.filter.selectedIndex].textContent
  el.body.innerHTML = visible.map((row, index) => renderRow(row, index)).join('') || '<tr><td class="cell" colspan="14">Filtru neodpovídá žádná karta.</td></tr>'
  bindRows()
  renderCompliance()
}

function renderRow({ employee, contract, first }, index) {
  const profile = profileFor(employee.id)
  const tax = taxFor(employee.id)
  const status = cardStatus(employee.id)
  const rowClass = `${first ? 'group-start ' : ''}${status === 'error' ? 'row-error' : status === 'warning' ? 'row-warning' : ''}`.trim()
  const statusSymbol = status === 'ready' ? '✓' : status === 'warning' ? '!' : '×'
  const employeeCell = first
    ? `<button type="button" data-profile="${employee.id}">${esc(fullName(employee))}<small>${state.contracts.filter((item) => String(item.employee_id) === String(employee.id)).length} pracovních vztahů · otevřít osobní údaje</small></button>`
    : `<span class="same-person">↳ další vztah stejné osoby</span>`
  if (!contract) return `<tr class="${rowClass}"><td class="cell"><span class="row-number">${index + 1}</span></td><td class="cell"><span class="status-dot error">${statusSymbol}</span></td><td class="employee-cell">${employeeCell}</td><td class="cell">${esc(profile.personal_number || 'Chybí')}</td><td class="cell"><button class="cell-button primary-link" data-add-for="${employee.id}" type="button">+ Založit</button></td><td class="cell" colspan="8">Bez pracovního vztahu</td><td class="cell"><button class="cell-button" data-profile="${employee.id}" type="button">Karta</button></td></tr>`

  const issueFields = issuesFor(employee.id, contract.id).map((item) => item.rule_code)
  const missingContract = issueFields.includes('CONTRACT_REQUIRED')
  return `<tr class="${rowClass}">
    <td class="cell"><span class="row-number">${index + 1}</span></td>
    <td class="cell"><span class="status-dot ${status}" title="${esc(issuesFor(employee.id, contract.id).map((item) => item.message).join(' '))}">${statusSymbol}</span></td>
    <td class="employee-cell">${employeeCell}</td>
    <td class="cell">${esc(profile.personal_number || 'Chybí')}</td>
    <td class="cell"><span class="kind ${esc(contract.employment_kind)}">${esc(kindLabel[contract.employment_kind] || contract.employment_kind)}</span></td>
    <td><input class="cell-input ${missingContract && !contract.job_title ? 'missing' : ''}" data-contract="${contract.id}" data-field="job_title" value="${esc(contract.job_title || '')}" placeholder="Doplnit pozici" /></td>
    <td><input class="cell-input ${missingContract && !contract.valid_from ? 'missing' : ''}" data-contract="${contract.id}" data-field="valid_from" type="date" value="${esc(contract.valid_from || '')}" /></td>
    <td><input class="cell-input" data-contract="${contract.id}" data-field="valid_to" type="date" value="${esc(contract.valid_to || '')}" /></td>
    <td><input class="cell-input" data-contract="${contract.id}" data-field="weekly_hours" type="number" min="0" max="40" step="0.25" value="${esc(contract.weekly_hours ?? '')}" placeholder="h/týden" /></td>
    <td><select class="cell-select" data-contract="${contract.id}" data-field="pay_type">${Object.entries(payLabel).map(([value, label]) => `<option value="${value}" ${contract.pay_type === value ? 'selected' : ''}>${label}</option>`).join('')}</select></td>
    <td><input class="cell-input money ${missingContract && contract.base_amount == null ? 'missing' : ''}" data-contract="${contract.id}" data-field="base_amount" type="number" min="0" step="0.01" value="${esc(contract.base_amount ?? '')}" placeholder="Doplnit Kč" /></td>
    <td><select class="cell-select" data-profile-field="health_insurer_code" data-employee="${employee.id}">${['','111','201','205','207','209','211','213'].map((value) => `<option value="${value}" ${String(profile.health_insurer_code || '') === value ? 'selected' : ''}>${value || 'Vybrat'}</option>`).join('')}</select></td>
    <td><select class="cell-select" data-tax="${employee.id}"><option value="false" ${!tax?.signed ? 'selected' : ''}>Nepodepsáno</option><option value="true" ${tax?.signed ? 'selected' : ''}>Podepsáno</option></select></td>
    <td class="cell"><button class="cell-button" data-profile="${employee.id}" type="button">Karta</button></td>
  </tr>`
}

function bindRows() {
  document.querySelectorAll('[data-contract]').forEach((input) => input.addEventListener('change', () => saveContractField(input)))
  document.querySelectorAll('[data-profile-field]').forEach((input) => input.addEventListener('change', () => saveProfilePatch(input.dataset.employee, { [input.dataset.profileField]: emptyToNull(input.value) })))
  document.querySelectorAll('[data-tax]').forEach((input) => input.addEventListener('change', () => saveTaxDeclaration(input.dataset.tax, input.value === 'true')))
  document.querySelectorAll('[data-profile]').forEach((button) => button.addEventListener('click', () => openProfile(button.dataset.profile)))
  document.querySelectorAll('[data-add-for]').forEach((button) => button.addEventListener('click', () => openContract(button.dataset.addFor)))
}

async function saveContractField(input) {
  const field = input.dataset.field
  const numeric = new Set(['weekly_hours', 'base_amount'])
  const value = numeric.has(field) ? numberOrNull(input.value) : emptyToNull(input.value)
  input.disabled = true
  setState('Ukládám změnu…')
  try {
    const { error } = await supabase.from('payroll_employment_contracts').update({ [field]: value }).eq('id', input.dataset.contract)
    if (error) throw error
    setState('Změna byla uložena.', 'success')
    await load()
  } catch (error) {
    setState(`Uložení selhalo: ${error.message}`, 'error')
  } finally { input.disabled = false }
}

async function saveProfilePatch(employeeId, patch, reload = true) {
  setState('Ukládám osobní údaje…')
  const { error } = await supabase.from('payroll_employee_profiles').upsert({ employee_id: employeeId, ...patch }, { onConflict: 'employee_id' })
  if (error) { setState(`Uložení selhalo: ${error.message}`, 'error'); throw error }
  setState('Osobní údaje byly uloženy.', 'success')
  if (reload) await load()
}

async function saveTaxDeclaration(employeeId, signed) {
  setState('Ukládám daňové prohlášení…')
  const payload = { employee_id: employeeId, tax_year: Number(el.year.value), signed, signed_on: signed ? new Date().toISOString().slice(0, 10) : null }
  const { error } = await supabase.from('payroll_tax_declarations').upsert(payload, { onConflict: 'employee_id,tax_year' })
  if (error) return setState(`Uložení selhalo: ${error.message}`, 'error')
  await load()
}

function openProfile(employeeId) {
  const employee = employeeFor(employeeId)
  const profile = profileFor(employeeId)
  el.profileEmployeeId.value = employeeId
  el.profileTitle.textContent = fullName(employee)
  for (const field of el.profileForm.elements) {
    if (!field.name) continue
    const taxField = field.name.startsWith('tax_')
    const source = taxField ? (taxFor(employeeId) || {}) : profile
    const key = taxField ? field.name.slice(4) : field.name
    if (field.type === 'checkbox') field.checked = Boolean(source[key])
    else field.value = source[key] ?? (['citizenship_code', 'tax_residency_code'].includes(field.name) ? 'CZ' : '')
  }
  el.profileDialog.showModal()
}

async function saveProfileForm() {
  const employeeId = el.profileEmployeeId.value
  const form = new FormData(el.profileForm)
  const payload = Object.fromEntries([...form.entries()].filter(([key]) => !key.startsWith('tax_')).map(([key, value]) => [key, emptyToNull(value)]))
  payload.health_insurance_minimum_exemption = el.profileForm.elements.health_insurance_minimum_exemption.checked
  const taxPayload = {
    employee_id: employeeId,
    tax_year: Number(el.year.value),
    signed: el.profileForm.elements.tax_signed.checked,
    signed_on: emptyToNull(el.profileForm.elements.tax_signed_on.value),
    basic_taxpayer_credit: el.profileForm.elements.tax_basic_taxpayer_credit.checked,
    student_credit: el.profileForm.elements.tax_student_credit.checked,
    disability_credit_level: Number(el.profileForm.elements.tax_disability_credit_level.value || 0),
    annual_settlement_requested: el.profileForm.elements.tax_annual_settlement_requested.checked,
    annual_settlement_requested_on: emptyToNull(el.profileForm.elements.tax_annual_settlement_requested_on.value),
    note: emptyToNull(el.profileForm.elements.tax_note.value)
  }
  el.saveProfile.disabled = true
  try {
    await saveProfilePatch(employeeId, payload, false)
    const { error: taxError } = await supabase.from('payroll_tax_declarations').upsert(taxPayload, { onConflict: 'employee_id,tax_year' })
    if (taxError) throw taxError
    el.profileDialog.close()
    await load()
  } finally { el.saveProfile.disabled = false }
}

function openContract(employeeId = '') {
  el.contractForm.reset()
  el.contractEmployee.value = employeeId || state.employees[0]?.id || ''
  el.contractDialog.showModal()
}

async function createContract() {
  const form = new FormData(el.contractForm)
  const payload = Object.fromEntries(form.entries())
  payload.valid_from = emptyToNull(payload.valid_from)
  payload.valid_to = emptyToNull(payload.valid_to)
  payload.weekly_hours = numberOrNull(payload.weekly_hours)
  payload.base_amount = numberOrNull(payload.base_amount)
  payload.primary_contract = el.contractForm.elements.primary_contract.checked
  payload.route_bonus_eligible = el.contractForm.elements.route_bonus_eligible.checked
  el.saveContract.disabled = true
  setState('Zakládám pracovní vztah…')
  try {
    const { error } = await supabase.from('payroll_employment_contracts').insert(payload)
    if (error) throw error
    el.contractDialog.close()
    await load()
    setState('Pracovní vztah byl založen.', 'success')
  } catch (error) { setState(`Založení selhalo: ${error.message}`, 'error') }
  finally { el.saveContract.disabled = false }
}

function renderCompliance() {
  const employeeName = (id) => fullName(employeeFor(id)) || 'Neznámý zaměstnanec'
  el.issueList.innerHTML = state.issues.map((issue) => `<article class="issue ${esc(issue.severity)}"><span class="status-dot ${issue.severity === 'error' ? 'error' : 'warning'}">${issue.severity === 'error' ? '×' : '!'}</span><div><strong>${esc(employeeName(issue.employee_id))}</strong><small>${esc(issue.message)}</small></div><span class="issue-badge">${esc(issue.rule_code)}</span></article>`).join('') || '<div class="empty">Kontrola nenašla žádné blokující chyby.</div>'
  el.ruleList.innerHTML = state.rules.map((rule) => `<article class="rule"><strong>${esc(rule.title)}</strong><a href="${esc(rule.authority_url)}" target="_blank" rel="noopener">${esc(rule.authority_name)}</a><p>${esc(rule.description)} · účinnost od ${new Date(`${rule.valid_from}T00:00:00`).toLocaleDateString('cs-CZ')}</p></article>`).join('') || '<div class="empty">Pro zvolený rok nejsou načtena pravidla.</div>'
  const reviewed = state.rules.map((rule) => rule.reviewed_at).filter(Boolean).sort().at(-1)
  el.rulesReviewed.textContent = reviewed ? `Ověřeno ${new Date(reviewed).toLocaleDateString('cs-CZ')}` : ''
}

el.year.value = String(new Date().getFullYear() + (new Date().getMonth() === 11 ? 1 : 0))
el.refresh.addEventListener('click', load)
el.search.addEventListener('input', render)
el.filter.addEventListener('change', render)
el.year.addEventListener('change', load)
el.addContract.addEventListener('click', () => openContract())
el.saveContract.addEventListener('click', createContract)
el.saveProfile.addEventListener('click', saveProfileForm)
el.complianceBtn.addEventListener('click', () => el.complianceDialog.showModal())
el.closeCompliance.addEventListener('click', () => el.complianceDialog.close())

load()
