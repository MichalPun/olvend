import { contractsForPayrollMonth } from './payroll-2027.mjs'
import { januaryDryRun } from './payroll-dry-run-2027.mjs'
import { renderPayrollWorkbench, renderFilingPilot, renderCompanyFilings } from './payroll-workbench-2027.mjs'

const byId = (id) => document.getElementById(id)
const period = byId('period')
const detail = byId('detail')
const people = byId('people')
const sample = new URLSearchParams(location.search).get('ukazka') === '1'
const money = new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: 2 })
const kindNames = { hpp: 'HPP', dpp: 'DPP', dpc: 'DPČ', executive: 'Výkon funkce', other: 'Jiný vztah' }
const date = new Intl.DateTimeFormat('cs-CZ', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

const sampleResults = sample ? januaryDryRun() : []

let client
let staff = []
let allContracts = []
let declarations = []
let legacyDeclarations = []
let declarationsWithChildren = new Set()
let selectedId
let loadSequence = 0

function rangeEnd(month) {
  const [year, value] = month.split('-').map(Number)
  return `${month}-${new Date(Date.UTC(year, value, 0)).getUTCDate()}`
}

async function pages(makeQuery) {
  const result = []
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await makeQuery().range(offset, offset + 499)
    if (error) throw error
    result.push(...data)
    if (data.length < 500) return result
  }
}

async function loadPeriod() {
  const sequence = ++loadSequence
  if (!/^2027-(0[1-9]|1[0-2])$/.test(period.value)) {
    byId('status').textContent = 'Zvolte měsíc roku 2027.'
    byId('workspace').hidden = true
    return
  }
  const monthEnd = rangeEnd(period.value)
  const year = Number(period.value.slice(0, 4))
  byId('status').textContent = 'Načítám mzdové karty pro vybrané období.'
  byId('workspace').hidden = true
  const [employees, contracts, statements, legacy, profiles, children] = await Promise.all([
    pages(() => client.from('employees').select('id,name,surname,active,employment_start_date,employment_end_date').order('id')),
    pages(() => client.from('payroll_employment_contracts')
      .select('id,employee_id,version_group_id,version_no,valid_from,valid_to,employment_kind,job_title,pay_type,base_amount,weekly_hours,small_scale_employment,record_state,signed_on,jmhz_employment_id')
      .or(`valid_from.is.null,valid_from.lte.${monthEnd}`).order('id')),
    pages(() => client.from('payroll_tax_declaration_versions')
      .select('id,employee_id,version_no,status,signed_at,valid_from_month,valid_to_month,taxpayer_credit,disability_credit_level,ztp_p_credit,student_credit,other_employer_declaration')
      .eq('tax_year', year).order('id')),
    pages(() => client.from('payroll_tax_declarations')
      .select('id,employee_id,signed').eq('tax_year', year).order('id')),
    pages(() => client.from('payroll_employee_profiles').select('employee_id,tax_residency_code,data_verified_at,health_insurer_code').order('employee_id')),
    pages(() => client.from('payroll_tax_declaration_children').select('declaration_version_id').eq('claimed', true).order('id')),
  ]).catch((error) => {
    if (sequence === loadSequence) showLoadError(error)
    return []
  })
  if (sequence !== loadSequence || !employees) return

  const from = `${period.value}-01`
  const activeContracts = contractsForPayrollMonth(contracts, period.value)
  const staffWithContracts = new Set(activeContracts.map(({ employee_id }) => employee_id))
  const profileByEmployee = new Map(profiles.map((profile) => [profile.employee_id, profile]))
  staff = employees.filter((employee) => staffWithContracts.has(employee.id) || (
    (employee.active || (employee.employment_end_date && employee.employment_end_date >= from)) &&
    (!employee.employment_start_date || employee.employment_start_date <= monthEnd) &&
    (!employee.employment_end_date || employee.employment_end_date >= from)
  )).map((employee) => ({
    ...employee,
    taxResidency: profileByEmployee.get(employee.id)?.tax_residency_code,
    insurerCode: profileByEmployee.get(employee.id)?.health_insurer_code?.trim(),
    verified: Boolean(profileByEmployee.get(employee.id)?.data_verified_at),
  })).sort((a, b) => `${a.surname} ${a.name}`.localeCompare(`${b.surname} ${b.name}`, 'cs'))
  allContracts = activeContracts
  declarations = statements
  legacyDeclarations = legacy
  declarationsWithChildren = new Set(children.map((child) => child.declaration_version_id))
  if (!staff.some(({ id }) => id === selectedId)) selectedId = staff[0]?.id
  byId('status').textContent = ''
  renderWorkspace()
}

