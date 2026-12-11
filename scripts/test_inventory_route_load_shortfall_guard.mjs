import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const html = fs.readFileSync(new URL('../inventory.html', import.meta.url), 'utf8')

for (const match of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
  if (!match[1].trim()) continue
  if (/^\s*import\s/m.test(match[1])) new vm.SourceTextModule(match[1], { identifier: 'inventory.html' })
  else new vm.Script(match[1], { filename: 'inventory.html' })
}

const start = html.indexOf('    function getMobilePickPreparationShortfalls(')
assert.ok(start >= 0, 'missing getMobilePickPreparationShortfalls')
const end = html.indexOf('\n    function ', start + 1)
const source = html.slice(start, end)

const context = vm.createContext({
  getMobilePickStockQuantity: (item) => Number(item.confirmed_quantity ?? item.prepared_quantity ?? item.requested_quantity ?? 0),
  getMobilePickEffectiveProduct: (item) => ({ id: item.product_id, name: item.product_name, base_unit: item.unit || 'kg' })
})
vm.runInContext(source, context)

const routeLoad = {
  route_plan_id: 263,
  request_type: 'vehicle_load',
  items: [{ product_id: 106, product_name: 'Cocoa', unit: 'kg', requested_quantity: 19, prepared_quantity: 10 }]
}
const shortfalls = context.getMobilePickPreparationShortfalls(routeLoad)
assert.equal(shortfalls.length, 1)
assert.equal(shortfalls[0].shortfall, 9)
assert.equal(context.getMobilePickPreparationShortfalls({ ...routeLoad, items: [{ ...routeLoad.items[0], prepared_quantity: 19 }] }).length, 0)
assert.equal(context.getMobilePickPreparationShortfalls({ ...routeLoad, route_plan_id: null }).length, 0)
assert.match(html, /Trasa nebude plně pokrytá\. Opravdu chceš přípravu v tomto množství uzavřít\?/)
assert.match(html, /Sklad může přípravu uzavřít, ale nejdřív musí potvrdit, že o nedostatku ví\./)
assert.match(html, /Příprava byla uzavřená s nižším množstvím\. Trasa nemusí být plně pokrytá\./)
assert.match(html, /getMobilePickPreparationShortfalls\(request\)/)

console.log('OK: zkrácený trasový náklad lze uzavřít až po výslovném varování skladu')
