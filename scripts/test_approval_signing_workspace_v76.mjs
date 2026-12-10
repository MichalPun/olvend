import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const [signing, center, sidebar, serviceWorker] = await Promise.all([
  readFile(new URL('approval-signing.html', root), 'utf8'),
  readFile(new URL('approval-center.html', root), 'utf8'),
  readFile(new URL('sidebar.js', root), 'utf8'),
  readFile(new URL('sw.js', root), 'utf8')
])

assert.match(signing, /<div class="layout">/)
assert.match(signing, /<aside class="sidebar"><\/aside>/)
assert.match(signing, /<script src="\.\/sidebar\.js\?v=20261210documents"><\/script>/)
assert.match(signing, /<h1>Dokumenty a podpisy<\/h1>/)
assert.match(signing, /data-tab="active">Aktivní/)
assert.match(signing, /data-tab="mine">Čeká na mě/)
assert.match(signing, /data-tab="completed">Dokončené/)
assert.match(signing, /data-tab="history">Historie/)
assert.match(signing, /id="searchInput"/)
assert.match(signing, /document\.querySelectorAll\('\[data-tab\]'\)/)
assert.match(signing, /els\.search\.addEventListener\('input'/)
assert.match(signing, /id="cancelCaseBtn"/)
assert.match(signing, /cancel_signature_case_v71/)
assert.match(signing, /Podpis zneplatněn/)
assert.match(signing, /Staženo z podpisu/)

assert.match(sidebar, /"approval-signing\.html"/)
assert.match(sidebar, /key: "approval-signing", href: "approval-signing\.html", label: "Dokumenty a podpisy"/)
assert.doesNotMatch(center, /href="approval-signing\.html">K podpisu<\/a>/)
assert.match(serviceWorker, /olvend-v333-documents-and-signatures-workspace/)

console.log('Approval signing workspace v76 checks passed.')
