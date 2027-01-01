import assert from 'node:assert/strict'
import { test } from 'node:test'
import { approvedVacationOn, assignableShiftContract, czechHolidays, effectiveShiftContractVersions, shiftPlanBalance, shiftPlanHppBalances, shiftPlanScope } from '../shift-planning-hours.mjs'

import { contractsForPayrollMonth } from '../payroll-2027.mjs'

const regularHpp = {
  employment_kind: 'hpp', work_pattern: 'regular', schedule_days_per_week: 5,
  schedule_hours_per_week: 40, valid_from: '2026-01-01',
}
const employee = { contracted_weekly_hours: 30 }
const holidays = czechHolidays(2027)
const work = { shift_type: 'operator', status: 'published', planned_start: '06:00', planned_end: '14:00', planned_minutes: 480 }

function januaryPlan({ overrides = {}, requests = [] } = {}) {
  return Array.from({ length: 31 }, (_, index) => {
    const iso = `2027-01-${String(index + 1).padStart(2, '0')}`
    const isWeekend = [0, 6].includes(new Date(iso).getUTCDay())
    const isHoliday = holidays.has(iso)
    return {
      day: { iso, isWeekend, isHoliday },
      vacations: approvedVacationOn(requests, iso),
      assignment: iso in overrides ? overrides[iso] : isWeekend || isHoliday ? null : work,
    }
  })
}

test('lednový fond 168 hodin pokryje 160 hodin směn a automatický svátek', () => {
  const scope = shiftPlanScope(employee, [regularHpp])
  assert.equal(scope.weeklyHours, 40)
  assert.deepEqual(shiftPlanBalance(scope, januaryPlan()), {
    plannedMinutes: 9600, targetMinutes: 10080, holidayMinutes: 480,
    vacationMinutes: 0, accountedMinutes: 10080, diffMinutes: 0,
  })
})

test('schválené volno se započte jednou, včetně souběhu se svátkem a ručním plánem', () => {
  const scope = shiftPlanScope(employee, [regularHpp])
  const plan = januaryPlan({
    overrides: { '2027-01-04': { shift_type: 'vacation' } },
    requests: [{ date_from: '2027-01-01', date_to: '2027-01-04' }],
  })
  const balance = shiftPlanBalance(scope, plan)
  assert.equal(balance.plannedMinutes, 9120)
  assert.equal(balance.vacationMinutes, 480)
  assert.equal(balance.holidayMinutes, 480)
  assert.equal(balance.diffMinutes, 0)
})

test('část dne na dovolené se s prací nepřekrývá dvakrát a skutečná mezera zůstane vidět', () => {
  const scope = shiftPlanScope(employee, [regularHpp])
  const requests = [
    { date_from: '2027-01-04', date_to: '2027-01-04', start_time: '06:00', end_time: '08:00' },
    { date_from: '2027-01-04', date_to: '2027-01-04', start_time: '07:00', end_time: '09:00' },
  ]
  const covered = shiftPlanBalance(scope, januaryPlan({ requests }))
  assert.equal(covered.vacationMinutes, 180)
  assert.equal(covered.plannedMinutes, 9420)
  assert.equal(covered.diffMinutes, 0)

  const missing = shiftPlanBalance(scope, januaryPlan({
    requests, overrides: { '2027-01-04': null, '2027-01-05': { ...work, status: 'cancelled' } },
  }))
  assert.equal(missing.diffMinutes, -780)
})

test('ručně plánovaná práce ve svátek se započítá jen jednou, víkendový svátek nepřidá hodiny', () => {
  const plan = januaryPlan({ overrides: { '2027-01-01': work } })
  const balance = shiftPlanBalance(shiftPlanScope(employee, [regularHpp]), plan)
  assert.equal(balance.holidayMinutes, 0)
  assert.equal(balance.plannedMinutes, 10080)
  assert.equal(balance.diffMinutes, 0)
  assert(holidays.has('2027-03-26') && holidays.has('2027-03-29'))
  assert(czechHolidays(2028).has('2028-04-14') && czechHolidays(2028).has('2028-04-17'))
  const weekendHoliday = [{ day: { iso: '2027-05-01', isWeekend: true, isHoliday: true }, vacations: [] }]
  assert.equal(shiftPlanBalance(shiftPlanScope(employee, [regularHpp]), weekendHoliday).holidayMinutes, 0)
})

