import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const html = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const pwa = fs.readFileSync(new URL('../pwa.js', import.meta.url), 'utf8')
const serviceWorker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8')
const moduleScript = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].at(-1)?.[1]

assert.ok(moduleScript, 'mobile.html must contain its module script')
new vm.SourceTextModule(moduleScript, { identifier:'mobile.html' })

const decodeStart = html.indexOf('    function decodeRouteHeroPolyline(')
const decodeEnd = html.indexOf('    function destroyRouteHeroMap(', decodeStart)
assert.ok(decodeStart >= 0 && decodeEnd > decodeStart, 'route polyline decoder must exist')
const decodeContext = vm.createContext({})
vm.runInContext(html.slice(decodeStart, decodeEnd), decodeContext)
const decoded = decodeContext.decodeRouteHeroPolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')
assert.deepEqual(JSON.parse(JSON.stringify(decoded)), [[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]], 'Google route polyline must decode to map points')

const timeStart = html.indexOf('    function renderMobileStopTime(')
const timeEnd = html.indexOf('    function renderMobileActiveStopTimePlan(', timeStart)
assert.ok(timeStart >= 0 && timeEnd > timeStart, 'compact stop timing renderer must exist')
const timeContext = vm.createContext({
  getAssignedRoutePlan:() => ({ id:1 }),
  getMobileRouteTimePlan:() => ({ rows:[{
    stop:{ id:7 },
    arrival:new Date('2026-12-07T06:49:00+01:00'),
    departure:new Date('2026-12-07T07:01:00+01:00'),
    actualArrival:new Date('2026-12-07T06:35:00+01:00'),
    actualDeparture:new Date('2026-12-07T06:56:00+01:00'),
    actualMinutes:21,
    serviceMinutes:12,
    completed:true
  }] }),
  getRouteRecalculation:() => null,
  getRouteMinutesBetween:(start, end) => Math.round((end - start) / 60000),
  formatRouteClock:(value) => new Date(value).toLocaleTimeString('cs-CZ', { hour:'2-digit', minute:'2-digit', timeZone:'Europe/Prague' }),
  escapeHtml:(value) => String(value)
})
vm.runInContext(html.slice(timeStart, timeEnd), timeContext)
const timing = timeContext.renderMobileStopTime({ id:7 }, { id:1 })
assert.match(timing, /Plán<b>12 min<\/b>/, 'completed stop must show planned minutes')
assert.match(timing, /Skutečnost<b>21 min<\/b>/, 'completed stop must show actual minutes')
assert.match(timing, />\+9 min<\/strong>/, 'completed stop must show the signed difference')

assert.match(html, /tile\.openstreetmap\.org/, 'next-stop preview must use a real map tile background')
assert.match(html, /encodedPolyline:String\(routeData\.route\?\.encodedPolyline/, 'Google route geometry must be retained for the live map')
assert.match(html, /Trasa Google · mapa OSM/, 'route and map sources must be clear')
assert.match(html, /pwa\.js\?v=20261207-route-map-times-v1/, 'mobile must request the refreshed PWA bootstrap')
assert.match(pwa, /20261207-route-map-times-v1/, 'PWA bootstrap must refresh installed phones')
assert.match(serviceWorker, /olvend-v319-route-map-times/, 'service worker cache must be bumped')

console.log('PASS: next stop uses a real route map and completed stops show planned, actual and delta minutes')
