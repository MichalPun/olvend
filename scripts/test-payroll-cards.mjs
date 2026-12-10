import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const [sql, html, js, css] = await Promise.all([
  readFile(new URL('../database/payroll_employee_cards_v21.sql', import.meta.url), 'utf8'),
  readFile(new URL('../payroll-cards.html', import.meta.url), 'utf8'),
  readFile(new URL('../payroll-cards.js', import.meta.url), 'utf8'),
  readFile(new URL('../payroll-cards.css', import.meta.url), 'utf8')
])

assert.match(sql, /payroll_employee_profiles/)
assert.match(sql, /payroll_employment_contracts/)
assert.match(sql, /employee_id uuid not null references public\.employees/)
assert.match(sql, /group by contract\.employee_id/)
assert.doesNotMatch(sql, /group by contract\.employee_id, contract\.id/)
assert.match(sql, /has_payroll_card_access\(\)/)
assert.match(sql, /revoke insert, update, delete on public\.payroll_card_audit/)
assert.match(sql, /payroll_legislation_rules/)
assert.match(sql, /payroll_contract_time_entries/)
assert.match(sql, /JMHZ_SCHEMA_2027/)

for (const id of ['cardsBody', 'profileDialog', 'contractDialog', 'complianceDialog', 'yearInput']) {
  assert.match(html, new RegExp(`id="${id}"`))
}
for (const field of ['tax_signed', 'tax_basic_taxpayer_credit', 'tax_student_credit', 'tax_disability_credit_level']) {
  assert.match(html, new RegExp(`name="${field}"`))
}

assert.match(js, /state\.contracts\.filter/)
assert.match(js, /payroll_card_compliance_issues/)
assert.match(js, /onConflict: 'employee_id,tax_year'/)
assert.doesNotMatch(js, /basic_taxpayer_credit:\s*signed/)
assert.match(css, /--red:#d5101a/)
assert.match(css, /\.btn\.primary/)

console.log('Payroll cards checks passed.')
