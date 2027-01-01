import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

const sourcePath = process.env.OLVEND_LIABILITIES_MODULE
const source = await readFile(sourcePath || new URL('../liabilities.js', import.meta.url), 'utf8')
const firstDeclaration = source.indexOf('const $=')
const startup = source.indexOf("\ndocument.querySelectorAll('[data-tab]').forEach(btn=>")
assert.ok(firstDeclaration >= 0 && startup > firstDeclaration)

const format = (amount, currency = 'CZK') => new Intl.NumberFormat('cs-CZ', {
  style: 'currency',
  currency,
  maximumFractionDigits: 2,
}).format(amount)

function render(rows) {
  const elements = new Map()
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, { value: '' })
      return elements.get(id)
    },
  }
  runInNewContext(
    source.slice(firstDeclaration, startup) + '\nliabilities=rows;renderMetrics();renderLiabilities()',
    { document, rows, location: { href: 'https://olvend.test/liabilities.html', search: '' }, URL, URLSearchParams },
  )
  return {
    amount: id => elements.get(id).textContent,
    rowAmounts: [...elements.get('liabilityBody').innerHTML.matchAll(/<td class="money">([^<]+)<\/td>/g)]
      .map(match => match[1]),
  }
}

function liability(amount, fields = {}) {
  return {
    currency: 'CZK',
    due_date: '2027-01-21',
    payment_status: 'unpaid',
    total_amount: amount,
    actual_remaining_amount: amount,
    orderable_remaining_amount: amount,
    ordered_amount: 0,
    bank_confirmed_amount: 0,
    bank_unconfirmed_amount: amount,
    ...fields,
  }
}

test('paid and cancelled liabilities no longer count against the outstanding amount or a payment order', () => {
  const rows = [
    liability(6930.42, {
      payment_status: 'paid',
      bank_confirmed_amount: 6930.42,
      bank_unconfirmed_amount: 0,
    }),
    liability(120, { payment_status: 'paid', bank_unconfirmed_amount: 0, ordered_amount: 120 }),
    liability(300, { payment_status: 'cancelled' }),
  ]
  const view = render(rows)
  for (const id of ['metricOpen', 'metricOrdered', 'metricOrderable', 'liabilityVisibleOpen']) {
    assert.equal(view.amount(id), format(0), id)
  }
  assert.equal(view.amount('metricBank'), format(6930.42))
  assert.match(view.amount('metricOpenNote'), /^0 /)
  assert.deepEqual(view.rowAmounts.slice(0, 4), [format(6930.42), format(0), format(0), format(0)])
})

test('partial bank confirmation leaves only the unpaid portion in the overview and payment orders', () => {
  const view = render([liability(33000, {
    payment_status: 'partially_paid',
    bank_confirmed_amount: 32302.70,
    bank_unconfirmed_amount: 697.30,
  })])
  assert.equal(view.amount('metricOpen'), format(697.30))
  assert.equal(view.amount('metricOrderable'), format(697.30))
  assert.deepEqual(view.rowAmounts, [format(33000), format(697.30), format(0), format(697.30)])
})

test('an active order still accounts for part of the unpaid balance', () => {
  const view = render([liability(100, {
    payment_status: 'partially_paid',
    bank_confirmed_amount: 25,
    bank_unconfirmed_amount: 75,
    orderable_remaining_amount: 60,
    ordered_amount: 40,
  })])
  assert.equal(view.amount('metricOpen'), format(75))
  assert.equal(view.amount('metricOrdered'), format(40))
  assert.equal(view.amount('metricOrderable'), format(35))
})

if (process.env.OLVEND_LIABILITY_IMPORT_FIXTURES) {
  test('the two Oldřich loans and Combo Life use the balances returned by the trial bank import', async () => {
    const { rows } = JSON.parse(await readFile(process.env.OLVEND_LIABILITY_IMPORT_FIXTURES, 'utf8'))
    const { before, after } = rows[0]
    assert.equal(before.length, 3)
    assert.equal(after.length, 3)
    assert.ok(after.every(row => row.payment_status === 'paid' && row.bank_unconfirmed_amount === 0))

    const pending = render(before)
    assert.equal(pending.amount('metricOpen'), format(26194.67))
    assert.equal(pending.amount('metricOrderable'), format(26194.67))

    const paid = render(after)
    assert.equal(paid.amount('metricOpen'), format(0))
    assert.equal(paid.amount('metricOrderable'), format(0))
    assert.equal(paid.amount('metricBank'), format(26194.67))
    for (let index = 0; index < 3; index++) {
      assert.deepEqual(paid.rowAmounts.slice(index * 4 + 1, index * 4 + 4), [format(0), format(0), format(0)])
    }
  })
}
