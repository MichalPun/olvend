import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../machines-planogram-ui.js', import.meta.url), 'utf8')
  .replaceAll('export function', 'function')
const context = {}
vm.createContext(context)
new vm.Script(`${source}\nthis.getLivePlanogramComposition = getLivePlanogramComposition`).runInContext(context)

const live = context.getLivePlanogramComposition({
  current_units: 7,
  physical_counted_at: '2026-11-30T08:00:00Z',
  physical_composition: [
    { product_id: 1, sku: 'OLD', name: 'Původní bageta', quantity: 3 },
    { product_id: 2, sku: 'NEW', name: 'Nová bageta', quantity: 5 }
  ]
})

assert.equal(live.hasPhysicalCount, true)
assert.equal(live.countedUnits, 8)
assert.equal(live.currentUnits, 7)
assert.equal(live.soldUnits, 1)
assert.deepEqual(
  JSON.parse(JSON.stringify(live.layers.map(({ name, initial, sold, remaining }) => ({ name, initial, sold, remaining })))),
  [
    { name: 'Původní bageta', initial: 3, sold: 1, remaining: 2 },
    { name: 'Nová bageta', initial: 5, sold: 0, remaining: 5 }
  ]
)

const soldThrough = context.getLivePlanogramComposition({
  current_units: 4,
  physical_counted_at: '2026-11-30T08:00:00Z',
  physical_composition: [
    { product_id: 1, sku: 'OLD', name: 'Původní bageta', quantity: 3 },
    { product_id: 2, sku: 'NEW', name: 'Nová bageta', quantity: 5 }
  ]
})
assert.equal(soldThrough.layers[0].remaining, 0)
assert.equal(soldThrough.layers[1].remaining, 4)
assert.equal(soldThrough.layers[1].sold, 1)

console.log('Physical planogram composition regression checks passed')
