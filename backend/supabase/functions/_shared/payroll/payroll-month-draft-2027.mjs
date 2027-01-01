import { allocateTaxableMeals2027, attendanceForPayroll2027, calculateMealAllowance2027, payrollMealFacts2027, regularSickReview2027 } from './payroll-allowances-2027.mjs'
import { contractsForPayrollMonth } from './payroll-2027.mjs'
import { limits2027, settlePayroll2027 } from './payroll-settlement-2027.mjs'

const holidays = new Set(['01-01','03-26','03-29','05-01','05-08','07-05','07-06','09-28','10-28','11-17','12-24','12-25','12-26'])
const paidAsWork = ['hpp','dpp','dpc']
const closedAttendance = record => ['closed','approved'].includes(record.status) && ['not_required','approved'].includes(record.approval_status)
const weekend = date => [0,6].includes(new Date(date + 'T12:00:00Z').getUTCDay())
const holiday = date => holidays.has(date.slice(5))
const cents = value => value == null ? null : Math.round(Number(value) * 100)
const clock = new Intl.DateTimeFormat('sv-SE', {dateStyle:'short',timeStyle:'short',timeZone:'Europe/Prague'})
const sourceKey = (kind,id,date) => `${kind}:${id}:${date}`
const sum = (rows, key) => rows.reduce((total,row) => total + (row[key] || 0), 0)

function daterange(from, to) {
  const values = []
  for (const date = new Date(from + 'T12:00:00Z'); date.toISOString().slice(0,10) <= to; date.setUTCDate(date.getUTCDate()+1)) {
    values.push(date.toISOString().slice(0,10))
  }
  return values
}

function regularDailyMinutes(contract) {
  const weekly = Number(contract.schedule_hours_per_week ?? contract.weekly_hours)
  if (contract.work_pattern !== 'regular' || Number(contract.schedule_days_per_week) !== 5 || !weekly) return 0
  return Math.round(weekly * 60 / 5)
}

function crossesNight(shift) {
  if (!shift.actual_start || !shift.actual_end) return false
  const start = clock.format(new Date(shift.actual_start))
  const end = clock.format(new Date(shift.actual_end))
  return start.slice(0,10) !== end.slice(0,10) || start.slice(-5) < '06:00' || end.slice(-5) > '22:00'
}

