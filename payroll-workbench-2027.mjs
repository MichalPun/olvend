import { attendanceForPayroll2027,payrollMealFacts2027,regularSickReview2027 } from './backend/supabase/functions/_shared/payroll/payroll-allowances-2027.mjs?v=20261221-hpp-after-route'
import { downloadAccountingPayrollPdf2027 } from './payroll-accounting-report-2027.mjs'
import { renderJmhzPanel } from './payroll-jmhz-panel-2027.mjs?v=regzec-automation'
import { renderCsszTasks } from './payroll-registration-queue.mjs'
import { limits2027 } from './payroll-settlement-2027.mjs'
import { createJmhzCalculationData2027, createHealthPpz2027, createHealthHoz2027, healthEventCodes, healthFilingFormats, healthPaymentDueDate2027, healthPaymentOverview2027, healthPpzTotals2027 } from './payroll-filings-2027.mjs'
import { samplePayer, sampleHealthEvents } from './payroll-dry-run-2027.mjs'

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
const money = new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK' })
const hours = (minutes) => (minutes / 60).toLocaleString('cs-CZ', { maximumFractionDigits: 2 }) + ' h'
const requestNames = { route: 'Plán trasy', attendance: 'Schválená docházka', vacation: 'Dovolená' }
const titles = { hpp: 'HPP', dpp: 'DPP', dpc: 'DPČ', executive: 'Výkon funkce' }

function showAmounts(host, result) {
  const rows = [
    ['Hrubá mzda', result.grossCents / 100],
    ['Náhrady za dovolenou', result.details.reduce((total, row) => total + row.vacationPayCents, 0) / 100],
    ['Záloha na daň', result.tax.totalAdvanceCzk],
    ['Sociální pojištění zaměstnance', result.socialEmployeeCzk],
    ['Zdravotní pojištění zaměstnance', result.healthEmployeeCzk],
  ]
  if (result.sickPayCents || result.exemptIncomeCents || result.otherDeductions?.length) {
    rows.push(['Čistá mzda', result.netCents / 100])
    if (result.sickPayCents) rows.push(['Náhrada za nemoc',result.sickPayCents/100])
    if (result.mealAllowance?.amountCents) {
      rows.push([`Stravenkový paušál · ${result.mealAllowance.shifts.length} směn po 130 Kč`,result.mealAllowance.amountCents/100])
      if (result.mealAllowance.taxableCents) rows.push(['Z toho již v hrubé mzdě',-result.mealAllowance.taxableCents/100])
    }
    for (const { label,amountCents } of result.exemptIncome || []) rows.push([label,amountCents/100])
    for (const { label, amountCents } of result.otherDeductions || []) rows.push([label, -amountCents / 100])
  }
  rows.push(['K výplatě', (result.payableCents ?? result.netCents) / 100])
  host.innerHTML = `<dl class="breakdown">${rows.map(([name, value]) => `<dt>${esc(name)}</dt><dd>${money.format(value)}</dd>`).join('')}</dl>`
}

function rangeEnd(month) {
  const [year, value] = month.split('-').map(Number)
  return `${month}-${new Date(Date.UTC(year, value, 0)).getUTCDate()}`
}

function data(result) {
  if (result.error) throw new Error(result.error.message)
  return result.data || []
}

function eachDate(from, to) {
  const dates = []
  for (const date = new Date(`${from}T12:00:00Z`); date.toISOString().slice(0, 10) <= to; date.setUTCDate(date.getUTCDate() + 1)) {
    dates.push(date.toISOString().slice(0, 10))
  }
  return dates
}

function numberField(name, label, value, { step = '1', required = true } = {}) {
  return `<label class="workbench-field">${label}<input type="number" name="${name}" min="0" step="${step}" value="${value ?? ''}" ${required ? 'required' : ''}></label>`
}

function integer(section, name, scale = 1) {
  const value = section.querySelector(`[name="${name}"]`)?.value
  return value == null || value === '' ? null : Math.round(Number(value) * scale)
}

function amountList(label, kind) {
  return `<div class="workbench-amounts" data-amount-list="${kind}">
    <strong>${label}</strong>
    <div data-amount-rows></div>
    <button class="switch" type="button" data-add-amount>Přidat položku</button>
  </div>`
}

function readAmounts(list) {
  return [...list.querySelectorAll('[data-amount-row]')].map((row) => ({
    label: row.querySelector('[name="itemLabel"]').value.trim(),
    amountCents: integer(row, 'itemAmount', 100),
  }))
}

