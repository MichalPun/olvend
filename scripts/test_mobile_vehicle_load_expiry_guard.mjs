import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const html = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const eligibilityStart = html.indexOf('    function isStockBatchEligibleForVehicleLoad(')
const allocationStart = html.indexOf('    function buildFreshExpiryAllocations(', eligibilityStart)
const moveStart = html.indexOf('    async function moveStockPreservingBatches(')
const moveEnd = html.indexOf('    async function applyStockMovementsAtomically(', moveStart)
assert.ok(eligibilityStart >= 0 && allocationStart > eligibilityStart && moveStart >= 0 && moveEnd > moveStart)

const product = { id: 1, name: 'Bageta test', requires_batch_tracking: true }
const sourceRows = [
  { batch_id: 14, expiry_date: '2026-12-14', quantity_on_hand: 20 },
  { batch_id: 16, expiry_date: '2026-12-16', quantity_on_hand: 20 },
  { batch_id: 23, expiry_date: '2026-12-23', quantity_on_hand: 5 }
]
const context = vm.createContext({
  state: { products: [product], employee: { id: 99 } },
  todayIso: '2026-12-16',
  isFoodExpiryTracked: (row) => Boolean(row?.requires_batch_tracking),
  isBagetteProduct: () => true,
  normalizeFoodExpiryDate: (value) => value || null,
  formatFoodExpiryDateInput: (value) => value,
  getBalanceRecords: async () => sourceRows
})
vm.runInContext(html.slice(eligibilityStart, allocationStart) + html.slice(moveStart, moveEnd), context)

const baseArgs = {
  productId: 1,
  fromStockLocationId: 10,
  toStockLocationId: 20,
  movementType: 'load_vehicle',
  referenceId: 'expiry-guard-test'
}
const freshOnly = await context.moveStockPreservingBatches({ ...baseArgs, quantity: 4, allowNegative: false })
assert.deepEqual(JSON.parse(JSON.stringify(freshOnly.map((row) => [row.batch_id, row.quantity_base_units]))), [[23, 4]])

const withPhysicalRemainder = await context.moveStockPreservingBatches({ ...baseArgs, quantity: 6, allowNegative: true })
assert.deepEqual(JSON.parse(JSON.stringify(withPhysicalRemainder.map((row) => [row.batch_id, row.quantity_base_units]))), [[23, 5], [null, 1]])
assert.equal(withPhysicalRemainder.some((row) => [14, 16].includes(row.batch_id)), false)

const returnRows = await context.moveStockPreservingBatches({
  ...baseArgs,
  quantity: 6,
  movementType: 'return',
  allowNegative: false
})
assert.deepEqual(JSON.parse(JSON.stringify(returnRows.map((row) => [row.batch_id, row.quantity_base_units]))), [[14, 6]])

console.log('PASS: mobile vehicle loads exclude expired and same-day bagette batches without changing returns')
