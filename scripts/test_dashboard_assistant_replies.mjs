import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dailyOperationsQuestions, interpretDashboardReply as interpret } from '../dashboard-assistant.mjs'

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