export async function renderPayrollWorkbench(host, { client, employee, month, contracts, statement, draft }) {
  const from = month + '-01'
  const to = rangeEnd(month)
  const initial = await Promise.all([
    client.from('payroll_day_allocations').select('*').eq('employee_id', employee.id).gte('work_date', from).lte('work_date', to),
    client.from('payroll_route_plan_times').select('*').eq('employee_id', employee.id).gte('work_date', from).lte('work_date', to),
    client.from('route_plans').select('id,planning_date,execution_status,title').eq('planned_employee_id', employee.id)
      .gte('planning_date', from).lte('planning_date', to).in('execution_status', ['assigned', 'in_progress', 'done']),
    client.from('payroll_attendance_sources_v90').select('id,attendance_date,payable_minutes,status,approval_status,day_type,actual_start,actual_end,break_minutes,hpp_contract_id,hpp_started_at,hpp_payable_minutes,hpp_break_minutes').eq('employee_id', employee.id).gte('attendance_date', from).lte('attendance_date', to),
    client.from('hr_requests').select('id,date_from,date_to,start_time,end_time,request_type,status').eq('employee_id', employee.id)
      .lte('date_from', to).gte('date_to', from).in('status', ['pending', 'approved']),
  ])
  if (!host.isConnected) return
  const [allocations, snapshots, routes, attendance, absences] = initial.map(data)
  let sickReview = draft?.sickReview
  if (!sickReview) {
    try {sickReview=regularSickReview2027(month,contracts,absences,attendance)} catch { /* server shows the particular exception */ }
  }
  const onlyOrdinary = contracts.filter((row) => ['hpp', 'dpp', 'dpc'].includes(row.employment_kind))
  const operatorContracts = onlyOrdinary.filter((row) => /\boper[aá]tor/i.test(row.job_title || ''))
  const attendanceContracts = onlyOrdinary.filter((row) => !operatorContracts.includes(row))
  const routeDates = new Set(routes.map((route) => route.planning_date))
  const byRoute = new Map(snapshots.map((row) => [row.route_id, row]))
  const sources = routes.map((route) => {
    const snapshot = byRoute.get(route.id)
    return { type: 'route', id: route.id, date: route.planning_date, label: route.title,
      minutes: snapshot?.planned_minutes, ready: Boolean(snapshot?.frozen_at && route.execution_status === 'done') }
  })
  for (const day of attendance) {
    const row = attendanceForPayroll2027(day)
    if (row.day_type !== 'work' || !attendanceContracts.length || (routeDates.has(row.attendance_date) && !row.hpp_started_at) ||
        (!row.payable_minutes && !row.hpp_started_at)) continue
    sources.push({ type: 'attendance', id: row.id, date: row.attendance_date, minutes: row.payable_minutes,
      contractId: row.hpp_contract_id, label: row.hpp_started_at ? 'HPP po návratu z trasy' : null,
      ready: row.payable_minutes > 0 && ['closed', 'approved'].includes(row.status) && ['not_required', 'approved'].includes(row.approval_status) })
  }
  for (const row of absences.filter((entry) => entry.request_type === 'vacation' && entry.status === 'approved')) {
    for (const date of eachDate(row.date_from < from ? from : row.date_from, row.date_to > to ? to : row.date_to)) {
      sources.push({ type: 'vacation', id: row.id, date, label: 'Doplňte hodiny podle rozvrhu vztahu', ready: true })
    }
  }
  sources.sort((a, b) => a.date.localeCompare(b.date))
  const key = (type, id, date) => `${type}:${id}:${date}`
  const bySource = new Map(allocations.map((row) => [key(row.source_type, row.source_id, row.work_date), row]))
  const awaiting = sources.filter((row) => row.type !== 'vacation' && !bySource.has(key(row.type, row.id, row.date))).length
  const draftByKey = new Map((draft?.sources || []).map(row=>[key(row.source_type,row.source_id,row.work_date),row]))
  const mealSources = new Map([...draftByKey, ...bySource])
  const {meal} = payrollMealFacts2027(attendance,[...mealSources.values()],contracts)
  const draftByContract = new Map((draft?.rows || []).map(row=>[row.id,row]))
  const suggestedAssignments = sources.filter(row=>row.ready && !bySource.has(key(row.type,row.id,row.date))
    && draftByKey.has(key(row.type,row.id,row.date)))
  const readyRoutes = sources.filter((row) => row.type === 'route' && row.ready && !bySource.has(key(row.type, row.id, row.date)))
  const otherAbsences = absences.filter((row) => row.status !== 'approved' || row.request_type !== 'vacation').length

  host.innerHTML = `
    <details class="worksheet-section" ${awaiting ? 'open' : ''}>
      <summary><strong>1. Přiřazení hodin a dovolené</strong> <span class="muted"> · ${sources.length} záznamů${awaiting ? ` · ${awaiting} k ověření` : ''}</span></summary>
      <div class="table-wrap work-evidence"><table><thead><tr><th>Datum</th><th>Zdroj</th><th>Čas</th><th>Pracovní vztah</th><th></th></tr></thead>
      <tbody>${sources.map((row, index) => {
        const allocation = bySource.get(key(row.type, row.id, row.date))
        const applicable = row.contractId ? attendanceContracts.filter(contract => contract.id === row.contractId)
          : row.type === 'attendance' ? attendanceContracts : onlyOrdinary
        const proposed = draftByKey.get(key(row.type,row.id,row.date))
        const suggested = allocation?.contract_id || proposed?.contract_id || (row.type === 'route' && operatorContracts.length === 1 ? operatorContracts[0].id :
          row.type !== 'route' && applicable.length === 1 ? applicable[0].id : '')
        return `<tr data-source="${index}">
          <td>${esc(row.date)}</td><td>${requestNames[row.type]}${row.label ? `<div class="muted">${esc(row.label)}</div>` : ''}
            ${proposed?.assignment_source === 'published_shift' ? '<div class="muted">Úvazek z publikovaného plánu směn</div>' : ''}</td>
          <td>${row.type === 'vacation' ? numberField('minutes', 'Minuty', allocation?.assigned_minutes ?? proposed?.assigned_minutes, { required: false }) : row.minutes ? hours(row.minutes) : 'Chybí čas'}</td>
          <td><select aria-label="Pracovní vztah pro ${esc(row.date)}"><option value="">Vyberte</option>${applicable.map((contract) =>
            `<option value="${esc(contract.id)}" ${contract.id === suggested ? 'selected' : ''}>${titles[contract.employment_kind]} · ${esc(contract.job_title)}</option>`).join('')}</select></td>
          <td><button class="switch" type="button" data-assign ${row.ready ? '' : 'disabled'}>${allocation ? 'Upravit' : 'Přiřadit'}</button></td>
        </tr>`
      }).join('') || '<tr><td colspan="5">Pro toto období zatím nejsou přidělené trasy, schválené směny ani dovolená.</td></tr>'}</tbody></table></div>
      <p class="muted">U operátorů je zdrojem pracovních minut uložený plán trasy. Zákonná evidence odpracované doby je vedena zvlášť.</p>
      ${suggestedAssignments.length ? `<button class="switch" type="button" data-apply-suggested>Použít ověřená přiřazení (${suggestedAssignments.length})</button>` : ''}
      ${!suggestedAssignments.length && operatorContracts.length === 1 && readyRoutes.length ?
        `<button class="switch" type="button" data-assign-routes>Přiřadit trasy k úvazku operátora (${readyRoutes.length})</button>` : ''}
      ${otherAbsences ? `<p class="error-text">${otherAbsences} nepřítomností vyžaduje kontrolu před výpočtem.</p>` : ''}
    </details>
    <section class="worksheet-section">
      <h3>2. Výpočet měsíční mzdy</h3>
      <form data-workbench-form>
        ${sickReview?.days.length ? `<fieldset class="workbench-fieldset"><legend>Náhrada za nemoc</legend>
          <p>${sickReview.days.length} kalendářních dnů DPN · ${hours(sickReview.minutes)} směn k náhradě. Průměrný výdělek doplňte u úvazku.</p>
          <label class="checkbox"><input type="checkbox" name="sickReviewed" required> Ověřil/a jsem neschopenku, rozvrh a průměrný nebo pravděpodobný výdělek.</label>
        </fieldset>` : ''}
        ${meal.shifts.length || meal.missing.length ? `<fieldset class="workbench-fieldset"><legend>Stravenkový paušál</legend>
          <p>${meal.shifts.length} odpracovaných směn HPP delších než 5 hodin · 130 Kč za směnu.</p>
          ${meal.missing.length ? `<p class="error-text">Chybí skutečný čas směny ${esc(meal.missing.join(', '))}. Doplňte ho v docházce.</p>` : ''}
          <details class="workbench-pto"><summary>Směny a nárok na stravné z pracovní cesty</summary>
            ${meal.shifts.map(shift=>`<div class="workbench-amount-row">
              <strong>${esc(shift.date)} · ${hours(shift.minutes)}</strong>
              <label class="checkbox"><input type="checkbox" name="mealTravel" value="${esc(shift.date)}" ${shift.travel?'checked disabled':''}> Nárok na cestovní stravné</label>
              <label class="workbench-field">Již osvobozený příspěvek (Kč)<input type="number" min="0" step="0.01" value="0" data-meal-relief="${esc(shift.date)}"></label>
            </div>`).join('')}
          </details>
          <label class="checkbox"><input type="checkbox" name="mealReviewed" required> Ověřil/a jsem směny, cestovní stravné i případné další poskytnuté stravování.</label>
        </fieldset>` : ''}
        <div class="workbench-fieldset">
          <label class="workbench-field">Zdravotní minimum<select name="health" required><option value="">Ověřte v kartě</option><option value="2490000" ${draft?.healthMinimumCents === limits2027.healthMinimumCents ? 'selected' : ''}>Celý měsíc · 24 900 Kč</option><option value="0" ${draft?.healthMinimumCents === 0 ? 'selected' : ''}>Bez doplatku · ověřená výjimka</option></select></label>
          ${numberField('socialPrior', 'Sociální základ od počátku roku (Kč)', draft?.socialBaseYearToDateCents != null ? draft.socialBaseYearToDateCents/100 : month === '2027-01' ? 0 : null, { step: '0.01' })}
        </div>
        ${contracts.map((contract) => {
          const proposed = draftByContract.get(contract.id)
          const current = allocations.filter((entry) => entry.contract_id === contract.id)
          const worked = current.filter((entry) => entry.source_type !== 'vacation').reduce((total, entry) => total + entry.assigned_minutes, 0)
          const earnedLeave = current.filter((entry) => entry.source_type === 'vacation').reduce((total, entry) => total + entry.assigned_minutes, 0)
          if (contract.employment_kind === 'executive') return ''
          return `<fieldset class="workbench-fieldset" data-contract="${esc(contract.id)}">
            <legend>${titles[contract.employment_kind]} · ${esc(contract.job_title)}</legend>
            <p>${hours(worked)} práce · ${hours(earnedLeave)} dovolené</p>
            ${contract.employment_kind === 'hpp' && contract.pay_type === 'monthly' ? numberField('fund', 'Fond směn včetně svátků (min)', proposed?.scheduledMinutes || null) : ''}
            ${numberField('holiday', 'Placené svátky (min)', proposed?.paidHolidayMinutes || 0)}
            ${numberField('average', 'Průměrný nebo pravděpodobný výdělek za hodinu (Kč)', sickReview?.contractId===contract.id && sickReview.averageHourlyCents ? sickReview.averageHourlyCents/100 : null, { step: '0.01', required: false })}
            ${contract.employment_kind === 'hpp' && contract.pay_type === 'monthly' ?
              `<label class="checkbox"><input type="checkbox" name="holidayIncluded" ${proposed?.holidayInMonthlyWage?'checked':''}> Za svátek se měsíční mzda nekrátí</label>` : ''}
            ${['dpp', 'dpc'].includes(contract.employment_kind) && contract.pay_type === 'monthly' ?
              `<label class="checkbox"><input type="checkbox" name="monthlyEarned" ${proposed?.monthlyAmountEarned?'checked':''}> Podmínky měsíční odměny splněny</label>` : ''}
            <details class="workbench-pto">
              <summary>Dovolená a ověřené roční údaje</summary>
              ${numberField('weeks', 'Roční výměra v týdnech', null, { step: '0.01', required: false })}
              ${numberField('eligible', 'Započitatelná doba od ledna (min)', null, { required: false })}
              ${numberField('days', 'Dny nepřetržitého trvání v roce', null, { required: false })}
              ${numberField('carry', 'Převedená dovolená (min)', null, { required: false })}
              ${numberField('used', 'Čerpáno od ledna (min)', month === '2027-01' ? earnedLeave : null, { required: false })}
            </details>
            ${amountList('Další zdanitelné složky', 'earnings')}
          </fieldset>`
        }).join('')}
        <fieldset class="workbench-fieldset">
          <legend>Další srážky ze mzdy</legend>
          ${amountList('Srážky s ověřeným právním důvodem a částkou', 'deductions')}
          <label class="checkbox" hidden data-deductions-review><input type="checkbox" name="deductionsReviewed"> Ověřil/a jsem právní důvod, výši a pořadí srážek.</label>
        </fieldset>
        <fieldset class="workbench-fieldset"><legend>Ostatní nezdanitelné příjmy</legend>
          ${amountList('Peněžní položky s doloženým právním důvodem', 'exempt')}
          <label class="checkbox" hidden data-exempt-review><input type="checkbox" name="exemptReviewed"> Ověřil/a jsem právní důvod a výši osvobození.</label>
        </fieldset>
        <div class="workbench-actions">
          <button type="submit" class="switch" value="preview">Spočítat zkušebně</button>
          <button type="submit" class="switch" value="prepare">Připravit k vydání</button>
        </div>
      </form>
      <div class="workbench-result" data-result aria-live="polite"></div>
    </section>`

  const resultHost = host.querySelector('[data-result]')
  const reportError = (error) => { resultHost.textContent = error.message || 'Mzdový krok se nepodařil.' }
  const assign = async (source, relation, minutes = null, onlyMissing = false) =>
    data(await client.rpc('payroll_allocate_day', { p_kind: source.type, p_source_id: source.id,
      p_date: source.date, p_contract: relation, p_vacation_minutes: minutes, p_only_missing: onlyMissing }))
  const reload = () => renderPayrollWorkbench(host, { client, employee, month, contracts, statement, draft })
  host.querySelector('[data-apply-suggested]')?.addEventListener('click',async event=>{
    const button = event.currentTarget
    button.disabled = true
    try {
      for (const row of suggestedAssignments) {
        const proposed = draftByKey.get(key(row.type,row.id,row.date))
        await assign(row,proposed.contract_id,row.type === 'vacation' ? proposed.assigned_minutes : null,true)
      }
      await reload()
    } catch (error) {
      reportError(error)
      button.disabled = false
    }
  })
  host.querySelectorAll('[data-assign]').forEach((button) => button.addEventListener('click', async () => {
    const tr = button.closest('[data-source]')
    const source = sources[Number(tr.dataset.source)]
    const relation = tr.querySelector('select').value
    if (!relation) return reportError(new Error('Vyberte pracovní vztah.'))
    button.disabled = true
    try {
      await assign(source, relation, integer(tr, 'minutes'))
      await reload()
    } catch (error) {
      reportError(error)
      button.disabled = false
    }
  }))
  const batch = host.querySelector('[data-assign-routes]')
  batch?.addEventListener('click', async () => {
    batch.disabled = true
    try {
      for (const route of readyRoutes) await assign(route, operatorContracts[0].id)
      await reload()
    } catch (error) {
      await reload()
      host.querySelector('[data-result]').textContent = error.message
    }
  })

  const form = host.querySelector('[data-workbench-form]')
  const deductionList = form.querySelector('[data-amount-list="deductions"]')
  const review = form.querySelector('[data-deductions-review]')
  function updateDeductionReview() {
    review.hidden = !deductionList.querySelector('[data-amount-row]')
    review.querySelector('input').checked = false
  }
  form.querySelectorAll('[data-amount-list]').forEach((list) => {
    const add = list.querySelector('[data-add-amount]')
    add.addEventListener('click', () => {
      const row = document.createElement('div')
      row.className = 'workbench-amount-row'
      row.dataset.amountRow = ''
      row.innerHTML = `<label class="workbench-field">Název<input name="itemLabel" maxlength="120" required></label>
        <label class="workbench-field">Částka (Kč)<input type="number" name="itemAmount" min="0.01" step="0.01" required></label>
        <button class="switch" type="button">Odebrat položku</button>`
      row.querySelector('button').addEventListener('click', () => {
        row.remove()
        if (list === deductionList) updateDeductionReview()
        add.focus()
      })
      if (list === deductionList) row.addEventListener('input', updateDeductionReview)
      list.querySelector('[data-amount-rows]').append(row)
      if (list === deductionList) updateDeductionReview()
      row.querySelector('input').focus()
    })
  })
  const exemptList=form.querySelector('[data-amount-list="exempt"]')
  const syncExemptReview=()=>{
    const active=Boolean(exemptList.querySelector('[data-amount-row]'))
    form.querySelector('[data-exempt-review]').hidden=!active
    form.elements.exemptReviewed.required=active
    if (!active) form.elements.exemptReviewed.checked=false
  }
  exemptList.addEventListener('click',syncExemptReview)
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const submitter = event.submitter
    submitter.disabled = true
    resultHost.textContent = ''
    try {
      if (awaiting || otherAbsences || !employee.verified || employee.taxResidency !== 'CZ' ||
          statement.blocked || statement.additionalCredits) throw new Error('Doplňte pracovní podklady a ověřené mzdové údaje osoby.')
      const byContract = new Map([...form.querySelectorAll('[data-contract]')].map((section) => [section.dataset.contract, section]))
      const inputRows = contracts.map((contract) => {
        const section = byContract.get(contract.id)
        const current = allocations.filter((entry) => entry.contract_id === contract.id)
        const worked = current.filter((entry) => entry.source_type !== 'vacation').reduce((total, entry) => total + entry.assigned_minutes, 0)
        const used = current.filter((entry) => entry.source_type === 'vacation').reduce((total, entry) => total + entry.assigned_minutes, 0)
        const employmentKind = contract.employment_kind
        let ledger = null
        if (section) {
          const fields = ['weeks', 'eligible', 'days', 'carry', 'used'].map((name) =>
            name === 'weeks' ? integer(section, name, 100) : integer(section, name))
          if (fields.every((value) => value != null)) {
            const [weeks, eligibleMinutes, continuousDays, carryMinutes, usedMinutes] = fields
            ledger = { weeklyMinutes: Math.round(Number(contract.weekly_hours) * 60), entitlementWeeks: weeks / 100,
              eligibleMinutes, continuousDays, carryMinutes, usedMinutes }
          }
        }
        return {
          id: contract.id, kind: employmentKind, title: contract.job_title, payType: contract.pay_type,
          rateCents: contract.base_amount == null ? null : Math.round(Number(contract.base_amount) * 100),
          socialSmallScale: contract.small_scale_employment, paidWorkMinutes: worked, vacationMinutes: used,
          paidHolidayMinutes: section ? integer(section, 'holiday') : 0,
          scheduledMinutes: section ? integer(section, 'fund') : 0,
          additionalEarnings: section ? readAmounts(section.querySelector('[data-amount-list="earnings"]')) : [],
          averageHourlyCents: section ? integer(section, 'average', 100) : null,
          monthlyAmountEarned: section?.querySelector('[name="monthlyEarned"]')?.checked,
          holidayInMonthlyWage: section?.querySelector('[name="holidayIncluded"]')?.checked,
          claimedWorkMinutes: worked, claimedVacationMinutes: used,
          vacationLedger: ledger, source: current.some((entry) => entry.source_type === 'route') ? 'route' : 'attendance',
        }
      })
      const healthMinimumCents = integer(form, 'health')
      const otherDeductions = readAmounts(deductionList)
      const deductionsReviewed = form.elements.deductionsReviewed.checked
      if (![0, limits2027.healthMinimumCents].includes(healthMinimumCents)) throw new Error('Ověřte zdravotní minimum.')
      const preview=submitter.value==='preview'
      const input={reviewed:true,rows:inputRows,healthMinimumCents,otherDeductions,deductionsReviewed,
        exemptIncome:readAmounts(exemptList),exemptReviewed:form.elements.exemptReviewed.checked,
        sickReviewed:form.elements.sickReviewed?.checked === true,mealReviewed:form.elements.mealReviewed?.checked === true,
        mealTravelDates:[...form.querySelectorAll('[name="mealTravel"]:checked')].map(field=>field.value),
        otherMealRelief:[...form.querySelectorAll('[data-meal-relief]')]
          .map(field=>({date:field.dataset.mealRelief,amountCents:Math.round(Number(field.value)*100)}))
          .filter(row=>row.amountCents>0)}
      const response=await client.functions.invoke('payroll-settlement-2027',{body:{
        action:preview?'preview_manual':'prepare',employeeId:employee.id,month,input,
      }})
      if (response.error) {
        const payload=await response.error.context?.json?.().catch(()=>null)
        throw new Error(payload?.error || response.error.message)
      }
      const prepared=response.data
      if (preview) showAmounts(resultHost,prepared.result)
      else {
        showAmounts(resultHost, prepared.result)
        const publish = document.createElement('button')
        publish.type = 'button'
        publish.className = 'switch'
        publish.textContent = 'Schválit a vydat do mobilních Výplatnic'
        publish.addEventListener('click', async () => {
          if (!window.confirm('Vydat zaměstnanci výplatnici za toto období do sekce Moje?')) return
          publish.disabled = true
          try {
            data(await client.functions.invoke('payroll-settlement-2027', { body: { action: 'publish', settlementId: prepared.id, approved: true } }))
            resultHost.textContent = 'Výplatnice byla vydána do mobilní aplikace.'
          } catch (error) { reportError(error) }
        })
        resultHost.append(publish)
      }
    } catch (error) {
      reportError(error)
    } finally {
      submitter.disabled = false
    }
  })
}

