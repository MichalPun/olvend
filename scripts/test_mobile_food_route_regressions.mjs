import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { createFoodDomain } from '../mobile-food-domain.js'

const html = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const coffeeDomain = fs.readFileSync(new URL('../mobile-coffee-domain.js', import.meta.url), 'utf8')

for (const match of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
  if (!match[1].trim()) continue
  if (/^\s*import\s/m.test(match[1])) new vm.SourceTextModule(match[1], { identifier: 'mobile.html' })
  else new vm.Script(match[1], { filename: 'mobile.html' })
}

function extractFunction(name) {
  const marker = `function ${name}`
  const start = html.indexOf(marker)
  assert.notEqual(start, -1, `Funkce ${name} nebyla nalezena`)
  const bodyStart = html.indexOf('{', start)
  let depth = 0
  let quote = ''
  let lineComment = false
  let blockComment = false
  let escaped = false
  for (let index = bodyStart; index < html.length; index += 1) {
    const char = html[index]
    const next = html[index + 1]
    if (lineComment) {
      if (char === '\n') lineComment = false
      continue
    }
    if (blockComment) {
      if (char === '*' && next === '/') { blockComment = false; index += 1 }
      continue
    }
    if (quote) {
      if (escaped) { escaped = false; continue }
      if (char === '\\') { escaped = true; continue }
      if (char === quote) quote = ''
      continue
    }
    if (char === '/' && next === '/') { lineComment = true; index += 1; continue }
    if (char === '/' && next === '*') { blockComment = true; index += 1; continue }
    if (char === '"' || char === "'" || char === '`') { quote = char; continue }
    if (char === '{') depth += 1
    if (char === '}') {
      depth -= 1
      if (depth === 0) return html.slice(start, index + 1)
    }
  }
  throw new Error(`Funkce ${name} není ukončená`)
}

function context(extra = {}) {
  const sandbox = vm.createContext({
    console, Map, Math, Number, String, Date,
    getFoodDisplayDuplicateConflict: () => null,
    getFoodDuplicateEmergencyState: () => ({ conflict: null, safeAlternatives: [], emergency: false }),
    ...extra
  })
  if (!sandbox.getFoodManualAlternativeOptions) {
    sandbox.getFoodManualAlternativeOptions = (_detail, slot) => sandbox.getFoodSlotProductOptions(slot)
  }
  return sandbox
}

{
  const domain = createFoodDomain({
    getPlanogramChange: () => null,
    isExpiryExpired: () => false,
    getTransferReservedByBatch: () => new Map()
  })

  const last = { id: 1, machine_id: 100, product_sku: '28', current_units: 5, capacity_units: 15, target_units: 15, dailySales: 1 }
  const lastDetail = {
    routePlanningContext: { loaded: true, routeSlots: [last], sold28ByMachineSku: new Map([['100:28', 28]]), stopOrderByMachine: new Map([['100', 0]]) },
    vehicleBatches: {}, vehicleStock: { '28': 10 }
  }
  assert.equal(domain.getFoodRouteAllocatedQuantity(lastDetail, 1, last, { id: 28, sku: '28' }, 10), 10,
    'Poslední automat musí dostat všech 10 volných kusů až do kapacity')

  const strong = { id: 1, machine_id: 100, product_sku: '28', current_units: 5, capacity_units: 15, target_units: 15, dailySales: 2 }
  const weak = { id: 2, machine_id: 200, product_sku: '28', current_units: 0, capacity_units: 15, target_units: 2, dailySales: 0.1 }
  const routeDetail = {
    routePlanningContext: { loaded: true, routeSlots: [strong, weak], sold28ByMachineSku: new Map([['100:28', 56], ['200:28', 2.8]]), stopOrderByMachine: new Map([['100', 0], ['200', 1]]) },
    vehicleBatches: {}, vehicleStock: { '28': 10 }
  }
  const strongAllocation = domain.getFoodRouteAllocatedQuantity(routeDetail, 1, strong, { id: 28, sku: '28' }, 10)
  const weakAllocation = domain.getFoodRouteAllocatedQuantity(routeDetail, 2, weak, { id: 28, sku: '28' }, 15)
  assert.ok(strongAllocation > weakAllocation, 'Silný automat musí dostat více než následující slabý')
  assert.equal(strongAllocation + weakAllocation, 10, 'Rozdělení nesmí ztratit kusy v autě')
}

{
  const domain = createFoodDomain({
    getPlanogramChange: () => null,
    isExpiryExpired: () => false,
    getTransferReservedByBatch: () => new Map()
  })
  const slot = { current_units: 5, capacity_units: 15, target_units: 15, desired_units: 1 }
  assert.equal(domain.getFoodRequiredFillQuantity(slot, { routePlanningContext: { loaded: true, sold28ByMachineSku: new Map() } }), 10,
    'Lokální strop na trase musí být fyzicky volná kapacita, ne nízký odhad prodejnosti')
}

