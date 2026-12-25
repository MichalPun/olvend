import { contractsForPayrollMonth, employeesForPayrollMonth } from './payroll-2027.mjs?v=20261222-payroll-roster'
import { januaryDryRun } from './payroll-dry-run-2027.mjs'
import { renderPayrollWorkbench, renderFilingPilot, renderCompanyFilings } from './payroll-workbench-2027.mjs?v=payroll-obligations'
import { csszTasksForMonth } from './payroll-registration-queue.mjs?v=cssz-inactive-drafts'

const byId = (id) => document.getElementById(id)
const period = byId('period')
const detail = byId('detail')
const people = byId('people')
const processButton = byId('process-month')
const toolbar = byId('month-toolbar')
const sample = new URLSearchParams(location.search).get('ukazka') === '1'
const money = new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK', maximumFractionDigits: 2 })
const kindNames = { hpp: 'HPP', dpp: 'DPP', dpc: 'DPČ', executive: 'Výkon funkce', other: 'Jiný vztah' }
const date = new Intl.DateTimeFormat('cs-CZ', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])

const sampleResults = sample ? januaryDryRun({withAllowances:true}) : []

let client
let staff = []
let allContracts = []
let registration = null
let declarations = []
let legacyDeclarations = []
let declarationsWithChildren = new Set()
let selectedId = 'overview'
let drafts = new Map()
let issued = new Map()
const reviewed = new Set()
let batchSaving = false
let batchId = 0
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
  batchId++
  drafts = new Map()
  issued = new Map()
  reviewed.clear()
  processButton.disabled = true
  byId('month-views').hidden = true
  if (!/^2027-(0[1-9]|1[0-2])$/.test(period.value)) {
    byId('status').textContent = 'Zvolte měsíc roku 2027.'
    byId('workspace').hidden = true
    return
  }
  const monthEnd = rangeEnd(period.value)
  const year = Number(period.value.slice(0, 4))
  byId('status').textContent = 'Načítám mzdové karty pro vybrané období.'
  byId('workspace').hidden = true
  const [employees, contracts, statements, legacy, profiles, children, published, registrationDrafts] = await Promise.all([
    pages(() => client.from('employees').select('id,name,surname,active,employment_start_date,employment_end_date').order('id')),
    pages(() => client.from('payroll_employment_contracts')
      .select('id,employee_id,version_group_id,version_no,current_version,status,valid_from,valid_to,employment_kind,job_title,pay_type,base_amount,weekly_hours,work_pattern,schedule_days_per_week,schedule_hours_per_week,health_insurance_participation,small_scale_employment,record_state,signed_on,jmhz_employment_id')
      .order('id')),
    pages(() => client.from('payroll_tax_declaration_versions')
      .select('id,employee_id,version_no,status,signed_at,valid_from_month,valid_to_month,taxpayer_credit,disability_credit_level,ztp_p_credit,student_credit,other_employer_declaration')
      .eq('tax_year', year).order('id')),
    pages(() => client.from('payroll_tax_declarations')
      .select('id,employee_id,signed').eq('tax_year', year).order('id')),
    pages(() => client.from('payroll_employee_profiles').select('employee_id,tax_residency_code,data_verified_at,health_insurer_code').order('employee_id')),
    pages(() => client.from('payroll_tax_declaration_children').select('declaration_version_id').eq('claimed', true).order('id')),
    pages(() => client.from('payroll_settlements_2027').select('employee_id,result')
      .eq('period_month',period.value+'-01').not('published_at','is',null).order('employee_id')),
    pages(() => client.from('payroll_cssz_registration_drafts').select('contract_id,action,endConfirmation:fields->endConfirmation').order('contract_id').order('action'))
      .catch(() => null),
  ]).catch((error) => {
    if (sequence === loadSequence) showLoadError(error)
    return []
  })
  if (sequence !== loadSequence || !employees) return

  const from = `${period.value}-01`
  const activeContracts = contractsForPayrollMonth(contracts, period.value)
  const profileByEmployee = new Map(profiles.map((profile) => [profile.employee_id, profile]))
  staff = employeesForPayrollMonth(employees, activeContracts, from, monthEnd).map((employee) => ({
    ...employee,
    taxResidency: profileByEmployee.get(employee.id)?.tax_residency_code,
    insurerCode: profileByEmployee.get(employee.id)?.health_insurer_code?.trim(),
    verified: Boolean(profileByEmployee.get(employee.id)?.data_verified_at),
  })).sort((a, b) => `${a.surname} ${a.name}`.localeCompare(`${b.surname} ${b.name}`, 'cs'))
  const staffIds = new Set(staff.map(employee => employee.id))
  allContracts = activeContracts.filter(contract => staffIds.has(contract.employee_id))
  registration = {
    employees,
    tasks: csszTasksForMonth(period.value, contracts, registrationDrafts || [], { employees }),
    draftsAvailable: Boolean(registrationDrafts),
  }
  declarations = statements
  legacyDeclarations = legacy
  declarationsWithChildren = new Set(children.map((child) => child.declaration_version_id))
  issued = new Map(published.map(row=>[row.employee_id,row.result]))
  selectedId = 'overview'
  processButton.disabled = !staff.length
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
  byId('month-views').hidden = false
  byId('show-overview').setAttribute('aria-pressed', String(selectedId === 'overview'))
  byId('show-filings').hidden = sample
  byId('show-filings').setAttribute('aria-pressed', String(selectedId === 'filings'))
  byId('show-filings').textContent = registration?.tasks.length
    ? `Povinnosti a podání · ${registration.tasks.length} ke kontrole ČSSZ` : 'Povinnosti a podání'
  if (selectedId === 'overview') {renderOverview();return}
  if (selectedId === 'filings') {
    detail.innerHTML = '<div data-filings><p class="empty">Načítám uzavřené výplaty.</p></div>'
    const host = detail.querySelector('[data-filings]')
    renderCompanyFilings(host, { client, staff, contracts: allContracts, month: period.value, registration }).catch((error) => {
      if (host.isConnected) host.textContent = 'Podání se nepodařilo načíst. ' + error.message
    })
    return
  }
  if (employee) renderEmployee(employee)
  else detail.innerHTML = '<p class="empty">Pro toto období nebyli nalezeni žádní zaměstnanci.</p>'
}