function download(filename, content, type) {
  const href = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement('a')
  link.href = href
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(href), 1_000)
}

const otherHealthInsurers = {
  '201': ['VoZP', 'https://www.vozp.cz/formulare-zamestnavatele'],
  '207': ['OZP', 'https://www.ozp.cz/pro-platce/zamestnavatel/informace-pro-zamestnavatele'],
  '209': ['ZP Škoda', 'https://www.zpskoda.cz/'],
  '213': ['RBP', 'https://www.rbp213.cz/'],
}
const healthForms = { ...healthFilingFormats,
  '211': { name: 'ZP MV ČR', dataBox: '9swaix3', fileType: 'pdf', portal: 'https://eforms.zpmvcr.cz/eforms/',
    source: 'https://www.zpmvcr.cz/o-nas/aktuality/aktualni-informace-pro-zamestnavatele-a-osvc-prechod-na-nove-elektronicke-formaty' },
}
const companyPayer = { number: '', name: 'OLMIKA s.r.o.', street: 'Lidická', houseNumber: '700/19', city: 'Brno', postalCode: '60200' }

function renderHealthForms(host, { month, staff, settlements, missing = [], cardGaps = 0, sample = false }) {
  const payer = sample ? samplePayer : companyPayer
  const blockedPpz = Boolean(missing.length || cardGaps)
  const availableCodes = Object.keys(healthForms)
  const cardInsurers = new Map(availableCodes.map(code => [code, 0]))
  for (const { insurerCode } of staff) {
    if (cardInsurers.has(insurerCode)) cardInsurers.set(insurerCode, cardInsurers.get(insurerCode) + 1)
  }
  const defaultInsurer = sample ? '211' : availableCodes.reduce((selected, code) =>
    cardInsurers.get(code) > cardInsurers.get(selected) ? code : selected, '111')
  const mentioned = new Set(settlements.filter(({ settlement }) => settlement.details.some((row) => row.healthInsured))
    .map(({ insurerCode }) => insurerCode))
  const unhandled = [...mentioned].filter((code) => !availableCodes.includes(code))
  const profileOptions = staff.map((employee) => `<option value="${esc(employee.id)}">${esc(`${employee.name} ${employee.surname}`.trim())}</option>`).join('')
  host.innerHTML = `
    <h3>Zdravotní pojišťovny</h3>
    <form data-health-payer class="workbench-fieldset" autocomplete="off">
      <label class="workbench-field">Pojišťovna<select name="insurerCode">${availableCodes.map((code) =>
        `<option value="${code}" ${code === defaultInsurer ? 'selected' : ''}>${code} · ${healthForms[code].name}</option>`).join('')}</select></label>
      <label class="workbench-field">Číslo plátce<input name="number" value="${esc(payer.number)}" maxlength="10" inputmode="numeric" pattern="[0-9]{10}" required></label>
      <label class="workbench-field">Název<input name="name" value="${esc(payer.name)}" maxlength="80" required></label>
      <label class="workbench-field">Ulice<input name="street" value="${esc(payer.street)}" maxlength="60"></label>
      <label class="workbench-field">Číslo domu<input name="houseNumber" value="${esc(payer.houseNumber)}" maxlength="60" required></label>
      <label class="workbench-field">Obec<input name="city" value="${esc(payer.city)}" maxlength="60" required></label>
      <label class="workbench-field">PSČ<input name="postalCode" value="${esc(payer.postalCode)}" inputmode="numeric" pattern="[0-9]{5}" maxlength="5" required></label>
      <label data-health-contact class="workbench-field">Telefon<input name="phone" type="tel" maxlength="25"></label>
    </form>
    ${cardGaps ? `<p class="error-text">Pojišťovna chybí na ${cardGaps} mzdových kartách pro toto období.</p>` : ''}
    ${unhandled.length ? `<p class="error-text">Použijte oficiální formulář pro ${unhandled.map((code) => {
      const insurer = Object.hasOwn(otherHealthInsurers, code) ? otherHealthInsurers[code] : null
      return insurer ? `<a href="${insurer[1]}" target="_blank" rel="noopener noreferrer">${insurer[0]}</a>` : esc(code || 'pojišťovnu, která chybí v mzdové kartě')
    }).join(', ')}.</p>` : ''}
    <section class="health-filing" aria-label="Přehled o platbě pojistného">
      <h4>Přehled o platbě pojistného · PPZ / PPPZ</h4>
      <p data-health-totals></p>
      <p data-zpmv-channel class="muted" hidden>ZP MV ČR · PDF pro datovou schránku. Přehled přebírá výsledky vydaných výplat.</p>
      ${missing.length ? '<p class="muted">Měsíční přehled bude k dispozici po uzavření výplat za celé období.</p>' : ''}
      <form data-health-ppz class="workbench-actions">
        <label class="workbench-field">Druh přehledu<select name="type"><option value="radny">Řádný</option><option value="opravny">Opravný</option></select></label>
        <button class="switch" type="submit">Připravit přehled</button>
      </form>
    </section>
    <section class="health-filing" aria-label="Hromadné oznámení zaměstnavatele">
      <h4>Hromadné oznámení zaměstnavatele · HOZ</h4>
      <form data-health-hoz autocomplete="off">
        <p class="muted">Vyberte zaměstnance pro předvyplnění jména. Před vytvořením přílohy ověřte kód a datum změny, příslušnou pojišťovnu a číslo z průkazu pojištěnce.</p>
        <div data-health-events></div>
        <div class="workbench-actions">
          <button class="switch" type="button" data-add-health-event>Přidat zaměstnance</button>
          <label class="checkbox"><input type="checkbox" name="verified" required> Ověřil/a jsem údaje pojištěnců a oznamované změny.</label>
          <button class="switch" type="submit">Připravit oznámení</button>
        </div>
      </form>
    </section>
    <p data-health-error class="error-text" role="alert"></p>
    <div data-health-draft class="health-filing" hidden></div>`
  const payerForm = host.querySelector('[data-health-payer]')
  const ppz = host.querySelector('[data-health-ppz]')
  const hoz = host.querySelector('[data-health-hoz]')
  const events = hoz.querySelector('[data-health-events]')
  const errorHost = host.querySelector('[data-health-error]')
  const draftHost = host.querySelector('[data-health-draft]')
  const selectedCode = () => payerForm.elements.insurerCode.value
  const payerNumbers = new Map(availableCodes.map((code) => [code, payer.number]))
  let draftVersion = 0
  const invalidateDraft = () => {
    draftVersion += 1
    draftHost.hidden = true
    draftHost.replaceChildren()
    errorHost.textContent = ''
  }
  payerForm.addEventListener('submit', (event) => event.preventDefault())
  payerForm.elements.number.addEventListener('input', () => payerNumbers.set(selectedCode(), payerForm.elements.number.value))
  for (const form of [payerForm, ppz, hoz]) form.addEventListener('input', invalidateDraft)
  const selectedRows = () => sample ? settlements.map((row) => ({ ...row, insurerCode: selectedCode() })) :
    settlements.filter((row) => row.insurerCode === selectedCode())

  function updatePpzSummary() {
    const summary = host.querySelector('[data-health-totals]')
    const insurerCode = selectedCode()
    const usingPdf = insurerCode === '211'
    host.querySelector('[data-health-contact]').hidden = !usingPdf
    host.querySelector('[data-zpmv-channel]').hidden = !usingPdf
    for (const control of host.querySelectorAll('[data-zpmv-house]')) control.hidden = !usingPdf
    ppz.querySelector('button').disabled = true
    try {
      const totals = healthPpzTotals2027({ month, insurerCode, settlements: selectedRows() })
      summary.textContent = `${totals.count} pojištěných osob · základ ${money.format(totals.baseCents / 100)} · pojistné ${money.format(totals.contributions)} · splatnost ${new Intl.DateTimeFormat('cs-CZ', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(healthPaymentDueDate2027(month)))}`
      ppz.querySelector('button').disabled = blockedPpz
    } catch (error) {
      summary.textContent = error.message
    }
  }
  payerForm.elements.insurerCode.addEventListener('change', () => {
    payerForm.elements.number.value = payerNumbers.get(selectedCode())
    hoz.elements.verified.checked = false
    updatePpzSummary()
  })
  updatePpzSummary()

  function addEvent(preset = {}) {
    const row = document.createElement('fieldset')
    row.className = 'workbench-fieldset'
    row.dataset.healthEvent = ''
    row.innerHTML = `<legend>Oznamovaná změna</legend>
      <label class="workbench-field">Předvyplnit zaměstnance<select name="employee"><option value="">Vyberte nebo doplňte ručně</option>${profileOptions}</select></label>
      <label class="workbench-field">Kód změny<select name="code">${Object.entries(healthEventCodes).map(([code, label]) =>
        `<option value="${code}" ${code === preset.code ? 'selected' : ''}>${code} · ${label}</option>`).join('')}</select></label>
      <label class="workbench-field">Datum změny<input name="date" type="date" min="2027-01-01" max="2027-12-31" value="${esc(preset.date || '')}" required></label>
      <label class="workbench-field">Jméno<input name="firstName" maxlength="60" value="${esc(preset.firstName || '')}" required></label>
      <label class="workbench-field">Příjmení<input name="lastName" maxlength="60" value="${esc(preset.lastName || '')}" required></label>
      <label class="workbench-field">Číslo pojištěnce<input name="insuranceNumber" maxlength="11" value="${esc(preset.insuranceNumber || '')}" required></label>
      <label class="workbench-field">Ulice trvalého pobytu<input name="street" maxlength="60" value="${esc(preset.street || '')}"></label>
      <label data-zpmv-house class="workbench-field">Číslo domu pojištěnce<input name="houseNumber" maxlength="20" value="${esc(preset.houseNumber || '')}"></label>
      <label class="workbench-field">Obec trvalého pobytu<input name="city" maxlength="60" value="${esc(preset.city || '')}"></label>
      <label class="workbench-field">PSČ trvalého pobytu<input name="postalCode" inputmode="numeric" pattern="[0-9]{5}" maxlength="5" value="${esc(preset.postalCode || '')}"></label>
      <button class="switch" type="button" data-remove-health-event>Odebrat řádek</button>`
    row.querySelector('[name="employee"]').addEventListener('change', (event) => {
      const employee = staff.find(({ id }) => id === event.target.value)
      row.querySelector('[name="firstName"]').value = employee?.name || ''
      row.querySelector('[name="lastName"]').value = employee?.surname || ''
      for (const name of ['insuranceNumber', 'street', 'houseNumber', 'city', 'postalCode']) row.querySelector(`[name="${name}"]`).value = ''
    })
    row.addEventListener('input', () => { hoz.elements.verified.checked = false })
    row.querySelector('[data-remove-health-event]').onclick = () => {
      row.remove()
      hoz.elements.verified.checked = false
      invalidateDraft()
    }
    row.querySelector('[data-zpmv-house]').hidden = selectedCode() !== '211'
    events.append(row)
  }
  addEvent(sample ? sampleHealthEvents[0] : {})
  hoz.querySelector('[data-add-health-event]').onclick = () => {
    addEvent()
    hoz.elements.verified.checked = false
    invalidateDraft()
    events.lastElementChild.querySelector('select').focus()
  }

  async function prepare(kind, extra) {
    invalidateDraft()
    if (!payerForm.reportValidity()) return
    const version = draftVersion
    const payer = Object.fromEntries(new FormData(payerForm))
    const insurerCode = selectedCode()
    const format = healthForms[insurerCode]
    const extension = format.fileType || 'xml'
    const isPdf = extension === 'pdf'
    const label = kind === 'hoz' ? 'HOZ' : 'Přehled o platbě pojistného'
    const prefix = kind === 'hoz' ? 'HOZ' : insurerCode === '111' ? 'PPZ' : 'PPPZ'
    const name = sample ? `${prefix}_${insurerCode}_${month}_zkouska.${extension}` : `${prefix}${payer.number}.${extension}`
    try {
      let content
      if (isPdf) {
        const [pdf, { fillZpmvPdf }, template] = await Promise.all([
          import('./vendor/pdf/pdf-lib-1.17.1.mjs'), import('./payroll-zpmv-pdf-2027.mjs?v=20261222-zpmv-export'),
          fetch(`./assets/payroll/zpmv-${kind}.pdf`),
        ])
        if (!template.ok) throw new Error('Oficiální tiskopis ZP MV ČR se nepodařilo načíst.')
        const preparedOn = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date())
        const printAssets = {}
        if (kind === 'ppz') {
          const [{ default: fontkit }, font] = await Promise.all([
            import('./vendor/pdf/fontkit-1.1.1.mjs'), fetch('./assets/fonts/Aptos-Narrow.ttf'),
          ])
          if (!font.ok) throw new Error('Písmo tiskopisu se nepodařilo načíst.')
          Object.assign(printAssets, { fontkit, font: await font.arrayBuffer() })
        }
        content = await fillZpmvPdf(pdf, await template.arrayBuffer(), { month, kind, payer, preparedOn, ...extra, ...printAssets })
      } else {
        const build = kind === 'hoz' ? createHealthHoz2027 : createHealthPpz2027
        content = build({ month, insurerCode, payer, ...extra })
      }
      if (version !== draftVersion || !host.isConnected) return
      draftHost.innerHTML = `<h4>${esc(label)} · ${format.name} · připraveno ke kontrole</h4>
        <p>${sample ? 'Zkušební příloha s fiktivními údaji.' : esc(name)}</p>
        ${isPdf && kind === 'hoz' ? '<p class="muted">Vyplněný formulář HOZ otevřete ke kontrole v Adobe Acrobat Readeru.</p>' : ''}
        <div class="workbench-actions">
          <button class="switch" type="button" data-health-download>${isPdf && !sample ? 'Stáhnout PDF pro datovou schránku' : `Stáhnout ${extension.toUpperCase()}`}</button>
          ${sample ? '' : `<a class="switch" href="${format.portal}" target="_blank" rel="noopener noreferrer">Otevřít portál ${format.name}</a>`}
          ${sample || !format.dataBox ? '' : '<a class="switch" href="https://www.datovka.gov.cz/" target="_blank" rel="noopener noreferrer">Otevřít Datové schránky</a>'}
        </div>
        ${sample || !format.dataBox ? '' : `<p class="muted">Pro datovou zprávu použijte schránku <strong>${format.dataBox}</strong> a přiložte tento soubor ${extension.toUpperCase()}.</p>`}
        <a href="${format.source}" target="_blank" rel="noopener noreferrer">Pokyny pojišťovny</a>`
      draftHost.querySelector('[data-health-download]').onclick = () => download(name, content, isPdf ? 'application/pdf' : 'application/xml')
      draftHost.hidden = false
      draftHost.querySelector('button').focus()
    } catch (error) {
      if (version === draftVersion) errorHost.textContent = error.message
    }
  }
  const payment = document.createElement('button')
  payment.type = 'button'
  payment.className = 'switch'
  payment.textContent = 'Stáhnout podklad k platbě'
  ppz.append(payment)
  payment.onclick = () => {
    errorHost.textContent = ''
    try {
      if (blockedPpz) throw new Error('Doplňte chybějící uzávěrky a pojišťovny zaměstnanců.')
      const row = healthPaymentOverview2027({ month, insurerCode: selectedCode(),
        payerNumber: payerForm.elements.number.value.trim(), settlements: selectedRows() })
      const headers = ['Období', 'Pojišťovna', 'Číslo plátce', 'Datum splatnosti', 'Počet zaměstnanců', 'Vyměřovací základ Kč', 'Pojistné Kč']
      const values = [row.month, row.insurerCode, row.payerNumber, row.dueDate, row.employeeCount,
        row.assessmentBaseCzk.replace('.', ','), row.premiumCzk]
      download(`ZP_${row.insurerCode}_${row.month}_platba.csv`, '\ufeff' + headers.join(';') + '\r\n' + values.join(';') + '\r\n', 'text/csv')
    } catch (error) {
      errorHost.textContent = error.message
    }
  }
  ppz.onsubmit = (event) => {
    event.preventDefault()
    if (blockedPpz) return
    void prepare('ppz', { settlements: selectedRows(), type: ppz.elements.type.value })
  }
  hoz.onsubmit = (event) => {
    event.preventDefault()
    if (!hoz.elements.verified.checked) return
    void prepare('hoz', { events: [...events.querySelectorAll('[data-health-event]')].map((row) => {
      const result = Object.fromEntries([...row.querySelectorAll('[name]')].map((input) => [input.name, input.value.trim()]))
      result.insuranceNumber = result.insuranceNumber.replace('/', '').toUpperCase()
      return result
    }) })
  }
}