test('pro dohodu, nepravidelný rozvrh a víc úvazků se neodvozuje pevný fond po–pá', () => {
  const dpp = { ...regularHpp, employment_kind: 'dpp', schedule_hours_per_week: 6.25, schedule_days_per_week: 1 }
  const irregular = { ...regularHpp, work_pattern: 'irregular' }
  for (const contracts of [[dpp], [regularHpp, dpp], [irregular], [{ ...regularHpp, changesInMonth: true }]]) {
    const balance = shiftPlanBalance(shiftPlanScope(employee, contracts), januaryPlan())
    assert.equal(balance.plannedMinutes, 9600)
    assert.equal(balance.targetMinutes, null)
    assert.equal(balance.diffMinutes, null)
  }
  assert.equal(shiftPlanScope(employee, [regularHpp, { employment_kind: 'executive' }]).source, 'contract')
  assert.equal(shiftPlanScope(employee, [], true).source, 'no-fund')
  assert.equal(shiftPlanScope(employee, []).dailyMinutes, 360)
})

test('fond pokrývá pouze dny v platnosti úvazku', () => {
  const contract = { ...regularHpp, valid_from: '2027-01-04', valid_to: '2027-01-08' }
  const balance = shiftPlanBalance(shiftPlanScope(employee, [contract]), januaryPlan())
  assert.equal(balance.targetMinutes, 2400)
  assert.equal(balance.plannedMinutes, 2400)
  assert.equal(balance.holidayMinutes, 0)
})

test('směna při souběhu vyžaduje volbu platného úvazku této osoby', () => {
  const hpp = { ...regularHpp, id: 'hpp', employee_id: 'a', record_state: 'locked', version_no: 1 }
  const dpp = { ...hpp, id: 'dpp', employment_kind: 'dpp', valid_from: '2027-01-04' }
  const visitor = { ...dpp, id: 'visitor', employee_id: 'b' }
  const contracts = [hpp, dpp, visitor]
  const before = { employeeId: 'a', iso: '2027-01-01', shiftType: 'operator' }
  const after = { ...before, iso: '2027-01-04' }
  assert.equal(assignableShiftContract(contracts, before), 'hpp')
  assert.throws(() => assignableShiftContract(contracts, after), /více úvazků/)
  assert.equal(assignableShiftContract(contracts, { ...after, requestedId: 'dpp' }), 'dpp')
  assert.throws(() => assignableShiftContract(contracts, { ...after, requestedId: 'visitor' }), /neplatí/)
  assert.equal(assignableShiftContract(contracts, { ...after, shiftType: 'vacation', requestedId: 'dpp' }), null)
})

test('při kopírování se dohledá verze skupiny účinná v cílový den', () => {
  const previous = { ...regularHpp, id: 'previous', employee_id: 'a', record_state: 'superseded',
    version_group_id: 'group', version_no: 1 }
  const current = { ...previous, id: 'current', record_state: 'locked', version_no: 2,
    valid_from: '2027-01-15', valid_to: '2027-01-29' }
  const after = { employeeId: 'a', iso: '2027-01-20', shiftType: 'operator', requestedId: 'previous' }
  assert.equal(assignableShiftContract([previous, current], after), 'current')
  assert.throws(() => assignableShiftContract([previous, current], { ...after, iso: '2027-01-30' }), /neplatí/)
  assert.equal(assignableShiftContract([], { ...after, preserveId: 'previous' }), 'previous')
})

