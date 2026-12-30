import { attachmentRank, evidenceRows, isPdfAttachment, moneyReceivedBatchXml, packageReadme, safeFileName } from '../backend/supabase/functions/accountant-package-export/export-core.mjs'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const assert = {
  equal(actual, expected) { if (actual !== expected) throw new Error(`Očekáváno ${JSON.stringify(expected)}, obdrženo ${JSON.stringify(actual)}`) },
  match(actual, pattern) { if (!pattern.test(actual)) throw new Error(`Hodnota neodpovídá ${pattern}`) },
  doesNotMatch(actual, pattern) { if (pattern.test(actual)) throw new Error(`Hodnota neočekávaně odpovídá ${pattern}`) },
}
const test = (name, callback) => { callback(); globalThis.console?.log?.(`✓ ${name}`) }

const invoice = {
  id: 615,
  internal_number: 'FP260584',
  supplier_name: 'DEKOS R, s.r.o.',
  supplier_company_id: '25097733',
  supplier_tax_id: 'CZ25097733',
  document_number: '2026036928',
  document_type: 'invoice',
  issue_date: '2026-11-19',
  taxable_date: '2026-11-19',
  due_date: '2026-12-03',
  source_received_at: '2026-11-28T10:00:00Z',
  currency: 'CZK',
  exchange_rate: 1,
  net_amount: 12457.85,
  vat_amount: 2616.15,
  total_amount: 15074,
  variable_symbol: '2026036928',
  category: 'Spotřební materiál',
  operational_summary: 'Papírové pohárky a plastová víčka.',
  payment_status: 'unpaid',
  requires_physical_receipt: true,
}

const lines = new Map([['615', [{
  line_number: 1,
  description: 'Kelímek 250 ml',
  quantity: 50,
  unit_code: 'bal',
  unit_price_net: 80,
  net_amount: 4000,
  vat_rate: 21,
  vat_amount: 840,
  total_amount: 4840,
}]]])

test('vytvoří nativní Money S3 FaktPrij bez MD/D předkontace', () => {
  const xml = moneyReceivedBatchXml([invoice], lines, { company_name: 'OLMIKA s.r.o.', ico: '04579968', dic: 'CZ04579968' }, '2026-11-29')
  assert.match(xml, /<SeznamFaktPrij><FaktPrij>/)
  assert.match(xml, /<Doklad>FP260584<\/Doklad>/)
  assert.match(xml, /<PrijatDokl>2026036928<\/PrijatDokl>/)
  assert.match(xml, /<ICO>25097733<\/ICO>/)
  assert.match(xml, /<SeznamPolozek><Polozka>/)
  assert.match(xml, /<Ucet>BÚRB<\/Ucet>/)
  assert.doesNotMatch(xml, /<Typ>/)
  assert.doesNotMatch(xml, /SLUŽBY|ZBOŽÍ/)
  assert.doesNotMatch(xml, /<PredKontac>/)
  assert.doesNotMatch(xml, /<UcetMD>/)
  assert.doesNotMatch(xml, /<UcetD>/)
})

test('kontrolní Excel používá stejné evidenční číslo jako PDF a Money', () => {
  const rows = evidenceRows([invoice], new Map([['615', { stamped: true, fileName: 'FP260584-DEKOS-evidence.pdf' }]]))
  assert.equal(rows[0]['Evidenční číslo OLVEND / Money'], 'FP260584')
  assert.equal(rows[0]['Razítko evidence'], 'ANO')
})

test('README výslovně říká, že MD/D doplní účetní', () => {
  assert.match(packageReadme('UCT-20261129-001', 16, ['OLVEND_prijate_2026.xml']), /nevyplňuje MD\/D/i)
})

test('bezpečně čistí názvy souborů pro Windows', () => {
  assert.equal(safeFileName('FP260584 · DEKOS R, s.r.o..pdf'), 'FP260584-DEKOS-R-s.r.o..pdf')
})

test('finalizace balíčku zapisuje audit do skutečných sloupců finance_invoice_events', () => {
  for (const migration of [
    '../database/accountant_portal_exports_v23.sql',
    '../database/accountant_portal_export_audit_fix_v25.sql',
  ]) {
    const sql = readFileSync(fileURLToPath(new URL(migration, import.meta.url)), 'utf8')
    assert.match(sql, /finance_invoice_events\s*\(invoice_id,event_type,note,metadata,actor_user_id\)/)
    assert.doesNotMatch(sql, /finance_invoice_events\s*\(invoice_id,event_type,detail,created_by\)/)
  }
})

test('k Money XML nebo ISDOC upřednostní existující PDF fakturu', () => {
  const pdf = { file_name: 'doklad.PDF', mime_type: 'application/octet-stream' }
  const xml = { file_name: 'doklad.xml', mime_type: 'application/xml' }
  const isdoc = { file_name: 'doklad.isdoc', mime_type: 'application/octet-stream' }
  assert.equal(isPdfAttachment(pdf), true)
  assert.equal(isPdfAttachment(xml), false)
  assert.equal(attachmentRank(pdf) > attachmentRank(xml), true)
  assert.equal(attachmentRank(pdf) > attachmentRank(isdoc), true)
  assert.equal(attachmentRank({ file_name: 'email_head.pdf' }) < attachmentRank(xml), true)
})
