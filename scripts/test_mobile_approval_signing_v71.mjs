import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const html = readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const serviceWorker = readFileSync(new URL('../sw.js', import.meta.url), 'utf8')

assert.match(html, /K podpisu a dokumenty/)
assert.match(html, /loadApprovalSigning\(\)/)
assert.match(html, /approval_steps_v71/)
assert.match(html, /approval_case_documents_v71/)
assert.match(html, /data-mobile-approval-step/)
assert.match(html, /openMobileApprovalSigning/)
assert.match(html, /openApprovalDocument/)
assert.match(html, /approval-document-signing/)
assert.match(html, /state\.activeSigningMode === 'approval'/)
assert.match(html, /assigned_employee_id', state\.employee\.id/)
assert.match(html, /signingPdfUrl\('approval-documents', document\)/)
assert.match(html, /window\.open\('about:blank', '_blank'\)/)
assert.match(serviceWorker, /const CACHE_NAME = 'olvend-v[0-9]+-[^']+'/)
assert.match(serviceWorker, /'\.\/mobile\.html'/)

console.log('mobile approval signing v71: ok')
