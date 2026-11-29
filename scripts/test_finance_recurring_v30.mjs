import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const [html, js, sql, testSql] = await Promise.all([
  readFile(new URL('liabilities.html', root), 'utf8'),
  readFile(new URL('liabilities.js', root), 'utf8'),
  readFile(new URL('database/finance_recurring_liabilities_v30.sql', root), 'utf8'),
  readFile(new URL('database/test_finance_recurring_liabilities_v30.sql', root), 'utf8')
])

for (const id of ['newRecurringBtn','recurringBody','recurringOccurrenceBody','recurringModal','recurringSave']) {
  assert.match(html, new RegExp(`id="${id}"`), `Chybí ovládací prvek ${id}`)
}
for (const token of ['finance_save_recurring_commitment_v3','finance_set_recurring_active_v3','finance_skip_expected_obligation_v3','renderRecurring']) {
  assert.match(js, new RegExp(token), `Frontend nepoužívá ${token}`)
}
assert.match(sql, /finance-recurring-daily-v3/, 'Chybí denní automatika')
assert.match(sql, /source_provider in \([^)]*'recurring_commitment'/s, 'Chybí bezpečný zdroj pravidelného závazku')
assert.match(testSql, /finance_payment_batch_items/, 'Test musí hlídat, že se nevytvořil platební příkaz')

console.log('finance recurring v30 contract tests passed')
