import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const html = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8')
const moduleSource = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1]

assert.ok(moduleSource, 'mobile.html must contain the main module')
new vm.SourceTextModule(moduleSource, { identifier:'mobile.html' })

assert.match(html, /activeRouteMachineView:\s*'card'/)
assert.match(html, /data-machine-card-section="sales"/)
assert.match(html, /data-machine-card-section="service"/)
assert.match(html, /data-machine-card-section="visits"/)
assert.match(html, /data-machine-card-section="info"/)
assert.match(html, /const workAction = completed \? 'view-stop' : 'open-machine'/)
assert.match(html, /if \(action === 'open-machine-card'\) return openRouteMachineCard\(stopId\)/)

const openCardBody = moduleSource.match(/async function openRouteMachineCard\(stopId\) \{([\s\S]*?)\n    \}/)?.[1] || ''
assert.ok(openCardBody, 'openRouteMachineCard must exist')
assert.doesNotMatch(openCardBody, /createOrUpdateRouteVisit/, 'opening the permanent card must not start a visit')
assert.match(openCardBody, /activeRouteMachineView = 'card'/)

const openWorkBody = moduleSource.match(/async function openRouteMachine\(stopId\) \{([\s\S]*?)\n    \}/)?.[1] || ''
assert.match(openWorkBody, /createOrUpdateRouteVisit/, 'opening the picklist must start or restore the visit')
assert.match(openWorkBody, /activeRouteMachineView = 'work'/)

assert.match(html, /\.route-stop-detail-hero \{[^}]*background:#fff;/)
assert.match(html, /\.route-stop-detail-footer \{[^}]*background:#fff;/)
assert.match(html, /\.machine-card-hero \{[^}]*background:linear-gradient/)
assert.match(sw, /olvend-v334-machine-card-light-location/)

console.log('mobile machine card and light location checks passed')
