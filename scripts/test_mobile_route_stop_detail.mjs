import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const html = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const moduleScript = html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1]

assert.ok(moduleScript, 'mobile.html must contain its inline module script')
new vm.SourceTextModule(moduleScript, { identifier: 'mobile.html' })

assert.match(html, /data-screen="route-stop"/, 'Mobil musí mít samostatný detail lokality')
assert.match(html, /function renderRouteStopDetail\(\)/, 'Detail lokality musí mít vlastní renderer')
assert.match(html, /getRouteLocationStops\(plan, stop\)/, 'Detail musí seskupit všechny automaty stejné lokality')
assert.match(html, /data-route-action="open-machine-card"/, 'Z detailu lokality se musí nejdřív otevřít trvalá karta automatu')
assert.match(html, /if \(action === 'open-machine-card'\) return openRouteMachineCard\(stopId\)/,
  'Výběr automatu musí otevřít kartu bez zahájení návštěvy')
assert.match(html, /const workAction = completed \? 'view-stop' : 'open-machine'/,
  'Teprve tlačítko picklistu na kartě musí spustit původní pracovní tok')
assert.match(html, /state\.activeRouteLocationStopId = stop\.id[\s\S]{0,180}openRouteStopDetail\(stop\.id, \{ refreshMeta:false \}\)/,
  'Po dokončení automatu se musí aplikace vrátit na detail stejné lokality')
assert.match(html, /Dokončit zastávku a pokračovat/, 'Po dokončení všech automatů musí být zřejmý další krok')
assert.match(html, /pwa\.js\?v=20261215-machine-card-v1/, 'Produkční telefony musí načíst novou kartu bez staré PWA cache')
assert.doesNotMatch(html, /route-stop-machine-card-copy[\s\S]{0,350}(jídelna|kuchyňka|room_snapshot)/i,
  'Karta automatu nesmí vymýšlet neevidovanou místnost')

console.log('PASS: route arrival opens a real multi-machine location detail before the existing picklist')