function renderOverview() {
  const values = staff.map(employee => ({ employee, draft:drafts.get(employee.id), published:issued.get(employee.id) }))
  const ready = values.filter(row=>row.draft?.result && !row.published).length
  const blocked = values.filter(row=>row.draft?.issues?.length && !row.published).length
  const count = (value, label) => `<span><strong>${value}</strong> ${label}</span>`
  const selectable = values.some(({draft,published})=>draft?.canApprove && !draft.preparedId && !published)
  detail.innerHTML = `<header class="person-heading"><div><h2>${esc(date.format(new Date(period.value+'-01T00:00:00Z')))}</h2><p>Měsíční přehled mezd</p></div></header>
    ${!sample && registration?.tasks.length ? `<div class="worksheet-section"><p>ČSSZ · ${registration.tasks.length} událostí z úvazků ke kontrole. Přihlášky a odhlášky otevřete v části Povinnosti a podání.</p></div>` : ''}
    <div class="month-metrics">${count(staff.length,'zaměstnanců')} ${count(ready,'ke kontrole')} ${count(blocked,'k dořešení')} ${count(issued.size,'vydaných')}</div>
    ${selectable ? `<div class="workbench-actions monthly-approve"><button class="switch primary" type="button" data-approve-reviewed ${!reviewed.size || batchSaving ? 'disabled' : ''}>Potvrdit zkontrolované (${reviewed.size})</button></div>` : ''}
    <div class="table-wrap">
      <table class="month-table"><thead><tr><th>Zaměstnanec</th><th>Úvazky</th><th>Stav</th><th class="amount">Hrubá mzda</th><th class="amount">K výplatě</th><th scope="col">Kontrola</th></tr></thead>
      <tbody>${values.map(({employee,draft,published}) => {
        const result = published || draft?.result
        const title = published ? 'Vydáno' : draft?.preparedId ? 'Zkontrolováno' : result ? 'Ke kontrole' : draft ? 'K dořešení' : 'Čeká na výpočet'
        const kinds = allContracts.filter(row=>row.employee_id===employee.id).map(row=>kindNames[row.employment_kind]).join(' · ')
        return `<tr><th scope="row"><button type="button" class="table-person" data-review-employee="${esc(employee.id)}">${esc(employee.surname)} ${esc(employee.name)}</button></th>
          <td>${esc(kinds || '—')}</td><td><span class="tag ${draft?.issues?.length ? 'warning' : ''}">${title}</span>
          ${draft?.issues?.length ? `<small>${esc(draft.issues[0])}${draft.issues.length>1 ? ` (+${draft.issues.length-1})` : ''}</small>` : ''}</td>
          <td class="amount">${result ? money.format(result.grossCents/100) : '—'}</td>
          <td class="amount">${result ? money.format(result.payableCents/100) : '—'}</td>
          <td>${draft?.canApprove && !draft.preparedId && !published ? `<label class="checkbox"><input type="checkbox" data-reviewed="${esc(employee.id)}" ${reviewed.has(employee.id)?'checked':''} ${batchSaving?'disabled':''} aria-label="Zkontrolováno: ${esc(employee.surname)} ${esc(employee.name)}"> Hotovo</label>` : '—'}</td></tr>`
      }).join('') || '<tr><td colspan="6">Pro období nejsou evidováni žádní zaměstnanci.</td></tr>'}</tbody></table>
    </div>`
}

