import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const html = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const pwa = fs.readFileSync(new URL('../pwa.js', import.meta.url), 'utf8')
const serviceWorker = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8')
const moduleScript = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].at(-1)?.[1]

assert.ok(moduleScript, 'mobile.html must contain its module script')
new vm.SourceTextModule(moduleScript, { identifier:'mobile.html' })

const helperStart = html.indexOf('    function getNavigationPlatform(')
const helperEnd = html.indexOf('    function getRouteHeroOrigin(', helperStart)
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'navigation URL helpers must exist')

const context = vm.createContext({
  navigator:{ userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)', platform:'iPhone', maxTouchPoints:5 },
  getRouteStopTitle:() => 'Testovací zastávka',
  getRouteStopAddress:() => 'Testovací 1 · Brno',
  els:{ navigationSheet:null }
})
vm.runInContext(html.slice(helperStart, helperEnd), context)

const stop = { latitude:49.1951, longitude:16.6068 }
assert.equal(context.getNavigationPlatform(), 'ios', 'iPhone must be recognized as iOS')
assert.equal(context.getNavigationPlatform({ userAgent:'Mozilla/5.0', platform:'MacIntel', maxTouchPoints:5 }), 'ios', 'iPad desktop mode must be recognized as iOS')
assert.equal(context.getNavigationPlatform({ userAgent:'Mozilla/5.0 (Linux; Android 15)', platform:'Linux armv8l', maxTouchPoints:5 }), 'android', 'Android must be recognized')

const ios = context.buildNavigationTargets(stop, 'ios')
assert.match(ios.system, /^https:\/\/www\.google\.com\/maps\/dir\//, 'iOS primary navigation must stay on Google Maps')
assert.doesNotMatch(ios.system, /^geo:/, 'iOS must never receive the Android geo scheme')
assert.match(ios.googleApp, /^comgooglemaps:\/\//, 'iOS Google Maps action must target the installed app first')
assert.match(ios.google, /^https:\/\/www\.google\.com\/maps\/dir\//, 'Google Maps must have a universal HTTPS fallback')
assert.match(ios.google, /travelmode=driving&dir_action=navigate/, 'Google fallback must retain driving navigation mode')
assert.match(ios.apple, /^https:\/\/maps\.apple\.com\//, 'Apple Maps must remain available only as an explicit alternative')

const android = context.buildNavigationTargets(stop, 'android')
assert.match(android.system, /^geo:/, 'Android system navigation must retain the native geo scheme')
const desktop = context.buildNavigationTargets(stop, 'other')
assert.match(desktop.system, /^https:\/\/www\.google\.com\/maps\/dir\//, 'other devices must receive a safe web URL')

assert.match(html, /\(app === 'google' \|\| app === 'system'\) && platform === 'ios'/, 'the primary iOS action must use Google Maps')
assert.match(html, /launchNavigationWithFallback\(targets\.googleApp, targets\.google\)/, 'iOS Google Maps must fall back to the web instead of an app store')
assert.match(html, /pwa\.js\?v=20261207-route-map-geometry-v3/, 'mobile must request the refreshed PWA bootstrap')
assert.match(pwa, /20261207-route-map-geometry-v3/, 'PWA bootstrap must refresh installed phones')
assert.match(serviceWorker, /olvend-v321-route-map-geometry/, 'service worker cache must be bumped')

console.log('PASS: iPhone, iPad and Android navigation targets are platform-safe with Google Maps fallback')
