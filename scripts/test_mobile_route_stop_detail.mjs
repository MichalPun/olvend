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
assert.match(html, /Vstoupit do automatu/, 'Čekající automat musí mít jednoznačné hlavní tlačítko pro vstup')
assert.match(html, /Pokračovat v automatu/, 'Rozpracovaný automat musí mít jednoznačné tlačítko pro pokračování')
assert.match(html, /if \(action === 'open-machine-card'\) return openRouteMachineCard\(stopId\)/,
  'Výběr automatu musí otevřít kartu bez zahájení návštěvy')
assert.match(html, /const workAction = completed \? 'view-stop' : 'open-machine'/,
  'Teprve tlačítko picklistu na kartě musí spustit původní pracovní tok')
assert.match(html, /if \(locationStillOpen\) \{[\s\S]{0,220}openRouteStopDetail\(stop\.id, \{ refreshMeta:false \}\)/,
  'Po dokončení automatu se musí aplikace vrátit na detail lokality jen tehdy, když na ní zbývá další automat')
assert.match(html, /else \{[\s\S]{0,140}state\.activeRouteLocationStopId = null[\s\S]{0,100}openScreen\('vehicle'\)/,
  'Po posledním automatu na lokalitě se musí aplikace automaticky vrátit na trasu')
assert.doesNotMatch(html, /Dokončit zastávku a pokračovat/, 'Lokalita nesmí po posledním automatu vyžadovat prázdné potvrzení navíc')
assert.match(html, /pwa\.js\?v=20261216-location-flow-v1/, 'Produkční telefony musí načíst nový tok lokality bez staré PWA cache')
assert.doesNotMatch(html, /route-stop-machine-card-copy[\s\S]{0,350}(jídelna|kuchyňka|room_snapshot)/i,
  'Karta automatu nesmí vymýšlet neevidovanou místnost')

console.log('PASS: route arrival opens a real multi-machine location detail before the existing picklist')
