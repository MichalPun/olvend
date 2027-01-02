import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dailyOperationsQuestions, operationalMonitorQuestions, pendingAssistantCount, interpretDashboardReply as interpret } from '../dashboard-assistant.mjs'

const saturday = Date.parse('2027-01-02T12:00:00Z')

test('questions about a future day do not schedule a reminder', () => {
  assert.deepEqual(interpret('Která auta ještě chybí?', saturday), { type: 'details', vehiclesOnly: true, area: 'Sklad' })
  assert.equal(interpret('Kolik toho zbývá v pondělí?', saturday).type, 'details')
  assert.equal(interpret('Neodkládej', saturday).type, 'help')
  assert.equal(interpret('Hotovo', saturday).type, 'check')
})

test('reminders accept Czech weekdays, Prague time and a follow-up delay', () => {
  assert.equal(interpret('Připomeň mi to', saturday).type, 'when')
  assert.equal(interpret('Připomeň mi to v pondělí', saturday).until, Date.parse('2027-01-04T07:00:00Z'))
  assert.equal(interpret('Připomeň mi to v pondělí v 10:30', saturday).until, Date.parse('2027-01-04T09:30:00Z'))
  assert.equal(interpret('za 2 hodiny', saturday, true).until, saturday + 7_200_000)
  const summer = Date.parse('2027-07-01T22:30:00Z')
  assert.equal(interpret('Připomeň to zítra', summer).until, Date.parse('2027-07-03T06:00:00Z'))
})

test('daily problems appear alongside inventory and typed questions target their own area', () => {
  const questions = dailyOperationsQuestions({
    service: [{ id: 1, title: 'Kritický servis', critical: true, due: false, unassigned: true }],
    routes: [{ id: 2, title: 'Denní trasa', planning_date: '2027-01-02', late: false }],
    vehicle_logs: [{ id: 3, plate: 'TEST', log_date: '2027-01-02' }],
  })
  assert.deepEqual(questions.map(({ area, priority }) => [area, priority]), [
    ['Servis', 0], ['Trasy', 1], ['Vozidla', 2],
  ])
  assert.equal(interpret('Které trasy nemají operátora?', saturday).area, 'Trasy')
  assert.equal(interpret('Které servisní zásahy čekají?', saturday).area, 'Servis')
})

test('monitoring accounts for coverage, exceptions and review links', () => {
  const cases = operationalMonitorQuestions({
    attendance: [{ id: 1, reason: 'unclosed', employee_name: 'Test', attendance_date: '2027-01-01' }],
    fuel: [{ id: 2, limit_l: 9, consumption: 11, km: 250, segments: 2, last_on: '2027-01-01' }],
    sales_day: '2027-01-01',
    sales_coverage: { needs_review: true, with_sales: 2, comparable: 10, observed: 200, expected: 1200 },
    sales_drops: [{ id: 3, name: 'Testovací automat', days: 5, normal: 500, amount: 0, drop_pct: 100 }],
  })
  assert.deepEqual(cases.map(item => item.area), ['Docházka', 'Vozidla', 'Prodeje', 'Prodeje'])
  assert.equal(cases[3].href, 'report-telemetry.html?report=sales-machine&machine=3&date=2027-01-01')
  assert.equal(interpret('Které směny zůstaly otevřené?', saturday).area, 'Docházka')
  assert.equal(interpret('Které automaty prodávají méně?', saturday).area, 'Prodeje')
  assert.equal(interpret('Která auta mají výkyv spotřeby?', saturday).area, 'Vozidla')
})

test('personal badge counts items inside each group and waits for deferred issues to return', () => {
  const cases = [{ key: 'inventory', weight: 6 }, { key: 'bank', weight: 8 }, { key: 'fuel' }]
  const deferred = new Map([['bank', saturday + 1000]])
  assert.equal(pendingAssistantCount(cases, deferred, saturday), 7)
  assert.equal(pendingAssistantCount(cases, deferred, saturday + 1000), 15)
})
