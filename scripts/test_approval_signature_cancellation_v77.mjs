import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const [signing, migration] = await Promise.all([
  readFile(new URL('approval-signing.html', root), 'utf8'),
  readFile(new URL('database/approval_signature_case_cancellation_v77.sql', root), 'utf8')
])

assert.match(signing, /activeTab='active'/)
assert.match(signing, /\['rejected','cancelled'\]\.includes\(c\.state\)/)
assert.match(signing, /Stáhnout z podpisu/)
assert.match(signing, /Důvod stažení dokumentu z podpisu/)
assert.match(signing, /cancel_signature_case_v71/)

assert.match(migration, /signature_invalidated/)
assert.match(migration, /status in \('pending','signed','approved'\)/)
assert.match(migration, /state='cancelled'/)
assert.match(migration, /signatures_invalidated/)
assert.match(migration, /Dokonceny podpisovy spis nelze stahnout/)

console.log('Approval signature cancellation v77 checks passed.')
