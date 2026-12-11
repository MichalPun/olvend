import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const html = fs.readFileSync(new URL('../inventory.html', import.meta.url), 'utf8')

for (const match of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
  if (!match[1].trim()) continue
  if (/^\s*import\s/m.test(match[1])) new vm.SourceTextModule(match[1], { identifier: 'inventory.html' })
  else new vm.Script(match[1], { filename: 'inventory.html' })
}

const extract = (name) => {
  const start = html.indexOf(`    function ${name}(`)
  assert.ok(start >= 0, `missing ${name}`)
  const end = html.indexOf('\n    function ', start + 1)
  return html.slice(start, end)
}

const context = vm.createContext({
  normalizeText: (value) => String(value ?? '').toLowerCase().trim(),
  vehicleAutoLoadProfiles: [{ product_id: 147, active: true, safety_stock_quantity: 0 }],
  autoLoadRoutePlans: [{
    id: 1,
    route_plan_stops: [{ machine_id: 10 }],
    route_payload: {}
  }],
  autoLoadRoute: { value: '1' },
  autoLoadCoffeeProductIds: new Set(),
  machines: [{ id: 10, machine_type: 'Food' }]
})

for (const name of [
  'getProductKind',
  'getAutoLoadProfile',
  'isAutoLoadProductCandidate',
  'isAutoLoadCoffeeSupplyProduct',
  'isAutoLoadPlannedRouteStockProduct',
  'getSelectedAutoLoadRoute',
  'getSelectedAutoLoadMachineIds',
  'selectedAutoLoadRouteHasCoffeeMachine',
  'assertAutoLoadProductAllowedForSelectedRoute',
  'getAutoLoadDefaultStaleDays',
  'getAutoLoadDefaultProfile',
  'shouldIncludeAutoLoadProduct',
  'assertAutoLoadPlannedRouteCoverage'
]) {
  vm.runInContext(extract(name), context)
}

const finishedDrink = {
  id: 147,
  name: 'Matcha Latte Malina 180 ml',
  active: true,
  product_category: 'beverage_ready',
  usage_type: 'direct_sale',
  base_unit: 'ks',
  note: '[olvend_product_kind:hot_drink]'
}
const ingredient = {
  id: 143,
  name: 'AG PRO Matcha Latte Malina 1 kg',
  active: true,
  product_category: 'ingredient',
  usage_type: 'recipe_consumption',
  base_unit: 'kg',
  note: ''
}
const food = {
  id: 300,
  name: 'Bageta',
  active: true,
  product_category: 'food_ready',
  usage_type: 'direct_sale',
  base_unit: 'ks',
  note: ''
}
const snack = {
  id: 301,
  name: 'Horalky 50 g',
  active: true,
  product_category: 'snack_ready',
  usage_type: 'direct_sale',
  base_unit: 'ks',
  note: ''
}
const bottledDrink = {
  id: 302,
  name: 'Big Shock 0,5 l',
  active: true,
  product_category: 'beverage_ready',
  usage_type: 'direct_sale',
  base_unit: 'ks',
  note: '[olvend_product_kind:water_product]'
}

assert.equal(context.isAutoLoadProductCandidate(finishedDrink), false)
assert.equal(context.shouldIncludeAutoLoadProduct(finishedDrink), false, 'active legacy profile must not re-enable a finished drink')
assert.equal(context.getAutoLoadDefaultProfile(finishedDrink).active, false)
assert.equal(context.isAutoLoadPlannedRouteStockProduct(snack), true)
assert.equal(context.isAutoLoadPlannedRouteStockProduct(bottledDrink), true)
assert.equal(context.isAutoLoadPlannedRouteStockProduct(ingredient), true)
assert.equal(context.isAutoLoadPlannedRouteStockProduct(food), false)
assert.equal(context.isAutoLoadPlannedRouteStockProduct(finishedDrink), false)
assert.doesNotThrow(() => context.assertAutoLoadPlannedRouteCoverage([{ product: snack, routeForecast: { skippedMachines: 0 } }]))
assert.throws(
  () => context.assertAutoLoadPlannedRouteCoverage([{ product: ingredient, routeForecast: { skippedMachines: 2 } }]),
  /nepokrývá všechny pozice trasy/
)
assert.throws(
  () => context.assertAutoLoadProductAllowedForSelectedRoute(finishedDrink, 3000),
  /Hotový nápoj/
)
assert.throws(
  () => context.assertAutoLoadProductAllowedForSelectedRoute(ingredient, 2),
  /neobsahuje žádný kávový automat/
)
assert.doesNotThrow(() => context.assertAutoLoadProductAllowedForSelectedRoute(food, 5))

context.machines[0].machine_type = 'Coffee'
assert.equal(context.selectedAutoLoadRouteHasCoffeeMachine(), true)
assert.doesNotThrow(() => context.assertAutoLoadProductAllowedForSelectedRoute(ingredient, 2))

assert.match(html, /directProduct && isAutoLoadProductCandidate\(directProduct\)/)
assert.match(html, /if \(!isAutoLoadProductCandidate\(product\)\) return/)
assert.match(html, /rows\.forEach\(\(row\) => assertAutoLoadProductAllowedForSelectedRoute/)
assert.match(html, /filter\(\(product\) => !isAutoLoadCoffeeSupplyProduct\(product\) \|\| selectedAutoLoadRouteHasCoffeeMachine\(\)\)/)
assert.match(html, /const fillPlannedRoutePosition = isAutoLoadPlannedRouteStockProduct\(product\)/)
assert.match(html, /const refillNow = fillPlannedRoutePosition\s*\|\| alwaysFillToCapacity/)
assert.match(html, /assertAutoLoadPlannedRouteCoverage\(autoLoadRows\)/)

const migration = fs.readFileSync(new URL('../database/fix_matcha_container_and_autoload_scope_20261209.sql', import.meta.url), 'utf8')
assert.match(migration, /validate_coffee_container_stock_product_v73/)
assert.match(migration, /product_id = v_matcha_product\.id/)
assert.match(migration, /product_sku = v_matcha_product\.sku/)
assert.match(migration, /where id = 213/)
assert.match(migration, /delete from public\.mobile_stock_request_items/)
assert.match(migration, /where id = 8365/)
assert.match(migration, /3 kg potřeba trasy \+ 2 kg provozní rezerva − 4 kg v autě = 1 kg/)
assert.match(migration, /request_id = 728[\s\S]*product_id = v_matcha_product\.id/)
assert.match(migration, /Hotový nápoj % nelze uložit do surovinového zásobníku/)

console.log('OK: nakládka pokrývá všechny skladové položky celé trasy a blokuje hotové nápoje i kávové suroviny mimo kávovou trasu')
