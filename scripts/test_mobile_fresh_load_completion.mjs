import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const html = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const moduleScript = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1]

assert.ok(moduleScript, 'mobile.html must contain its inline module script')
new vm.SourceTextModule(moduleScript, { identifier: 'mobile.html' })

assert.match(html, /id="stockLoadCompletePanel"/, 'successful fresh load must have an explicit completion screen')
assert.match(html, /Nakládka dokončena/, 'completion screen must tell the operator the load is complete')
assert.match(html, /function getTodayCompletedFreshLoad/, 'fresh-load completion must be restored from saved requests')
assert.match(moduleScript, /\['confirmed', 'completed'\]\.includes\(row\.status\)/, 'only completed requests may block a repeated load')
assert.match(moduleScript, /showCompletedStockLoad\(request, storedItems\)/, 'saving a manual fresh load must open the completion screen')
assert.match(moduleScript, /if \(state\.stockRequestSubmitting\) return/, 'a second in-flight confirmation must be ignored')
assert.match(html, /Naložit ještě další zboží/, 'another load must require an explicit operator action')
assert.match(moduleScript, /Ranní nakládka čerstvého zboží/, 'new fresh loads must be auditable in document notes')
assert.match(moduleScript, /sku\.startsWith\('SIMPLY-'\)/, 'new Simply Fresh variants must count as morning fresh goods without a manual SKU list update')

console.log('mobile fresh-load completion regression checks passed')
