import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { documentSeriesYearInPrague, firstAnnualDocumentSeriesYear } from '../document-series.mjs'

const page = process.argv[2] || new URL('../issued-invoices.html', import.meta.url)
const source = readFileSync(page, 'utf8')

function sourceBetween(first, next) {
  const start = source.search(new RegExp('    (?:async )?function ' + first + '\\('))
  const end = source.indexOf('function ' + next + '(', start + 1)
  assert.ok(start >= 0 && end > start, `Missing ${first} or ${next}`)
  return source.slice(start, source.lastIndexOf('\n', end))
}

const sample = [
  { id: 1, number: 'FV270001', document_type: 'invoice' },
  { id: 2, number: 'Z270001', document_type: 'advance_invoice' },
  { id: 3, number: 'DV270001', document_type: 'credit_note', note: '[rada:DV270001] Vrácené zboží & obal' },
  { id: 4, number: 'UV270001', document_type: 'cash_receipt' },
  { id: 5, number: 'DV270002', document_type: 'credit_note', amount: -121, status: 'paid', currency: 'EUR', exchangeRate: 25.1234 },
  { id: 6, number: 'UV270002', document_type: 'cash_receipt', currency: 'EUR', exchangeRate: 25.1234 }
].map((row) => ({ issued_at: '2027-01-04T00:00:00+01:00', customer_name: 'Zkušební odběratel & syn', ...row }))

const downloads = []
const exported = []
const notices = []
const scope = {
  documents: sample, documentSeriesYearInPrague, firstAnnualDocumentSeriesYear,
  documentNumber: row => row.number,
  extractMeta: row => ({
    currency: row.currency || 'CZK', exchangeRate: row.exchangeRate,
    dueDate: row.document_type === 'advance_invoice' ? '2027-01-12' : null,
    taxableSupplyDate: row.document_type === 'advance_invoice' ? null : row.testTaxDate || '2027-01-05'
  }),
  documentCustomer: row => ({ name: row.customer_name }),
  customerBillingAddress: () => 'Zkušební 1, 123 45 Obec',
  documentTypeMeta: type => ({ label: ({ invoice: 'Faktura', advance_invoice: 'Zálohová faktura', credit_note: 'Dobropis' })[type] }),
  currentVatMode: () => 'domestic', taxVatRate: rate => rate,
  roundMoney: value => Math.round(value * 100) / 100,
  rowAmounts: row => {
    const sign = row.amount < 0 ? -1 : 1
    return { total: 121 * sign, vatRows: [{ rate: 21, net: 100 * sign, vat: 21 * sign, gross: 121 * sign }], rounding: 0 }
  },
  invoiceItems: () => [{ productName: 'Káva & čaj', unitPrice: 50, vatRate: 21, quantity: 2 }],
  todayIso: () => '2026-12-31',
  moneyExportFrom: { value: '2027-01-01' }, moneyExportTo: { value: '2027-01-31' }, moneyExportScope: { value: 'all' },
  ensureMoneyExportPeriod: () => {},
  markMoneyS3Exported: async rows => { exported.push(Array.from(rows, row => row.id)) },
  downloadTextFile: (name, xml) => downloads.push({ name, xml }),
  renderRows: () => {}, setStatus: (message, kind) => notices.push({ message, kind })
}
const api = runInNewContext(
  sourceBetween('moneyS3Number', 'formatDate') +
  sourceBetween('cleanNote', 'extractSeriesNumber') +
  sourceBetween('moneyS3VatXml', 'markMoneyS3Exported') +
  sourceBetween('exportMoneyS3', 'moneyPresetBounds') +
  sourceBetween('moneyPeriodRows', 'loadPage') +
  '\n({ moneyS3BatchXml, exportMoneyS3, exportMoneyS3Period })',
  scope
)

await api.exportMoneyS3Period(false)
await api.exportMoneyS3Period(true)
assert.deepEqual(exported, [[2, 3, 5, 1], [4, 6]])
const [invoices, receipts] = downloads
assert.match(invoices.name, /money-s3-vystavene-faktury/)
assert.match(receipts.name, /money-s3-prodejky/)
assert.match(invoices.xml, /HospRokOd="2027-01-01"[^>]+ExpZkratka="_FV"/)
assert.match(receipts.xml, /HospRokOd="2027-01-01"[^>]+ExpZkratka="_S"/)