export function payrollMonthDraft2027({ month, to, profile, rawContracts, statements, legacy, earlier,
  routes, snapshots, attendance, absences, allocations, recurring, manualTime, plannedShifts = [], mealLimitCents = null, sickAttendance = attendance }) {
  const from = month + '-01'
  const monthNumber = Number(month.slice(5,7))
  const contracts = contractsForPayrollMonth(rawContracts, month)
  const issues = new Set()
  const notes = new Set()
  const sources = []
  const saved = new Map(allocations.map(row => [sourceKey(row.source_type,row.source_id,row.work_date),row]))
  const ordinary = contracts.filter(row => paidAsWork.includes(row.employment_kind))
  const operators = ordinary.filter(row => /\boper[aá]tor/i.test(row.job_title || ''))
  const [sole] = ordinary
  const regularHpp = ordinary.length === 1 && sole.employment_kind === 'hpp' && regularDailyMinutes(sole) ? sole : null
  const routeHpp = regularHpp?.pay_type === 'monthly' && operators.includes(regularHpp) ? regularHpp : null
  const attendanceContracts = ordinary.filter(row => !operators.includes(row) && row.attendance_tracking !== false)
  const routeAttendance = new Map()
  const dates = daterange(from,to)
  const contractName = row => row.job_title || row.employment_kind.toUpperCase()
  if (!contracts.length) issues.add('Na mzdové kartě chybí účinný úvazek.')
  if (contracts.some(c => !c.signed_on || c.record_state === 'draft')) issues.add('Chybí podepsaná nebo uzamčená smlouva.')
  if (contracts.some(c => !c.valid_from || c.changesInMonth || c.valid_from > from || (c.valid_to && c.valid_to < to))) {
    issues.add('Nástup, ukončení nebo změna úvazku uprostřed měsíce vyžaduje kontrolu.')
  }
  if (!profile?.data_verified_at || profile.tax_residency_code !== 'CZ' || profile.pension_recipient || !profile.health_insurer_code) {
    issues.add('Ověřte pojišťovnu, daňovou rezidenci a pojistný režim na mzdové kartě.')
  }
  if (profile?.health_insurance_minimum_exemption && !profile.health_insurance_exemption_reason?.trim()) {
    issues.add('Na kartě chybí důvod výjimky ze zdravotního minima.')
  }
  const covering = statements.filter(entry => (entry.valid_from_month ?? 1) <= monthNumber && (entry.valid_to_month ?? 12) >= monthNumber)
  const signed = covering.filter(entry => entry.status === 'signed' && entry.signed_at)
  const declaration = signed[0]
  if (signed.length > 1 || (!declaration && (legacy?.signed || covering.some(entry => ['prepared','sent_for_signature'].includes(entry.status)))) ||
      declaration?.other_employer_declaration || declaration?.student_credit || declaration?.ztp_p_credit ||
      declaration?.disability_credit_level || declaration?.payroll_tax_declaration_children?.some(child => child.claimed)) {
    issues.add('Ověřte podpis prohlášení k dani nebo další daňové slevy.')
  }

  for (let index = 1; index < monthNumber; index++) {
    const priorMonth = `2027-${String(index).padStart(2,'0')}`
    if (contractsForPayrollMonth(rawContracts, priorMonth).some(row => row.signed_on && row.record_state !== 'draft')
        && !earlier.some(entry => entry.period_month === priorMonth + '-01')) {
      issues.add('Chybí dříve uzavřené období pro roční součty.')
    }
  }

  function addSource(kind,id,date,minutes,candidates,includePlan = false) {
    const key = sourceKey(kind,id,date)
    const previous = saved.get(key)
    saved.delete(key)
    const planIds = new Set((includePlan && !previous ? plannedShifts : [])
      .filter(row => row.plan_date === date && row.contract_id
        && (kind === 'route' ? row.shift_type === 'operator'
          : ['technician_workshop', 'technician_field', 'manager_office', 'manager_field'].includes(row.shift_type)))
      .map(row => row.contract_id))
    const [plannedId] = planIds
    const planned = planIds.size === 1 && candidates.find(row => row.id === plannedId
      && row.valid_from <= date && (!row.valid_to || row.valid_to >= date))
    const contract = previous ? candidates.find(row => row.id === previous.contract_id)
      : planned || (!planIds.size && candidates.length === 1 ? candidates[0] : null)
    if (!contract) {
      issues.add(`${date} · ${{route:'Trasu',attendance:'Docházku',vacation:'Dovolenou'}[kind]} přiřaďte ke konkrétnímu úvazku.`)
      return
    }
    if (!Number.isSafeInteger(minutes) || minutes < 1 || (previous && previous.assigned_minutes !== minutes)) {
      issues.add(`${date} · Čas na dokladu chybí nebo se po přiřazení změnil.`)
      return
    }
    sources.push({ source_type:kind,source_id:id,work_date:date,contract_id:contract.id,assigned_minutes:minutes,
      ...(planned ? { assignment_source: 'published_shift' } : {}) })
  }
  let sickReview = null
  try {
    sickReview = regularSickReview2027(month,contracts,absences,sickAttendance)
  } catch (error) {
    issues.add(error.message)
  }
  if (sickReview) {
    const quarterStart=(Math.floor((monthNumber-1)/3)*3)+1
    const earlierInQuarter=earlier.filter(entry=>Number(entry.period_month.slice(5,7))>=quarterStart)
    const previous=earlierInQuarter.toReversed().flatMap(entry=>entry.result.details || [])
      .find(row=>row.id===sickReview.contractId && row.sickMinutes>0 && row.sickAverageHourlyCents>0)
    if (previous) sickReview.averageHourlyCents=previous.sickAverageHourlyCents
    issues.add('Potvrďte období pracovní neschopnosti a případný průměrný výdělek pro náhradu.')
  }
  const routeDates = new Set(routes.map(route => route.planning_date))
  const completedRouteDates = new Set()
  for (const route of routes) {
    const frozen = snapshots.find(row => row.route_id === route.id && row.work_date === route.planning_date)
    if (route.execution_status !== 'done' || !frozen?.frozen_at) {
      issues.add(`${route.planning_date} · Trasa nemá dokončený a uložený plán.`)
      continue
    }
    completedRouteDates.add(route.planning_date)
    addSource('route',route.id,route.planning_date,frozen.planned_minutes,operators,true)
  }
  for (const day of attendance) {
    const shift = attendanceForPayroll2027(day)
    if (shift.day_type==='business_trip' || (shift.day_type==='sick' && !sickReview)) issues.add(`${shift.attendance_date} · Ověřte překážku nebo pracovní cestu.`)
    if (shift.day_type !== 'work') continue
    if (crossesNight(shift)) issues.add(`${shift.attendance_date} · Ověřte čas a příplatek za noční práci.`)
    if (routeDates.has(shift.attendance_date) && !shift.hpp_started_at) {
      if (routeHpp && closedAttendance(shift) && shift.actual_start && shift.actual_end) {
        routeAttendance.set(shift.attendance_date,shift.payable_minutes)
      }
      continue
    }
    if (!closedAttendance(shift)) {
      issues.add(`${shift.attendance_date} · Docházka čeká na uzavření nebo schválení.`)
      continue
    }
    if (shift.hpp_started_at && shift.hpp_payable_minutes == null) {
      issues.add(`${shift.attendance_date} · Ověřte návrat, konec práce a přestávky na HPP.`)
      continue
    }
    if (shift.payable_minutes > 0) {
      const candidates = shift.hpp_started_at ? attendanceContracts.filter(row => row.id === shift.hpp_contract_id) : attendanceContracts
      addSource('attendance',shift.id,shift.attendance_date,shift.payable_minutes,candidates,!shift.hpp_started_at)
    }
  }

  if (routeHpp) {
    for (const date of completedRouteDates) {
      if (!routeAttendance.has(date)) issues.add(`${date} · Trasa je dokončená, ověřte evidenci skutečné směny na HPP.`)
    }
  }

  for (const absence of absences) {
    if (absence.request_type==='sick' && absence.status==='approved' && sickReview) continue
    if (absence.status !== 'approved' || absence.request_type !== 'vacation') {
      issues.add(`${absence.date_from} · Nepřítomnost vyžaduje kontrolu.`)
      continue
    }
    for (const date of dates.filter(value => value >= absence.date_from && value <= absence.date_to)) {
      const explicit = saved.get(sourceKey('vacation',absence.id,date))
      const daily = regularHpp ? regularDailyMinutes(regularHpp) : 0
      if (!explicit && daily && (weekend(date) || holiday(date))) continue
      const interval = (time) => Number(time.slice(0,2)) * 60 + Number(time.slice(3,5))
      const partial = absence.start_time && absence.end_time && absence.date_from === absence.date_to
        ? interval(absence.end_time) - interval(absence.start_time) : null
      const length = explicit ? explicit.assigned_minutes : partial ? Math.min(partial,daily || partial) : daily
      if (!length || (partial && length > partial)) {
        issues.add(`${date} · Doplňte počet hodin dovolené podle směny.`)
        continue
      }
      if (routeHpp && daily && length >= daily && routeDates.has(date)) {
        issues.add(`${date} · Přidělená trasa koliduje s celodenní dovolenou na HPP.`)
      }
      addSource('vacation',absence.id,date,length,ordinary)
    }
  }

  if (saved.size) issues.add('Některá ruční přiřazení už neodpovídají aktuálním podkladům.')
  if (manualTime.length) issues.add('V kartě jsou samostatně evidované hodiny. Prověřte je proti docházce a plánu.')
  const grouped = new Map()
  for (const row of sources) {
    const key = `${row.contract_id}:${row.work_date}`
    const daily = grouped.get(key) || []
    daily.push(row)
    grouped.set(key,daily)
    if (row.source_type !== 'vacation' && (weekend(row.work_date) || holiday(row.work_date))) {
      issues.add(`${row.work_date} · Ověřte příplatek za práci o víkendu nebo ve svátek.`)
    }
    if (daily.filter(entry => entry.source_type === 'vacation').length > 1) issues.add(`${row.work_date} · Žádosti o dovolenou se překrývají.`)
  }
  const rows = contracts.map(contract => {
    const current = sources.filter(row => row.contract_id === contract.id)
    const vacationMinutes = sum(current.filter(row => row.source_type === 'vacation'),'assigned_minutes')
    const kind = contract.employment_kind
    const monthlyHpp = kind === 'hpp' && contract.pay_type === 'monthly'
    const daily = regularDailyMinutes(contract)
    const shiftCredits = new Map()
    if (contract.id === routeHpp?.id) {
      for (const [date, minutes] of routeAttendance) {
        if (weekend(date) || holiday(date)) continue
        const workday = grouped.get(`${contract.id}:${date}`) || []
        if (!workday.some(row => row.source_type === 'route')) continue
        const planned = sum(workday.filter(row => row.source_type === 'route'),'assigned_minutes')
        const leave = sum(workday.filter(row => row.source_type === 'vacation'),'assigned_minutes')
        if (minutes + leave !== daily || planned + leave > daily) {
          issues.add(`${date} · Ověřte rozdíl mezi plánem trasy, skutečnou směnou a fondem HPP.`)
        } else {
          // A verified full shift contributes its agreed hours. Keep the route estimate as evidence.
          shiftCredits.set(date, daily - leave - planned)
        }
      }
    }
    const paidWorkMinutes = sum(current.filter(row => row.source_type !== 'vacation'),'assigned_minutes') +
      [...shiftCredits.values()].reduce((total,minutes) => total + minutes,0)
    const scheduledMinutes = monthlyHpp ? dates.filter(date => !weekend(date)).length * daily : 0
    const sickness = sickReview?.contractId===contract.id ? sickReview.days : []
    const paidHolidayMinutes = monthlyHpp ? dates.filter(date => !weekend(date) && holiday(date) && !sickness.some(day=>day.date===date)).length * daily : 0
    if (monthlyHpp && (!daily || dates.some(date => !weekend(date) && !holiday(date) && !sickness.some(day=>day.date===date) &&
        sum(grouped.get(`${contract.id}:${date}`) || [],'assigned_minutes') + (shiftCredits.get(date) || 0) !== daily))) {
      issues.add(`${contractName(contract)} · Denní docházka nebo rozvrh neodpovídá měsíčnímu fondu.`)
    }
    if (vacationMinutes) issues.add(`${contractName(contract)} · Pro náhradu dovolené doplňte ověřený průměrný nebo pravděpodobný výdělek.`)
    const additionalEarnings = recurring.filter(item => item.contract_id === contract.id && item.component_type === 'earning'
      && item.calculation_type === 'fixed' && item.taxable && item.social_insurance && item.health_insurance
      && (!item.valid_from || item.valid_from <= from) && (!item.valid_to || item.valid_to >= to) && cents(item.amount) > 0)
      .map(item => ({ label:item.title, amountCents:cents(item.amount), recurringId:item.id }))
    const monthlyAmountEarned = ['dpp','dpc'].includes(kind) && contract.pay_type === 'monthly' ? paidWorkMinutes > 0 : undefined
    if (contract.pay_type === 'hourly' && !paidWorkMinutes && !vacationMinutes) issues.add(`${contractName(contract)} · Ověřte nulové odpracované hodiny.`)
    if (monthlyAmountEarned != null && !paidWorkMinutes) issues.add(`${contractName(contract)} · U měsíční dohody chybí vykázané hodiny nebo potvrzení nulové odměny.`)
    const rateCents = cents(contract.base_amount)
    if (monthlyAmountEarned && rateCents * 60 < paidWorkMinutes * limits2027.minimumHourlyCents) {
      issues.add(`${contractName(contract)} · Měsíční odměna vzhledem k hodinám vyžaduje kontrolu minimální mzdy.`)
    }
    if (monthlyHpp && daily && rateCents * 480 < daily * limits2027.minimumMonthlyCents) {
      issues.add(`${contractName(contract)} · Ověřte mzdu vůči minimální mzdě pro sjednaný úvazek.`)
    }
    if (monthlyAmountEarned) notes.add(`${contractName(contract)} · Ověřte splnění podmínek sjednané měsíční odměny.`)
    if (current.some(row => row.source_type === 'route')) notes.add('Ověřte nároky podle evidence odpracované doby, zejména příplatky a odchylky od plánu.')
    return {
      id:contract.id,title:contract.job_title,kind,payType:contract.pay_type,rateCents,
      socialSmallScale:contract.small_scale_employment,paidWorkMinutes,vacationMinutes,scheduledMinutes,paidHolidayMinutes,
      holidayInMonthlyWage:monthlyHpp,monthlyAmountEarned,additionalEarnings,
      source:current.some(row => row.source_type === 'route') ? 'route' : 'attendance',
    }
  })
  const applied = new Set(rows.flatMap(row => row.additionalEarnings.map(item => item.recurringId)))
  if (recurring.some(item => cents(item.amount) > 0 && !applied.has(item.id))) issues.add('Další opakované složky nebo srážky na kartě vyžadují kontrolu.')
  const previousDpp = earlier.flatMap(entry => entry.result.details || []).filter(row => row.kind === 'dpp')
  if (sum(previousDpp,'paidWorkMinutes') + sum(rows.filter(row => row.kind === 'dpp'),'paidWorkMinutes') > 18_000) {
    issues.add('U DPP prověřte roční limit 300 hodin podle odpracované doby.')
  }

  const healthMinimumCents = profile?.health_insurance_minimum_exemption ? 0 : limits2027.healthMinimumCents
  const socialBaseYearToDateCents = earlier.reduce((total,entry) => total + entry.result.socialBaseCents,0)
  const {meal,mealAllocations} = payrollMealFacts2027(attendance,sources,contracts)
  if (meal.missing.length) issues.add('U některých směn chybí čas skutečného začátku a konce pro stravenkový paušál.')
  if (meal.shifts.some(shift=>!shift.travel && mealAllocations.some(row=>row.work_date===shift.date && row.source_type==='route'))) issues.add('U tras zkontrolujte nárok na stravné z pracovní cesty pro výpočet stravenkového paušálu.')
  let mealAllowance = null
  try {
    mealAllowance = calculateMealAllowance2027(meal.shifts,mealAllocations,mealLimitCents)
  } catch (error) {
    issues.add(error.message)
  }
  if (meal.shifts.length) notes.add('Ověřte souběh příspěvku na stravování a nároku na stravné z pracovní cesty.')
  let result = null
  if (!issues.size) {
    try {
      result = settlePayroll2027({ month, contracts:allocateTaxableMeals2027(rows,mealAllowance), healthMinimumCents,socialBaseYearToDateCents,mealAllowance,
        tax:{declarationSigned:Boolean(declaration),taxpayerCredit:declaration?.taxpayer_credit === true} })
    } catch (error) {
      issues.add(error.message)
    }
  }
  return { issues:[...issues],notes:[...notes],sources,rows,result,healthMinimumCents,socialBaseYearToDateCents,meal,mealLimitCents,sickReview,
    taxDeclarationId:declaration?.id || null,insurerCode:profile?.health_insurer_code || null }
}