test('při souběhu se ukáže zbývající fond HPP i se svátkem, bez směn DPP a nejasných směn', () => {
  const person = { ...employee, id: 'a' }
  const hpp = { ...regularHpp, id: 'hpp', employee_id: person.id, record_state: 'locked', version_group_id: 'employment' }
  const previous = { ...hpp, id: 'hpp-old', record_state: 'superseded', valid_to: '2026-12-31' }
  const current = { ...hpp, valid_from: '2027-01-01' }
  const dpp = { ...current, id: 'dpp', version_group_id: 'agreement', employment_kind: 'dpp' }
  const relationships = [current, dpp]
  const versions = [previous, ...relationships]
  const plan = januaryPlan({
    overrides: { '2027-01-25': { ...work, contract_id: dpp.id }, '2027-01-27': work },
  }).map(entry => ({
    ...entry,
    assignment: entry.assignment !== work || entry.day.iso === '2027-01-27' ? entry.assignment
      : entry.day.iso <= '2027-01-22' ? { ...work, contract_id: previous.id } : null,
  }))
  const [balance] = shiftPlanHppBalances(person, relationships, versions, plan)
  assert.equal(balance.contract.id, current.id)
  assert.equal(balance.targetMinutes, 168 * 60)
  assert.equal(balance.plannedMinutes, 120 * 60)
  assert.equal(balance.holidayMinutes, 8 * 60)
  assert.equal(balance.diffMinutes, -40 * 60)
})

test('jediný HPP převezme historické směny bez úvazku i schválenou dovolenou', () => {
  const person = { ...employee, id: 'a' }
  const hpp = { ...regularHpp, id: 'hpp', employee_id: person.id, record_state: 'locked' }
  const plan = januaryPlan({
    requests: [{ date_from: '2027-01-01', date_to: '2027-01-04' }],
    overrides: { '2027-01-04': { shift_type: 'vacation' } },
  })
  const [balance] = shiftPlanHppBalances(person, [hpp], [hpp], plan)
  assert.equal(balance.plannedMinutes, 152 * 60)
  assert.equal(balance.holidayMinutes, 8 * 60)
  assert.equal(balance.vacationMinutes, 8 * 60)
  assert.equal(balance.diffMinutes, 0)
})

test('dvě HPP vedou vlastní fond a stejnou dovolenou si nepřipíšou oba', () => {
  const person = { ...employee, id: 'a' }
  const primary = { ...regularHpp, id: 'hpp', employee_id: person.id, record_state: 'locked' }
  const secondary = { ...primary, id: 'other-hpp', schedule_hours_per_week: 10 }
  const relationships = [primary, secondary]
  const plan = januaryPlan({
    overrides: { '2027-01-04': { ...work, contract_id: primary.id }, '2027-01-05': { ...work, contract_id: secondary.id } },
    requests: [{ date_from: '2027-01-06', date_to: '2027-01-06' }],
  })
  const balances = shiftPlanHppBalances(person, relationships, relationships, plan)
  assert.deepEqual(balances.map(balance => balance.targetMinutes / 60), [168, 42])
  assert.deepEqual(balances.map(balance => balance.plannedMinutes / 60), [8, 8])
  assert(balances.every(balance => balance.vacationNeedsContract && balance.vacationMinutes === 0))
})

test('přehled a výběr směny vynechají stažený dodatek, původní historie je dál platná', () => {
  const old = {
    employee_id: 'a', id: 'old', version_group_id: 'group', version_no: 1,
    employment_kind: 'dpp', valid_from: '2025-09-01', record_state: 'superseded', current_version: false,
  }
  const current = {
    ...old, id: 'current', version_no: 2, valid_from: '2026-01-01', record_state: 'locked', current_version: true,
  }
  const withdrawn = { ...old, id: 'withdrawn', version_no: 3, valid_from: '2027-01-01' }
  const versions = [old, current, withdrawn]
  assert.deepEqual(contractsForPayrollMonth(effectiveShiftContractVersions(versions), '2027-01').map(row => row.id), ['current'])
  assert.deepEqual(contractsForPayrollMonth(effectiveShiftContractVersions(versions), '2025-12').map(row => row.id), ['old'])
  assert.equal(assignableShiftContract(versions, { employeeId: 'a', iso: '2027-01-04', shiftType: 'operator' }), 'current')
  assert.equal(assignableShiftContract(versions, { employeeId: 'a', iso: '2025-12-01', shiftType: 'operator' }), 'old')
})