async function invokePayroll(body) {
  const {data,error} = await client.functions.invoke('payroll-settlement-2027',{body})
  if (error) {
    const response = await error.context?.json?.().catch(()=>null)
    throw new Error(response?.error || 'Mzdovou službu se nepodařilo načíst.')
  }
  return data
}

async function processMonth(event) {
  event.preventDefault()
  const month = period.value
  reviewed.clear()
  if (sample) {
    drafts = new Map(sampleResults.map(entry=>[entry.employeeId,{result:entry.settlement}]))
    selectedId='overview'
    renderWorkspace()
    return
  }
  const id = ++batchId
  const employees = staff.filter(employee=>!issued.has(employee.id))
  drafts = new Map()
  selectedId = 'overview'
  processButton.disabled = true
  let next = 0
  let done = 0
  const progress = () => { byId('status').textContent = `Zpracováno ${done} / ${employees.length}` }
  progress()
  renderWorkspace()
  async function worker() {
    while (id === batchId && next < employees.length) {
      const employee = employees[next++]
      const draft = await invokePayroll({action:'preview_automatic',employeeId:employee.id,month}).catch(error=>({issues:[error.message]}))
      if (id !== batchId) return
      drafts.set(employee.id,draft)
      done++
      progress()
      if (selectedId === 'overview') renderOverview()
    }
  }
  await Promise.all(Array.from({length:Math.min(3,employees.length)},worker))
  if (id !== batchId) return
  processButton.disabled = false
  byId('status').textContent = employees.length ? 'Měsíční návrhy jsou připravené. Otevřete zaměstnance ke kontrole.' : 'Všechny výplaty jsou již vydané.'
  if (selectedId !== 'overview' && drafts.has(selectedId)) renderWorkspace()
}

