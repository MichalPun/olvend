import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const source = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const match = source.match(/function getNegativeStockCorrectionQuantity\(stockDifference, availableQuantity, fillAlreadyApplied = false\) \{[\s\S]*?\n    \}/)
assert.ok(match, 'Helper getNegativeStockCorrectionQuantity must exist in mobile.html')

const context = vm.createContext({})
vm.runInContext(`${match[0]}; this.fn = getNegativeStockCorrectionQuantity`, context)

assert.equal(context.fn(-5, 0, false), 0, 'Missing machine ledger stock must not create a negative balance')
assert.equal(context.fn(-5, 2, false), 2, 'Correction must consume only the available machine balance')
assert.equal(context.fn(-5, 8, false), 5, 'Correction must not exceed the physical discrepancy')
assert.equal(context.fn(-5, 8, true), 0, 'A retry after an applied fill must not consume the inserted stock')
assert.equal(context.fn(5, 8, false), 0, 'Positive discrepancy uses the separate inbound adjustment path')

console.log('PASS: negative food-stock correction is clamped and retry-safe')
