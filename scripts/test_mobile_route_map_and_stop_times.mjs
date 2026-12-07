import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const html = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const pwa = fs.readFileSync(new URL('../pwa.js', import.meta.url), 'utf8')
const serviceWorker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8')
const routeEdge = fs.readFileSync(new URL('../backend/supabase/functions/google-route-plan/index.ts', import.meta.url), 'utf8')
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

const mapHelpersEnd = html.indexOf('    function renderRouteHeroMap(', decodeStart)
let canvasWidth = 0
let observerCallback = null
let mapCreateCount = 0
const canvas = {
  dataset:{ polyline:'_p~iF~ps|U_ulLnnqC_mqNvxq`@' },
  getBoundingClientRect:() => ({ width:canvasWidth, height:canvasWidth ? 168 : 0 })
}
const chain = { addTo:() => chain, getBounds:() => ({}) }
const mapContext = vm.createContext({
  els:{ assignedRoutePanel:{ querySelector:() => canvas } },
  ResizeObserver:class {
    constructor(callback) { observerCallback = callback }
    observe() {}
    disconnect() {}
  },
  L:{
    map:() => { mapCreateCount += 1; return { remove() {}, fitBounds() {}, invalidateSize() {} } },
    tileLayer:() => chain,
    polyline:() => chain,
    divIcon:() => ({}),
    marker:() => chain
  },
  window:{ requestAnimationFrame:(callback) => callback() }
})
vm.runInContext(`let routeHeroLeafletMap = null; let routeHeroMapVisibilityObserver = null;\n${html.slice(decodeStart, mapHelpersEnd)}`, mapContext)
mapContext.mountRouteHeroMap()
assert.equal(mapCreateCount, 0, 'Leaflet must not initialize while the route tab is hidden at zero width')
canvasWidth = 360
observerCallback([{ contentRect:{ width:360, height:168 } }])
assert.equal(mapCreateCount, 1, 'Leaflet must initialize as soon as the route tab becomes visible')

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
assert.match(routeEdge, /staticDurationSeconds: parseDurationSeconds\(route\?\.staticDuration\),\s+encodedPolyline,/, 'preview response must expose the Google route geometry to the mobile map')
assert.match(html, /Trasa Google · mapa OSM/, 'route and map sources must be clear')
assert.match(html, /if \(screen === 'vehicle'\) window\.requestAnimationFrame\(mountRouteHeroMap\)/, 'route map must be remounted after the route screen becomes visible')
assert.match(html, /new ResizeObserver/, 'a hidden route screen must wait for a real map canvas size')
assert.match(html, /bounds\.width < 40 \|\| bounds\.height < 40/, 'zero-size hidden canvases must not initialize Leaflet prematurely')
assert.doesNotMatch(html, /preview\?\.mapDataUrl\) \{/, 'schematic SVG fallback must not be rendered as if it were a real map')
assert.match(html, /pwa\.js\?v=20261207-route-map-geometry-v3/, 'mobile must request the refreshed PWA bootstrap')
assert.match(pwa, /20261207-route-map-geometry-v3/, 'PWA bootstrap must refresh installed phones')
assert.match(serviceWorker, /olvend-v321-route-map-geometry/, 'service worker cache must be bumped')

console.log('PASS: next stop uses a real route map and completed stops show planned, actual and delta minutes')