function renderDraft(host, employee, draft, reopen) {
  const result = draft?.result
  const published = issued.has(employee.id)
  const rows = result?.details || draft?.rows || []
  const hours = value => (value/60).toLocaleString('cs-CZ',{maximumFractionDigits:2}) + ' h'
  host.innerHTML = `<section class="worksheet-section month-draft">
    <h3>${published ? 'Vydaná výplata' : 'Měsíční návrh'}</h3>
    ${draft.issues?.length ? `<ul class="month-issues">${draft.issues.map(issue=>`<li>${esc(issue)}</li>`).join('')}</ul>` : ''}
    ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Úvazek</th><th>Placené hodiny</th><th>Dovolená</th><th class="amount">Hrubá mzda</th></tr></thead>
      <tbody>${rows.map(row=>`<tr><td><strong>${esc(kindNames[row.kind] || row.kind)}</strong> · ${esc(row.title)}</td>
        <td>${row.kind==='executive'?'—':`${hours(row.paidWorkMinutes)} · ${row.source==='route'?'plán trasy':'docházka'}`}</td>
        <td>${row.kind==='executive'?'—':hours(row.vacationMinutes)}</td>
        <td class="amount">${Number.isSafeInteger(row.grossCents)?money.format(row.grossCents/100):'—'}</td></tr>`).join('')}</tbody></table></div>` : ''}
    ${draft.sources?.length ? `<details class="month-evidence"><summary>Denní podklady (${draft.sources.length})</summary><ul>${draft.sources.map(row=>`<li>${esc(row.work_date)} · ${{route:'plán trasy',attendance:'docházka',vacation:'dovolená'}[row.source_type]} · ${hours(row.assigned_minutes)}</li>`).join('')}</ul></details>` : ''}
    ${draft.meal?.shifts.length ? `<p>Stravenkový paušál · ${draft.meal.shifts.length} směn HPP × 130 Kč. Ověřte případný nárok na stravné z pracovní cesty.</p>` : ''}
    ${draft.notes?.length ? `<ul class="muted">${draft.notes.map(note=>`<li>${esc(note)}</li>`).join('')}</ul>` : ''}
    ${result ? `<dl class="breakdown month-tax"><dt>Náhrada za nemoc</dt><dd>${money.format((result.sickPayCents || 0)/100)}</dd><dt>Nezdanitelné příjmy</dt><dd>${money.format((result.exemptIncomeCents || 0)/100)}</dd><dt>Daň</dt><dd>${money.format(result.tax.totalAdvanceCzk)}</dd><dt>Sociální pojištění zaměstnance</dt><dd>${money.format(result.socialEmployeeCzk)}</dd><dt>Zdravotní pojištění zaměstnance</dt><dd>${money.format(result.healthEmployeeCzk)}</dd></dl>
      <div class="summary"><span>K výplatě</span><strong>${money.format(result.payableCents/100)}</strong></div>` : ''}
    ${draft.canApprove && !published ? `<div class="workbench-actions">${draft.preparedId
      ? '<button type="button" class="switch primary" data-issue-payroll>Vydat výplatnici do mobilu</button>'
      : '<button type="button" class="switch primary" data-approve-payroll>Potvrdit kontrolu</button>'}</div>` : ''}
    ${result && !draft.canApprove && !published ? '<p class="muted">Výpočet je nanečisto. Kontrolu lze potvrdit po skončení měsíce.</p>' : ''}
    <div data-draft-message role="status"></div>
  </section>`
  const approve = host.querySelector('[data-approve-payroll]')
  const issue = host.querySelector('[data-issue-payroll]')
  const act = async (button, action) => {
    const month = period.value
    button.disabled = true
    try {
      const data = await invokePayroll(action)
      if (period.value !== month) return
      if (action.action === 'prepare_automatic') {
        draft.preparedId = data.id
        reviewed.delete(employee.id)
      }
      else issued.set(employee.id,result)
      if (host.isConnected) reopen()
    } catch (error) {
      if (host.isConnected) host.querySelector('[data-draft-message]').textContent = error.message
      button.disabled = false
    }
  }
  approve?.addEventListener('click',()=>act(approve,{action:'prepare_automatic',employeeId:employee.id,month:period.value,revision:draft.revision,approved:true}))
  issue?.addEventListener('click',()=>{
    if (confirm('Vydat zaměstnanci výplatnici do sekce Moje?')) act(issue,{action:'publish',settlementId:draft.preparedId,approved:true})
  })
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
  const draft = issued.has(employee.id) ? {result:issued.get(employee.id)} : drafts.get(employee.id)
  const openWorkbench = workbench => renderPayrollWorkbench(workbench, {client,employee,month:period.value,contracts,statement,draft}).catch(error => {
    if (workbench.isConnected) workbench.textContent = 'Mzdové podklady se nepodařilo načíst. ' + error.message
  })
  if (!draft) return openWorkbench(host)
  const preview = document.createElement('div')
  host.append(preview)
  renderDraft(preview,employee,draft,()=>renderEmployee(employee))
  if (!issued.has(employee.id)) {
    const manual = document.createElement('details')
    manual.className = 'worksheet-section'
    manual.innerHTML = '<summary>Upravit mzdové podklady</summary><div data-manual></div>'
    manual.addEventListener('toggle',()=>{
      if (manual.open && !manual.dataset.loaded) {
        manual.dataset.loaded = '1'
        openWorkbench(manual.querySelector('[data-manual]'))
      }
    })
    host.append(manual)
  }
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

async function approveReviewed() {
  const month = period.value
  batchSaving=true
  processButton.disabled=true
  period.disabled=true
  renderOverview()
  let approved=0
  let failed=0
  try {
    for (const employeeId of [...reviewed]) {
      const current=drafts.get(employeeId)
      try {
        const saved=await invokePayroll({action:'prepare_automatic',employeeId,month,revision:current.revision,approved:true})
        current.preparedId=saved.id
        reviewed.delete(employeeId)
        approved++
      } catch (error) {
        current.issues=[error.message]
        failed++
      }
    }
    byId('status').textContent=failed ? `Uloženo ${approved}. Zkontrolujte ${failed} neuložených výpočtů.` : `Uloženo ${approved} zkontrolovaných výpočtů.`
  } finally {
    batchSaving=false
    processButton.disabled=!staff.length
    period.disabled=false
    if (selectedId==='overview') renderOverview()
  }
}

detail.addEventListener('change',event=>{
  const input=event.target.closest('[data-reviewed]')
  if (!input) return
  if (input.checked) reviewed.add(input.dataset.reviewed)
  else reviewed.delete(input.dataset.reviewed)
  const button=detail.querySelector('[data-approve-reviewed]')
  button.textContent=`Potvrdit zkontrolované (${reviewed.size})`
  button.disabled=!reviewed.size
})

toolbar.addEventListener('submit',processMonth)
detail.addEventListener('click',event=>{
  if (event.target.closest('[data-approve-reviewed]')) {void approveReviewed();return}
  const button = event.target.closest('[data-review-employee]')
  if (!button) return
  selectedId = button.dataset.reviewEmployee
  renderWorkspace()
  people.querySelector('[aria-pressed="true"]')?.focus()
})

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
    allContracts = sampleResults.flatMap(entry=>entry.settlement.details.map(row=>({employee_id:entry.employeeId,employment_kind:row.kind})))
    selectedId = 'overview'
    toolbar.hidden=false
    processButton.disabled=false
    period.disabled = true
    byId('mode-link').textContent = 'Tvorba výplaty'
    byId('mode-link').href = './payroll-run.html'
    byId('status').textContent = 'Lednová zkušební uzávěrka · fiktivní údaje pro tři osoby'
    renderWorkspace()
    return
  }
  const sidebar = document.createElement('script')
  sidebar.src = './sidebar.js?v=20261221-payroll-nav'
  document.body.append(sidebar)

  const { supabase } = await import('./supabase.js')
  client = supabase
  const { data: hasAccess, error } = await client.rpc('has_payroll_card_access')
  if (error || !hasAccess) {
    byId('status').textContent = 'K otevření skutečných mzdových údajů potřebujete přístup k mzdovým kartám.'
    return
  }
  const localMonth = new Intl.DateTimeFormat('sv-SE',{
    year:'numeric',month:'2-digit',timeZone:'Europe/Prague',
  }).format(new Date())
  const [year,number] = localMonth.split('-').map(Number)
  const previous = new Date(Date.UTC(year,number-2,1)).toISOString().slice(0,7)
  period.value = previous < '2027-01' ? '2027-01' : previous > '2027-12' ? '2027-12' : previous
  toolbar.hidden = false
  period.addEventListener('change', () => loadPeriod().catch(showLoadError))
  await loadPeriod()
}

init().catch(showLoadError)

byId('show-overview').onclick = () => { selectedId = 'overview'; renderWorkspace() }
byId('show-filings').onclick = () => { selectedId = 'filings'; renderWorkspace() }
