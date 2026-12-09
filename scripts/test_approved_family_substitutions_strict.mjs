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
  { id: 3, sku: 'SOCO-RAWBAR-APPLE', name: 'RawBar jablko', active: true, base_unit: 'ks', family: 'RawBar' },
  { id: 4, sku: 'SOCO-RAWBAR-CRANBERRY', name: 'RawBar brusinka', active: true, base_unit: 'ks', family: 'RawBar' },
  { id: 5, sku: 'SOCO-RAWBAR-PEANUTS', name: 'RawBar arašídy', active: true, base_unit: 'ks', family: 'RawBar' },
  { id: 6, sku: '0024', name: 'FRUC Ice Tea Lesní plody', active: true, base_unit: 'ks' },
  { id: 7, sku: '0025', name: 'FRUC Ice Tea Broskev', active: true, base_unit: 'ks' },
  { id: 8, sku: '30', name: 'Romanca', active: true, base_unit: 'ks' }
]
const context = vm.createContext({
  state: { products },
  normalizeText: (value) => String(value || '').toLowerCase(),
  getFoodProductFamily: (product) => product?.family || '',
  getVehicleStockGroup: () => ({ key: 'snacks' })
})
vm.runInContext(mobile.slice(start, end), context)

const detail = { vehicleStock: Object.fromEntries(products.map((product) => [product.id, 9])) }
const skus = (items) => Array.from(items, (product) => product.sku)

const rawBar = {
  product_family: 'RawBar',
  substitution_policy: 'approved_list',
  primary_product_sku: 'SOCO-RAWBAR-APPLE',
  product_sku: '30',
  pending_product_sku: 'SIMPLY-PORIZEK',
  allowed_substitutes: 'SKU SOCO-RAWBAR-APPLE, SKU SOCO-RAWBAR-CRANBERRY, SKU SOCO-RAWBAR-PEANUTS'
}
assert.deepEqual(skus(context.getFoodSlotProductOptions(rawBar)), [
  'SOCO-RAWBAR-APPLE', 'SOCO-RAWBAR-CRANBERRY', 'SOCO-RAWBAR-PEANUTS'
])
assert.deepEqual(skus(context.getFoodManualAlternativeOptions(detail, rawBar)), [
  'SOCO-RAWBAR-APPLE', 'SOCO-RAWBAR-CRANBERRY', 'SOCO-RAWBAR-PEANUTS'
])

const iceTea = {
  product_family: 'Ice Tea',
  substitution_policy: 'approved_list',
  primary_product_sku: '0024',
  product_sku: '30',
  planned_product_sku: 'SIMPLY-CESTOVATEL-BBQ',
  allowed_substitutes: 'FRUC Ice Tea Lesní plody (SKU 0024); FRUC Ice Tea Broskev (SKU 0025)'
}
assert.deepEqual(skus(context.getFoodManualAlternativeOptions(detail, iceTea)), ['0024', '0025'])

const sameFamily = {
  product_family: 'RawBar',
  substitution_policy: 'same_family',
  primary_product_sku: 'SOCO-RAWBAR-APPLE',
  product_sku: '30',
  _familyAlternativeSkus: ['SOCO-RAWBAR-APPLE', 'SOCO-RAWBAR-CRANBERRY', 'SOCO-RAWBAR-PEANUTS']
}
assert.deepEqual(skus(context.getFoodManualAlternativeOptions(detail, sameFamily)), [
  'SOCO-RAWBAR-APPLE', 'SOCO-RAWBAR-CRANBERRY', 'SOCO-RAWBAR-PEANUTS'
])

const operatorChoice = { ...rawBar, substitution_policy: 'operator_choice' }
assert.ok(skus(context.getFoodManualAlternativeOptions(detail, operatorChoice)).includes('30'))

console.log('PASS: approved lists and same-family slots reject unrelated vehicle products')