function taxDeclarationFor(employeeId) {
  const month = Number(period.value.slice(5, 7))
  const covering = declarations.filter((record) => record.employee_id === employeeId &&
    (record.valid_from_month ?? 1) <= month && (record.valid_to_month ?? 12) >= month)
  const signed = covering.filter((record) => record.status === 'signed' && record.signed_at)
    .sort((a, b) => b.version_no - a.version_no)
  if (signed.length > 1 || signed[0]?.other_employer_declaration) return { label: 'Prohlášení vyžaduje kontrolu', blocked: true }
  if (signed.length === 1) return {
    label: 'Podepsáno',
    signed: true,
    taxpayerCredit: signed[0].taxpayer_credit,
    additionalCredits: signed[0].disability_credit_level > 0 || signed[0].ztp_p_credit ||
      signed[0].student_credit || declarationsWithChildren.has(signed[0].id),
  }
  const legacy = legacyDeclarations.find((record) => record.employee_id === employeeId)
  if (legacy?.signed) return { label: 'Podepsaný záznam ve starší evidenci vyžaduje ověření', blocked: true }
  return { label: covering.length || legacy ? 'Rozpracováno' : 'Chybí', signed: false, taxpayerCredit: false }
}

function renderWorkspace() {
  byId('workspace').hidden = false
  people.innerHTML = staff.map((employee) =>
    `<button class="people-list" data-employee="${esc(employee.id)}" aria-pressed="${employee.id === selectedId}">${esc(employee.name)} ${esc(employee.surname)}</button>`
  ).join('')
  const employee = staff.find(({ id }) => id === selectedId)
  if (!sample) {
    const button = document.createElement('button')
    button.className = 'people-list'
    button.type = 'button'
    button.textContent = 'Podání za měsíc'
    button.setAttribute('aria-pressed', String(selectedId === 'filings'))
    button.dataset.employee = 'filings'
    people.append(button)
  }
  if (selectedId === 'filings') {
    detail.innerHTML = '<div data-filings><p class="empty">Načítám uzavřené výplaty.</p></div>'
    const host = detail.querySelector('[data-filings]')
    renderCompanyFilings(host, { client, staff, contracts: allContracts, month: period.value }).catch((error) => {
      if (host.isConnected) host.textContent = 'Podání se nepodařilo načíst. ' + error.message
    })
    return
  }
  if (employee) renderEmployee(employee)
  else detail.innerHTML = '<p class="empty">Pro toto období nebyli nalezeni žádní zaměstnanci.</p>'
}

function renderEmployee(employee) {
  const contracts = allContracts.filter(({ employee_id: employeeId }) => employeeId === employee.id)
  const statement = sample ? null : taxDeclarationFor(employee.id)
  const month = date.format(new Date(period.value + '-01T12:00:00Z'))
  detail.innerHTML = `
    <header class="person-heading">
      <div><h2>${esc(employee.name)} ${esc(employee.surname)}</h2><p>${esc(month)} · OLMIKA s.r.o.</p></div>
      <span class="tag">${sample ? 'Lednová zkouška' : 'Prohlášení k dani · ' + esc(statement.label)}</span>
    </header>
    <div data-employee-workspace></div>`
  const host = detail.querySelector('[data-employee-workspace]')
  if (sample) {
    renderSample(host, sampleResults.find((entry) => entry.employeeId === employee.id))
    return
  }
  if (!contracts.length) {
    host.innerHTML = '<p class="empty">Pro tento měsíc chybí pracovní vztahy na mzdové kartě.</p>'
    return
  }
  renderPayrollWorkbench(host, { client, employee, month: period.value, contracts, statement }).catch((error) => {
    if (!host.isConnected) return
    host.textContent = 'Mzdové podklady se nepodařilo načíst. ' + error.message
  })
}

