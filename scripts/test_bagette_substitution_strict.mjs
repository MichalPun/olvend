import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const mobile = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const start = mobile.indexOf('    function getFoodSlotProductOptions(')
const end = mobile.indexOf('    function getBasicFreshDisplaySlots(', start)
assert.ok(start >= 0 && end > start)

const products = [
  { id: 1, sku: 'SIMPLY-PORIZEK', name: 'Pořízek', active: true, base_unit: 'ks' },
  { id: 2, sku: 'SIMPLY-CESTOVATEL-BBQ', name: 'Cestovatel', active: true, base_unit: 'ks' },
  { id: 3, sku: 'SOCO-RAWBAR-APPLE', name: 'RawBar', active: true, base_unit: 'ks' },
  { id: 4, sku: '30', name: 'Romanca', active: true, base_unit: 'ks' }
]
const context = vm.createContext({
  state: { products },
  normalizeText: (value) => String(value || '').toLowerCase(),
  getFoodProductFamily: () => '',
  getVehicleStockGroup: () => ({ key: 'snacks' })
})
vm.runInContext(mobile.slice(start, end), context)

const slot = {
  product_family: 'BAGETY',
  substitution_policy: 'approved_list',
  primary_product_sku: 'SIMPLY-PORIZEK',
  product_sku: 'SOCO-RAWBAR-APPLE',
  pending_product_sku: '30',
  allowed_substitutes: 'SKU SIMPLY-PORIZEK, SKU SIMPLY-CESTOVATEL-BBQ'
}
const detail = { vehicleStock: { 1: 2, 2: 5, 3: 8, 4: 6 } }
const expected = ['SIMPLY-PORIZEK', 'SIMPLY-CESTOVATEL-BBQ']

assert.deepEqual(
  Array.from(context.getFoodSlotProductOptions(slot), (product) => product.sku),
  expected
)
assert.deepEqual(
  Array.from(context.getFoodManualAlternativeOptions(detail, slot), (product) => product.sku),
  expected,
  'Emergency vehicle-stock options must not add non-bagettes to a bagette slot'
)

console.log('PASS: bagette positions expose only the central bagette group')
