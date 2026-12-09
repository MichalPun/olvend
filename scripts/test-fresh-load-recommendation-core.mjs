import assert from 'node:assert/strict'
import { mergeFreshRouteRequirements } from '../fresh-load-recommendation-core.mjs'

const products = [
  { id: 282, sku: 'SIMPLY-CESTOVATEL-BBQ', name: 'Cestovatel bez kompromisů 240g', base_unit: 'ks' },
  { id: 239, sku: 'HAME-KURECI-STRIPS', name: 'Hamé Kuřecí Strips 224g', base_unit: 'ks' }
]

const routePayload = {
  fresh_load_minimums: {
    valid_for_date: '2026-12-09',
    source: 'management_minimum',
    items: [{
      product_id: 282,
      minimum_quantity: 10,
      destinations: [
        { location: 'ViaPharma', quantity: 5 },
        { location: 'Sportisimo', quantity: 5 }
      ]
    }]
  }
}

const raised = mergeFreshRouteRequirements({
  rows: [{ product_id: 282, product_name: products[0].name, sku: products[0].sku, quantity: 1 }],
  routePayload,
  products,
  routeDate: '2026-12-09'
})
assert.equal(raised[0].quantity, 10, 'route minimum must raise a stale computed recommendation')
assert.equal(raised[0].minimumDestinations.length, 2, 'destination split must remain available for the UI')

const added = mergeFreshRouteRequirements({ rows: [], routePayload, products, routeDate: '2026-12-09' })
assert.equal(added[0].product_id, 282, 'a route minimum must add a product missing from the computed planogram result')
assert.equal(added[0].quantity, 10)

const higherNeed = mergeFreshRouteRequirements({
  rows: [{ product_id: 282, product_name: products[0].name, quantity: 14 }],
  routePayload,
  products,
  routeDate: '2026-12-09'
})
assert.equal(higherNeed[0].quantity, 14, 'a minimum must never reduce a higher live requirement')

const stale = mergeFreshRouteRequirements({ rows: [], routePayload, products, routeDate: '2026-12-10' })
assert.deepEqual(stale, [], 'dated requirements must not leak into another route day')

console.log('fresh-load route minimum regression checks passed')