function record(xml, element, numberTag, number) {
  const match = xml.split(`<${element}>`).find(part => part.trimStart().startsWith(`<${numberTag}>${number}</${numberTag}>`))
  assert.ok(match, `Missing ${number}`)
  return match.split(`</${element}>`)[0]
}
const advance = record(invoices.xml, 'FaktVyd', 'Doklad', 'Z270001')
assert.match(advance, /<Druh>L<\/Druh><Dobropis>0<\/Dobropis>/)
assert.match(advance, /<ZpusobUctovani>1<\/ZpusobUctovani>/)
assert.doesNotMatch(advance, /<PlnenoDPH>|<PredKontac>|<KodDPH>|<Typ>/)
assert.match(record(invoices.xml, 'FaktVyd', 'Doklad', 'FV270001'), /<Druh>N<\/Druh><Dobropis>0<\/Dobropis>/)
const credit = record(invoices.xml, 'FaktVyd', 'Doklad', 'DV270001')
assert.match(credit, /<Dobropis>1<\/Dobropis>/)
assert.match(credit, /<Poznamka>Vrácené zboží &amp; obal<\/Poznamka>/)
assert.match(credit, /<Zaklad22>-100\.00<\/Zaklad22>[\s\S]*<DPH22>-21\.00<\/DPH22>/)
assert.match(credit, /<Celkem>-121\.00<\/Celkem>/)
assert.match(credit, /<Proplatit>121\.00<\/Proplatit>/)
const foreignCredit = record(invoices.xml, 'FaktVyd', 'Doklad', 'DV270002')
assert.match(foreignCredit, /<Proplatit>0\.00<\/Proplatit>/)
assert.match(foreignCredit, /<Celkem>-3039\.93<\/Celkem>/)
assert.match(foreignCredit, /<Valuty><Mena><Kod>EUR<\/Kod><Mnozstvi>1<\/Mnozstvi><Kurs>25\.1234<\/Kurs>/)
assert.match(foreignCredit, /<Celkem>-121\.00<\/Celkem><\/Valuty>/)
assert.doesNotMatch(invoices.xml, /UV270001|SeznamProdejka/)

const receipt = record(receipts.xml, 'Prodejka', 'CisloDokla', 'UV270001')
assert.match(receipt, /<DRada>UVrr<\/DRada>/)
assert.match(receipt, /<Polozka>[\s\S]*<Nazev>Káva &amp; čaj<\/Nazev>[\s\S]*<PocetMJ>2\.000<\/PocetMJ>/)
assert.match(receipt, /<Celkem>121\.00<\/Celkem>/)
const foreignReceipt = record(receipts.xml, 'Prodejka', 'CisloDokla', 'UV270002')
assert.match(foreignReceipt, /<Celkem>3039\.93<\/Celkem>/)
assert.match(foreignReceipt, /<Valuty>50\.0000<\/Valuty>/)
assert.doesNotMatch(receipts.xml, /FV270001|<FaktVyd>/)
assert.throws(() => api.moneyS3BatchXml([sample[0], sample[3]]), /samostatné XML přenosy/)

await api.exportMoneyS3(sample[3])
assert.deepEqual(exported.at(-1), [4])
assert.match(downloads.at(-1).xml, /<CisloDokla>UV270001<\/CisloDokla>/)
const beforeMissingRate = downloads.length
await api.exportMoneyS3({ ...sample[3], currency: 'EUR' })
assert.equal(downloads.length, beforeMissingRate)
assert.equal(notices.at(-1).kind, 'error')

const december = { ...sample[0], issued_at: '2027-01-01T10:00:00+01:00', testTaxDate: '2026-12-31' }
const january = { ...sample[0], id: 8, number: 'FV270002', testTaxDate: '2027-01-04' }
const decemberXml = api.moneyS3BatchXml([december])
const januaryXml = api.moneyS3BatchXml([january])
assert.match(decemberXml, /HospRokOd="2026-01-01"/)
const decemberRecord = record(decemberXml, 'FaktVyd', 'Doklad', 'FV270001')
assert.match(decemberRecord, /<Vystaveno>2027-01-01<\/Vystaveno><DatUcPr>2026-12-31<\/DatUcPr>/)
assert.match(decemberRecord, /<PlnenoDPH>2026-12-31<\/PlnenoDPH>/)
assert.doesNotMatch(decemberRecord, /<Rada>|<CisRada>/)
assert.match(januaryXml, /HospRokOd="2027-01-01"/)
assert.match(record(januaryXml, 'FaktVyd', 'Doklad', 'FV270002'), /<Rada>FVrr<\/Rada><CisRada>2<\/CisRada>/)

scope.documents = [december, january]
scope.moneyExportFrom.value = '2026-12-01'
scope.moneyExportTo.value = '2027-01-31'
const beforeTwoYears = { downloads: downloads.length, exports: exported.length }
await api.exportMoneyS3Period(false)
assert.deepEqual({ downloads: downloads.length, exports: exported.length }, beforeTwoYears)
assert.equal(notices.at(-1).kind, 'error')
assert.match(notices.at(-1).message, /v jednom účetním roce/)

if (process.argv[3]) {
  writeFileSync(join(process.argv[3], invoices.name), invoices.xml)
  writeFileSync(join(process.argv[3], receipts.name), receipts.xml)
}

process.stdout.write('Money issued documents: types, signs, currencies, individual export and batch separation passed.\n')
