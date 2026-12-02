import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const html = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const pwa = fs.readFileSync(new URL('../pwa.js', import.meta.url), 'utf8')
const serviceWorker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8')
const moduleScript = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].at(-1)?.[1]

assert.ok(moduleScript, 'mobile.html must contain its module script')
new vm.SourceTextModule(moduleScript, { identifier:'mobile.html' })

const shiftStateStart = html.indexOf('    function renderShiftState()')
const shiftStateEnd = html.indexOf('    function renderWorkSummary()', shiftStateStart)
const shiftState = html.slice(shiftStateStart, shiftStateEnd)
assert.ok(shiftStateStart >= 0 && shiftStateEnd > shiftStateStart, 'shift state renderer must be found')
assert.match(shiftState, /selectedVehicleId = day\?\.vehicle_id \|\| plan\?\.vehicle_id \|\| els\.vehicleSelect\?\.value/, 'today vehicle must come only from an explicit daily selection or route')
assert.doesNotMatch(shiftState, /\|\| state\.vehicles\.find\(\(item\) => String\(item\.assigned_employee_id/, 'long-term employee assignment must not masquerade as today vehicle')
assert.match(shiftState, /recommendedVehicle/, 'long-term assignment may remain a clearly labelled recommendation')

const pickerStart = html.indexOf('    function renderVehiclePicker()')
const pickerEnd = html.indexOf('    function openVehiclePicker()', pickerStart)
const picker = html.slice(pickerStart, pickerEnd)
assert.match(picker, /orderedVehicles\.map/, 'picker must render the complete active vehicle collection')
assert.match(picker, /Dlouhodobě přiřazené · lze změnit/, 'recommended vehicle must be explicitly changeable')
assert.match(html, /Vybrat skutečné vozidlo/, 'unrouted shift must ask for the actual vehicle')
assert.match(html, /pwa\.js\?v=20261202-unrouted-vehicle-choice-v1/, 'mobile must request the refreshed PWA bootstrap')
assert.match(pwa, /20261202-unrouted-vehicle-choice-v1/, 'PWA bootstrap must refresh installed phones')
assert.match(serviceWorker, /olvend-v312-unrouted-vehicle-choice/, 'service worker cache must be bumped')

console.log('PASS: unrouted shifts require an explicit actual vehicle choice while keeping the assigned car as a recommendation')
