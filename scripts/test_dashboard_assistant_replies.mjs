import assert from 'node:assert/strict'
import { test } from 'node:test'
import { interpretDashboardReply as interpret } from '../dashboard-assistant.mjs'

const saturday = Date.parse('2027-01-02T12:00:00Z')

test('questions about a future day do not schedule a reminder', () => {
  assert.deepEqual(interpret('Která auta ještě chybí?', saturday), { type: 'details', vehiclesOnly: true })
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
