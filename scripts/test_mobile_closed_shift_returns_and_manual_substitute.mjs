import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const html = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const moduleScript = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].at(-1)?.[1]

assert.ok(moduleScript, 'mobile.html must contain its module script')
new vm.SourceTextModule(moduleScript, { identifier: 'mobile.html' })

assert.match(html, /const blocked = \(!running && !closed\) \|\| !hasVehicle/,
  'a closed shift with its vehicle must keep warehouse returns available')
assert.match(html, /Trasa skončila · vylož vozidlo/,
  'closed shift stock home must explain the next physical action')
assert.match(html, /data\.stockHomeAction = 'return'|dataset\.stockHomeAction = 'return'/,
  'closed shift primary action must open returns')
assert.match(html, /if \(isShiftClosed\(\) && !\['vehicle_unload', 'vehicle_writeoff'\]\.includes\(type\)\)/,
  'closed shift must reject new loads but allow returns and writeoffs')

assert.match(html, /function getFoodManualAlternativeOptions\(detail, slot\)/,
  'food workflow must expose manual alternatives from real vehicle stock')
assert.match(html, /\.gt\('quantity_on_hand', 0\)/,
  'initial food detail must load every positive vehicle balance')
assert.match(html, /const productIds = \[\.\.\.new Set\(\[\.\.\.configuredProductIds, \.\.\.\(balances \|\| \[\]\)\.map\(\(row\) => row\.product_id\)\]/,
  'manual alternatives must include products outside allowed_substitutes')
assert.match(html, /Produkt nebo náhrada z vozidla/,
  'operator must see a clear manual substitute control')
assert.match(html, /manualProductChoice: true, selectedProductId: fillValue/,
  'explicit substitute selection must be persisted in the draft')
assert.match(html, /const selected = manualOptions\.find/,
  'suggestion refresh must preserve the operator selected manual alternative')
assert.match(html, /actual_product_id: recordedActualProduct\?\.id/,
  'confirmation must store the real product on the visit item')
assert.match(html, /stock_composition: physicalComposition/,
  'confirmation must store the physical position composition')
assert.match(html, /pwa\.js\?v=20261208-stock-return-substitute-v1/,
  'mobile page must request the refreshed PWA bootstrap')

const pwa = fs.readFileSync(new URL('../pwa.js', import.meta.url), 'utf8')
const serviceWorker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8')
assert.match(pwa, /20261208-stock-return-substitute-v1/,
  'PWA bootstrap must force installed phones to activate the fixed worker')
assert.match(serviceWorker, /olvend-v322-stock-return-substitute/,
  'service worker cache must be bumped for the production fix')

console.log('PASS: closed-shift returns and manual food substitutions use the real vehicle stock')
