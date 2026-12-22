import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calculateMonthlyTaxAdvance2027 as calculate, contractsForPayrollMonth, employeesForPayrollMonth } from '../payroll-2027.mjs'

const income = (kind, czk) => ({ kind, taxableCents: Math.round(czk * 100) })
const run = (earnings, settings = {}) => calculate({ month: '2027-01', declarationSigned: false, earnings, ...settings })

test('při prohlášení sčítá HPP, DPP i odměnu jednatele a přizná slevu jednou', () => {
  const result = run([income('hpp', 31_000), income('dpp', 12_499), income('executive', 3_000)],
    { declarationSigned: true, taxpayerCredit: true })
  assert.equal(result.regularBaseCzk, 46_500)
  assert.equal(result.regularAdvanceBeforeCreditCzk, 6_975)
  assert.equal(result.totalAdvanceCzk, 4_405)
  assert.equal(result.separateDppBaseCzk, 0)
})

test('bez prohlášení sčítá odměny více DPP a rozlišuje hraniční korunu', () => {
  const below = run([income('dpp', 10_000), income('dpp', 2_499), income('hpp', 31_000)])
  assert.equal(below.separateDppAdvanceCzk, 1_875)
  assert.equal(below.regularBaseCzk, 31_000)
  assert.equal(run([income('dpp', 7_000), income('dpp', 5_500)]).regularBaseCzk, 12_500)
})

test('rozlišuje samostatné základy a zaokrouhluje každý nahoru', () => {
  const result = run([income('dpp', 6.01), income('executive', 6.01)])
  assert.equal(result.separateDppBaseCzk, 7)
  assert.equal(result.separateOtherBaseCzk, 7)
  assert.equal(result.totalAdvanceCzk, 4)
  assert.equal(run([income('executive', 4_999)]).separateOtherAdvanceCzk, 750)
  assert.equal(run([income('executive', 5_000)]).regularBaseCzk, 5_000)
})

test('vyšší sazba se uplatní jen nad hranici 154 989 Kč', () => {
  assert.equal(run([income('hpp', 155_000)]).totalAdvanceCzk, 23_251)
})

test('odmítne neúplný kontext, cizí rok a záporné příjmy', () => {
  assert.throws(() => run([income('dpp', 1)], { month: '2026-12' }), RangeError)
  assert.throws(() => run([income('dpp', 1)], { declarationSigned: null }), TypeError)
  assert.throws(() => run([income('dpp', 1)], { taxpayerCredit: true }), TypeError)
  assert.throws(() => run([income('dpp', -1)]), RangeError)
})

const contract = (id, kind, from, extra = {}) => ({ id, employment_kind: kind, valid_from: from, ...extra })

test('v prosinci použije původní verzi, v lednu dodatek a souběžnou DPP', () => {
  const records = [
    contract('hpp-1', 'hpp', '2024-01-01', { version_group_id: 'hpp', record_state: 'superseded' }),
    contract('hpp-2', 'hpp', '2027-01-01', { version_group_id: 'hpp', record_state: 'draft' }),
    contract('dpp', 'dpp', '2027-01-01'),
    contract('ended', 'dpp', '2026-02-01', { valid_to: '2026-11-30' }),
  ]
  assert.deepEqual(contractsForPayrollMonth(records, '2026-12').map(({ id }) => id), ['hpp-1'])
  assert.deepEqual(contractsForPayrollMonth(records, '2027-01').map(({ id }) => id), ['hpp-2', 'dpp'])
})

test('označí změnu sazby uprostřed období, první nástup ponechá samostatný', () => {
  const result = contractsForPayrollMonth([
    contract('hpp-1', 'hpp', '2024-01-01', { version_group_id: 'hpp' }),
    contract('hpp-2', 'hpp', '2027-01-15', { version_group_id: 'hpp' }),
    contract('dpp', 'dpp', '2027-01-18'),
  ], '2027-01')
  assert.deepEqual(result.map(({ changesInMonth }) => changesInMonth), [true, false])
})

test('lednový seznam vynechává neaktivní karty bez doloženého vztahu k měsíci', () => {
  const employees = [
    { id: 'template', active: false },
    { id: 'former', active: false, employment_end_date: '2026-12-31' },
    { id: 'resignation', active: false, employment_end_date: '2027-01-21' },
    { id: 'new', active: true },
    { id: 'february', active: true, employment_start_date: '2027-02-01' },
    { id: 'january', active: false },
  ]
  const contracts = contractsForPayrollMonth([
    { employee_id: 'template', id: 'draft', record_state: 'draft' },
    { employee_id: 'former', id: 'terminated', record_state: 'locked', valid_to: '2026-12-31' },
    { employee_id: 'january', id: 'valid', record_state: 'locked', valid_from: '2027-01-01' },
  ], '2027-01')
  assert.deepEqual(employeesForPayrollMonth(employees, contracts, '2027-01-01', '2027-01-31').map(person => person.id),
    ['resignation', 'new', 'january'])
})
