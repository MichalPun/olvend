import assert from 'node:assert/strict'
import fs from 'node:fs'

const js=fs.readFileSync(new URL('../payment-orders.js',import.meta.url),'utf8')
const html=fs.readFileSync(new URL('../payment-orders.html',import.meta.url),'utf8')
const sql=fs.readFileSync(new URL('../database/finance_payment_batch_edit_v34.sql',import.meta.url),'utf8')

assert.match(js,/finance_update_payment_batch_v3/)
assert.match(js,/editingBatchId/)
assert.match(js,/Upravit/)
assert.match(js,/Původní soubor už nepoužívejte/)
assert.match(html,/reviewActionNotice/)
assert.match(html,/payment-order-edit-v34/)
assert.match(sql,/status not in \('draft','ready'\)/)
assert.match(sql,/exported_at=null/)
assert.match(sql,/revision=coalesce\(revision,1\)\+1/)
assert.match(sql,/delete from public\.finance_payment_batch_items where batch_id=p_batch_id/)
assert.match(sql,/status='in_payment_batch'/)
assert.match(sql,/revoke all on function public\.finance_update_payment_batch_v3/)

console.log('Payment order edit v34 checks passed.')