export function renderFilingPilot(host, entries) {
  const month = entries[0].settlement.month
  host.innerHTML = `<section class="worksheet-section"><div data-health-forms></div>
    <div class="workbench-actions"><button class="switch" data-jmhz>Stáhnout mzdové údaje pro JMHZ</button></div>
    <div class="workbench-actions"><button type="button" class="switch" data-accounting-sample>Ukázkové vyúčtování mezd v PDF</button></div>
    <div data-accounting-status role="status"></div>
    <p class="muted">Soubory obsahují fiktivní údaje pro kontrolu. Podklad JMHZ je přehled vypočtených hodnot pro sestavení hlášení.</p></section>`
  renderHealthForms(host.querySelector('[data-health-forms]'), { month, staff: [], settlements: entries, sample: true })
  host.querySelector('[data-accounting-sample]').onclick = () => downloadAccountingPayrollPdf2027(month,entries,true)
    .catch(error=>{host.querySelector('[data-accounting-status]').textContent=error.message})
  host.querySelector('[data-jmhz]').onclick = () => download('JMHZ_2027-01_vypocet.json',
    JSON.stringify(createJmhzCalculationData2027({ month, settlements: entries }), null, 2), 'application/json')
}

export async function renderCompanyFilings(host, { client, staff, contracts, month, registration }) {
  const saved = data(await client.from('payroll_settlements_2027')
    .select('employee_id,result,source_snapshot')
    .eq('period_month', month + '-01').not('published_at', 'is', null))
  const covered = new Set(saved.map((row) => row.employee_id))
  const missing = staff.filter((employee) => !covered.has(employee.id))
  if (!host.isConnected) return
  host.innerHTML = `<header class="person-heading"><div><h2>Povinnosti a podání</h2><p>Vydané výplaty ${saved.length} z ${staff.length} · období ${esc(month)}</p></div></header>
    <section class="worksheet-section">
      <h3>Přihlášky a odhlášky ČSSZ</h3>
      <p class="muted">Události se hledají v mzdových úvazcích. Stav v OLVENDU potvrďte podle evidence ČSSZ.</p>
      ${registration?.draftsAvailable ? '' : '<p class="error-text">Stav uložených návrhů se nepodařilo načíst.</p>'}
      <div data-cssz-queue></div>
    </section>
    <section class="worksheet-section">
      <h3>Měsíční hlášení JMHZ</h3>
      ${missing.length ? `<p class="muted">Výplata ještě není vydaná u ${missing.map(employee => esc(`${employee.name} ${employee.surname}`)).join(', ')}.</p>` : ''}
      <p class="muted">Mzdové částky vycházejí z vydaných výplat. Úplné podání zatím vyžaduje XML podklad.</p>
      <div class="workbench-actions"><button type="button" class="switch" data-real-jmhz ${saved.length && !missing.length ? '' : 'disabled'}>Stáhnout mzdová data pro JMHZ</button></div>
      <details>
        <summary>Připravené XML a opravná podání</summary>
        <div data-jmhz-panel></div>
      </details>
    </section>
    <section class="worksheet-section">
      <h3>Zdravotní pojišťovny</h3>
      <p class="muted">${saved.length && !missing.length ? 'Výsledky vydaných výplat jsou k dispozici pro přípravu měsíčních přehledů.' : 'Měsíční přehledy přebírají výsledky po vydání všech výplat.'}</p>
      <details>
        <summary>Přehledy pojistného a oznámení změn</summary>
        <div data-health-forms></div>
      </details>
    </section>
    <section class="worksheet-section">
      <h3>Vyúčtování mezd pro účetní</h3>
      <p class="muted">${saved.length && !missing.length ? 'Doklad zahrnuje všechny vydané výplaty za měsíc.' : 'PDF bude dostupné po uzavření výplat celého měsíce.'}</p>
      <div class="workbench-actions"><button type="button" class="switch primary" data-accounting-pdf ${saved.length && !missing.length ? '' : 'disabled'}>Stáhnout vyúčtování mezd v PDF</button></div>
      <div data-accounting-status role="status"></div>
    </section>
    <section class="worksheet-section">
      <details>
        <summary>Roční nastavení stravenkového paušálu</summary>
        <p>OLMIKA poskytuje 130 Kč za skutečně odpracovanou směnu delší než 5 hodin. Horní hranici stravného pro výpočet osvobození zadejte jednou podle účinné vyhlášky.</p>
        <form data-meal-rule class="workbench-actions">
          <label class="workbench-field">Horní hranice za cestu 5 až 12 hodin (Kč)<input type="number" name="upper" min="1" max="1000" required></label>
          <label class="workbench-field">Číslo předpisu ve Sbírce<input name="citation" placeholder="např. číslo/2026 Sb." required></label>
          <label class="workbench-field">Odkaz na e-Sbírku<input type="url" name="source" required></label>
          <label class="checkbox"><input type="checkbox" name="verified" required> Ověřil/a jsem rok a horní hranici ve vyhlášce.</label>
          <button type="submit" class="switch">Uložit roční pravidlo</button>
        </form>
        <div data-meal-rule-status role="status"></div>
      </details>
    </section>`
  renderCsszTasks(host.querySelector('[data-cssz-queue]'), {
    month, tasks: registration?.tasks || [], employees: registration?.employees || staff,
  })
  const idByContract = new Map(contracts.map((contract) => [contract.id, contract.jmhz_employment_id]))
  const settlements = saved.map((row) => ({
    employeeId: row.employee_id, insurerCode: row.source_snapshot.insurerCode, paymentMethod:row.source_snapshot.paymentMethod,
    settlement: row.result,
    registrationByContract: Object.fromEntries(row.result.details.map((contract) => [contract.id, idByContract.get(contract.id) || null])),
  }))
  renderHealthForms(host.querySelector('[data-health-forms]'), { month, staff, settlements, missing, cardGaps: staff.filter((employee) => !employee.insurerCode).length })
  const mealRuleForm=host.querySelector('[data-meal-rule]')
  const currentMealRule=await client.from('payroll_legislation_rules').select('parameters,authority_url,source_version')
    .eq('code','MEAL_TAX_LIMIT_2027').eq('valid_from','2027-01-01').eq('active',true).maybeSingle()
  if (currentMealRule.data) {
    mealRuleForm.elements.upper.value=currentMealRule.data.parameters.upper_domestic_meal_czk
    mealRuleForm.elements.citation.value=currentMealRule.data.source_version
    mealRuleForm.elements.source.value=currentMealRule.data.authority_url
  }
  mealRuleForm.onsubmit=async event=>{
    event.preventDefault()
    const {upper,citation,source,verified}=mealRuleForm.elements
    const status=host.querySelector('[data-meal-rule-status]')
    event.submitter.disabled=true
    try {
      const response=await client.functions.invoke('payroll-settlement-2027',{body:{action:'save_meal_rule',
        upperDomesticRate:Number(upper.value),citation:citation.value,source:source.value,verified:verified.checked}})
      if (response.error) {
        const payload=await response.error.context?.json?.().catch(()=>null)
        throw new Error(payload?.error || response.error.message)
      }
      status.textContent=`Uloženo. Osvobozený limit je ${money.format(response.data.limitCents/100)} za směnu. Zpracujte měsíc znovu.`
    } catch (error) {status.textContent=error.message}
    finally {event.submitter.disabled=false}
  }
  const accountingButton=host.querySelector('[data-accounting-pdf]')
  accountingButton.onclick=async()=>{
    accountingButton.disabled=true
    const status=host.querySelector('[data-accounting-status]')
    status.textContent=''
    try {
      const byId=new Map(staff.map(employee=>[employee.id,employee]))
      await downloadAccountingPayrollPdf2027(month,settlements.map(row=>{
        const employee=byId.get(row.employeeId)
        if (!employee) throw new Error('Některá vydaná výplata nemá odpovídající zaměstnaneckou kartu.')
        return {...row,employeeName:`${employee.surname} ${employee.name}`}
      }).sort((a,b)=>a.employeeName.localeCompare(b.employeeName,'cs')))
    } catch (error) {status.textContent=error.message}
    finally {accountingButton.disabled=false}
  }
  const calculation = saved.length && !missing.length ? createJmhzCalculationData2027({ month, settlements }) : null
  host.querySelector('[data-real-jmhz]').onclick = () => download(`JMHZ_${month}_vypocet.json`,
    JSON.stringify(calculation, null, 2), 'application/json')
  renderJmhzPanel(host.querySelector('[data-jmhz-panel]'), { month, calculation })
}