{
  const sandbox = context({
    getAssignedRoutePlan: () => ({ planning_date: '2026-08-31' }),
    state: { products: [{ id: 2, sku: 'NEW', name: 'Nový produkt' }] }
  })
  vm.runInContext(extractFunction('getFoodPlanogramChange'), sandbox)
  const change = sandbox.getFoodPlanogramChange({
    product_sku: 'MARGOT', product_name: 'Margot', planned_product_sku: 'NEW',
    planned_product_name: 'Nový produkt', pending_product_sku: 'NEW',
    pending_change_mode: 'full_swap', changeover_new_units: 2
  })
  assert.equal(change?.nextSku, 'NEW', 'Rozběhnutá směs nesmí schovat cílový produkt')
  assert.equal(change?.fullSwap, true, 'Povinná kompletní změna musí zůstat viditelná')
  const orphanChange = sandbox.getFoodPlanogramChange({
    product_sku: 'MARGOT', product_name: 'Margot', planned_product_sku: 'NEW',
    planned_product_name: 'Nový produkt', pending_change_mode: 'full_swap'
  })
  assert.equal(orphanChange?.fullSwap, false, 'Plán bez aktivního pending produktu nesmí zablokovat pozici jako kompletní výměna')
}

assert.match(html, /Sell-through spotrebovava puvodni produkt z tohoto konkretniho auta/)
assert.match(html, /const primary = planogramChange\?\.fullSwap \? replacementProduct : currentProduct/)
assert.match(html, /planogramChange\?\.fullSwap && changeProductId/)
assert.match(html, /Doprodej ze stejného auta/)
assert.match(html, /staleCutoff = Date\.now\(\) - 10 \* 86400000/)
assert.match(html, /10 dnech bez využití předvybráno k vrácení do skladu/)
assert.match(html, /const finalizedReplacement = Boolean\(!fullSwap && replacementProduct && remainingExistingQuantity <= 0\)/)
assert.match(html, /const finalizedProductSku = finalizedReplacement/)
assert.match(html, /product_sku: finalizedProductSku/)
assert.match(coffeeDomain, /current <= capacity \* 0\.1/)
assert.match(coffeeDomain, /Math\.floor\(Math\.max\(0, capacity - current\) \/ packageQuantity\)/)
assert.doesNotMatch(html, /limitedPackages <= 0\) \{\s*draft\.picked = true\s*draft\.accepted = true/)
assert.match(html, /const priceOnlyChangeRequired = Boolean\(planogramChange\?\.priceChanged && !planogramChange\.productChanged\)/)
assert.match(html, /function foodMachinePriceConfirmationRequired/)
assert.match(html, /dvě ceny v jedné pozici nejsou bezpečné/)
assert.match(html, /getFoodProductFamilyPatch\(finalizedProduct\)/)
assert.match(html, /data-food-action="defer-full-swap"/)
assert.match(html, /const deferredFullSwap = Boolean\(requestedPlanogramChange\?\.fullSwap && draft\.deferFullSwap\)/)
assert.match(html, /Povinná výměna odložená: nový produkt/)
assert.match(html, /\.\.\.\(deferredFullSwap \? \{\} : \{/)
assert.match(html, /const unchanged = \(detail\.slots \|\| \[\]\)\.filter\(\(slot\) => canBulkConfirmFoodSlot\(stopId, slot\)\)/)
assert.match(html, /supabase\.from\('route_machine_visit_items'\)\.insert\(newRows\)/)
assert.match(html, /stock_composition: physicalComposition/)
assert.match(html, /replace_machine_planogram_slot_layers/)
assert.match(html, /Hromadné potvrzení musí uložit stejnou fyzickou skladbu do obou/)
assert.doesNotMatch(html, /for \(const slot of exceptionSlots\)/)
assert.match(html, /const foodActionLocks = new Set\(\)/)

{
  const sandbox = context({
    state: {
      products: [
        { id: 1, sku: 'PEACH', name: 'FRUC Broskev' },
        { id: 2, sku: 'FOREST', name: 'FRUC Lesní plody' }
      ]
    }
  })
  vm.runInContext(extractFunction('getFoodSlotComposition'), sandbox)
  vm.runInContext(extractFunction('getFoodSlotCompositionLabel'), sandbox)
  vm.runInContext(extractFunction('getFoodSlotPhysicalCompositionPayload'), sandbox)
  vm.runInContext(extractFunction('shouldShowFoodSlotComposition'), sandbox)
  const slot = {
    primary_product_sku: 'PEACH', product_sku: 'FOREST', current_units: 6,
    _layers: [{ product_id: 2, product_sku: 'FOREST', product_name: 'FRUC Lesní plody', quantity: 6 }]
  }
  assert.equal(sandbox.shouldShowFoodSlotComposition(slot), true,
    'Jednovrstvá fyzická náhrada se musí zobrazit, i když hlavní plán zůstává jiný')
  const physical = sandbox.getFoodSlotPhysicalCompositionPayload(slot, 6)
  assert.equal(physical[0].sku, 'FOREST')
  assert.equal(physical[0].quantity, 6)
  assert.equal(slot.primary_product_sku, 'PEACH',
    'Převod fyzických vrstev nesmí přepsat hlavní produkt')
}

{
  const sandbox = context({
    todayIso: '2026-09-02',
    normalizeText: (value) => String(value || '').toLocaleLowerCase('cs-CZ'),
    morningBagetteSkus: new Set()
  })
  vm.runInContext(extractFunction('normalizeFoodExpiryDate'), sandbox)
  vm.runInContext(extractFunction('isMorningBagetteProduct'), sandbox)
  vm.runInContext(extractFunction('isBagetteProduct'), sandbox)
  vm.runInContext(extractFunction('getFoodTransferHorizonDays'), sandbox)
  vm.runInContext(extractFunction('isFoodTransferExpiryInHorizon'), sandbox)
  assert.equal(sandbox.isFoodTransferExpiryInHorizon('2026-09-03', { name: 'ATM Debrecínská bageta' }), true,
    'Bagetu musí aplikace nabídnout k přesunu nejpozději zítra')
  assert.equal(sandbox.isFoodTransferExpiryInHorizon('2026-09-04', { name: 'ATM Debrecínská bageta' }), false,
    'Bageta nesmí přejít do dlouhého 30denního režimu')
  assert.equal(sandbox.isFoodTransferExpiryInHorizon('2026-10-02', { name: 'Ice Coffee Ledová káva 350ml' }), true,
    'Ostatní sledované produkty musí vstoupit do řízeného doprodeje 30 dní před expirací')
  assert.equal(sandbox.isFoodTransferExpiryInHorizon('2026-10-03', { name: 'Ice Coffee Ledová káva 350ml' }), false,
    'Produkt mimo 30denní okno se ještě nemá přesouvat')
}

{
  const oldProduct = { id: 1, sku: 'OLD', name: 'Původní produkt' }
  const newProduct = { id: 2, sku: 'NEW', name: 'Nový produkt' }
  const makeSandbox = ({ oldStock, newStock, fullSwap }) => context({
    getFoodRequiredFillQuantity: () => 10,
    getFoodSlotDraft: () => ({ fillItems: [], selectedProductId: null, manualProductChoice: false, pickedQuantity: 0 }),
    getFoodSlotProductOptions: () => [oldProduct, newProduct],
    getFoodPlanogramChange: () => ({ productChanged: true, fullSwap, nextSku: 'NEW', nextProduct: newProduct }),
    getFoodAvailableVehicleQuantity: (_detail, _stopId, _slotId, productId) => String(productId) === '1' ? oldStock : newStock,
    getFoodRouteAllocatedQuantity: (_detail, _stopId, _slot, _product, desired) => desired
  })
  const sellThrough = makeSandbox({ oldStock: 6, newStock: 20, fullSwap: false })
  vm.runInContext(extractFunction('getFoodPickSuggestion'), sellThrough)
  assert.equal(sellThrough.getFoodPickSuggestion({ vehicleStock: { 1: 6, 2: 20 } }, 'stop', { id: 1, product_sku: 'OLD' }).product.id, 1,
    'Doprodej musí přednostně použít původní produkt ze stejného auta')

  const depleted = makeSandbox({ oldStock: 0, newStock: 20, fullSwap: false })
  vm.runInContext(extractFunction('getFoodPickSuggestion'), depleted)
  assert.equal(depleted.getFoodPickSuggestion({ vehicleStock: { 1: 0, 2: 20 } }, 'stop', { id: 1, product_sku: 'OLD' }).product.id, 2,
    'Po spotřebování původního produktu musí doprodej přejít na schválenou náhradu')

  const forced = makeSandbox({ oldStock: 6, newStock: 20, fullSwap: true })
  vm.runInContext(extractFunction('getFoodPickSuggestion'), forced)
  assert.equal(forced.getFoodPickSuggestion({ vehicleStock: { 1: 6, 2: 20 } }, 'stop', { id: 1, product_sku: 'OLD' }).product.id, 2,
    'Kompletní výměna musí použít nový produkt i když starý produkt v autě zůstává')
}

{
  const drafts = new Map([[1, { pickedQuantity: 1, cartLoadOrder: 1 }], [2, { pickedQuantity: 1, cartLoadOrder: 3 }], [3, { pickedQuantity: 1, cartLoadOrder: 2 }]])
  const sandbox = context({
    getFoodSlotDraft: (_stopId, slot) => ({ accepted: false, assortmentMismatch: false, wasteItems: [], ...drafts.get(slot.id) }),
    normalizeFoodExpiryDate: () => '',
    getFoodPlanogramChange: () => null,
    getBasicFreshDisplaySlots: () => [],
    compareFoodCartLoadOrder: (a, b) => a.sort_order - b.sort_order
  })
  vm.runInContext(extractFunction('getFoodGuidedWorkSlots'), sandbox)
  const slots = [{ id: 1, sort_order: 1 }, { id: 2, sort_order: 2 }, { id: 3, sort_order: 3 }]
  assert.deepEqual(Array.from(sandbox.getFoodGuidedWorkSlots('stop', { slots }), slot => slot.id), [2, 3, 1],
    'Doplňování musí být přesným opakem potvrzeného naskládání vozíku')
}

console.log('OK: mobilní regrese trasy — alokace, poslední automat, změna produktu a pořadí vozíku')