function renderSample(host, entry) {
  const result = entry.settlement
  const fmt = (minutes) => (minutes / 60).toLocaleString('cs-CZ', { maximumFractionDigits: 2 }) + ' h'
  host.innerHTML = `
    <section class="worksheet-section">
      <h3>Složky hrubé mzdy</h3>
      <div class="table-wrap">
      <table><thead><tr><th>Vztah</th><th>Pozice</th><th>Započtená práce</th><th class="amount">Hrubá částka</th></tr></thead>
      <tbody>${result.details.map((row) => `<tr>
        <td>${esc(kindNames[row.kind])}</td><td>${esc(row.title)}</td>
        <td>${row.kind === 'executive' ? '—' : fmt(row.paidWorkMinutes)}${row.source === 'route' ? ' · plán trasy' : ''}</td>
        <td class="amount">${money.format(row.grossCents / 100)}</td></tr>`).join('')}</tbody></table>
      </div>
    </section>
    <div class="preview-grid">
      <section class="worksheet-section">
        <h3>Daň a pojistné zaměstnance</h3>
        <dl class="breakdown">
          <dt>Hrubá mzda celkem</dt><dd>${money.format(result.grossCents / 100)}</dd>
          <dt>Záloha na daň</dt><dd>${money.format(result.tax.totalAdvanceCzk)}</dd>
          <dt>Sociální pojištění</dt><dd>${money.format(result.socialEmployeeCzk)}</dd>
          <dt>Zdravotní pojištění</dt><dd>${money.format(result.healthEmployeeCzk)}</dd>
        </dl>
      </section>
      <section class="worksheet-section">
        <h3>Dovolená po vztazích</h3>
        <dl class="breakdown">${result.details.filter((row) => row.vacation).map((row) => `
          <dt>${esc(kindNames[row.kind])} · ${esc(row.title)}</dt><dd>${fmt(row.vacation.balanceMinutes)} zbývá</dd>
          <dt>Náhrada za čerpání</dt><dd>${money.format(row.vacationPayCents / 100)}</dd>`).join('')}</dl>
      </section>
    </div>
    <div class="summary"><span>Čistá výplata</span><strong id="net-value">${money.format(result.netCents / 100)}</strong></div>
    <div data-sample-filings></div>`
  renderFilingPilot(host.querySelector('[data-sample-filings]'), sampleResults)
}

function showLoadError(error) {
  console.error(error)
  byId('workspace').hidden = true
  byId('status').textContent = 'Mzdové údaje se nepodařilo načíst. Obnovte stránku a zkuste to znovu.'
}

people.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-employee]')
  if (!button) return
  selectedId = button.dataset.employee
  renderWorkspace()
  people.querySelector('[aria-pressed="true"]')?.focus()
})

async function init() {
  if (sample) {
    document.body.classList.add('sample')
    staff = sampleResults.map((item) => ({
      id: item.employeeId, name: item.employeeName, surname: '',
    }))
    selectedId = staff[0].id
    period.disabled = true
    byId('mode-link').textContent = 'Tvorba výplaty'
    byId('mode-link').href = './payroll-run.html'
    byId('status').textContent = 'Lednová zkušební uzávěrka · fiktivní údaje pro tři osoby'
    renderWorkspace()
    return
  }
  const { supabase } = await import('./supabase.js')
  client = supabase
  const { data: hasAccess, error } = await client.rpc('has_payroll_card_access')
  if (error || !hasAccess) {
    byId('status').textContent = 'K otevření skutečných mzdových údajů potřebujete přístup k mzdovým kartám.'
    return
  }
  const sidebar = document.createElement('script')
  sidebar.src = './sidebar.js'
  document.body.append(sidebar)
  period.addEventListener('change', () => loadPeriod().catch(showLoadError))
  await loadPeriod()
}

init().catch(showLoadError)
