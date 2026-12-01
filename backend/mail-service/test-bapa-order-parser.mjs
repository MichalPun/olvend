import assert from 'node:assert/strict'
import { looksLikeBapaOrderEmail, parseBapaOrderEmail } from './bapa-order-parser.mjs'

const html = `
  <h1>Bapa - Potvrzení objednávky z www.bapa.cz</h1>
  <div>Číslo objednávky I757311</div>
  <div>Datum objednávky: 30.11.2026 12:52</div>
  <div>Datum dodání 02.12.2026</div>
  <table>
    <tr><th>Název produktu</th><th>Množství</th><th>Cena/jednotka</th><th>Daň</th><th>Mezisoučet</th></tr>
    <tr><td>Chicken Strips 224g 40100625</td><td>25</td><td>33,90 Kč</td><td>101,75 Kč</td><td>949,25 Kč</td></tr>
    <tr><td>Snack Debrecin 140g 40300017</td><td>65</td><td>25,99 Kč</td><td>202,80 Kč</td><td>1892,15 Kč</td></tr>
    <tr><td>Snack Hamka 146g 40300014</td><td>25</td><td>27,30 Kč</td><td>82,00 Kč</td><td>764,50 Kč</td></tr>
    <tr><td>Snack Mlska 144g 40300001</td><td>65</td><td>23,90 Kč</td><td>186,55 Kč</td><td>1740,05 Kč</td></tr>
    <tr><td>Snack Pořízek 136g 40300002</td><td>65</td><td>28,40 Kč</td><td>221,65 Kč</td><td>2067,65 Kč</td></tr>
    <tr><td>Nuget 185g 40100614</td><td>25</td><td>28,95 Kč</td><td>86,75 Kč</td><td>810,50 Kč</td></tr>
    <tr><td>Cestovatel bez kompromisů 240g 40000084</td><td>5</td><td>33,90 Kč</td><td>20,35 Kč</td><td>189,85 Kč</td></tr>
  </table>
  <div>Celkem 8413,95 Kč</div>`

const original = {
  subject: 'Potvrzeni objednavky I757311 z www.bapa.cz',
  from: { value: [{ address: 'web.objednavka@bapa.cz' }] },
  html
}
assert.equal(looksLikeBapaOrderEmail(original), true)
assert.deepEqual(parseBapaOrderEmail(original), {
  supplier: 'BAPA s.r.o.',
  external_order_number: 'I757311',
  order_date: '2026-11-30',
  delivery_date: '2026-12-02',
  total_amount: 8413.95,
  currency: 'CZK',
  total_quantity: 275,
  items: [
    { supplier_item_code: '40100625', quantity: 25, unit_cost: 33.9 },
    { supplier_item_code: '40300017', quantity: 65, unit_cost: 25.99 },
    { supplier_item_code: '40300014', quantity: 25, unit_cost: 27.3 },
    { supplier_item_code: '40300001', quantity: 65, unit_cost: 23.9 },
    { supplier_item_code: '40300002', quantity: 65, unit_cost: 28.4 },
    { supplier_item_code: '40100614', quantity: 25, unit_cost: 28.95 },
    { supplier_item_code: '40000084', quantity: 5, unit_cost: 33.9 }
  ]
})

const forwarded = {
  subject: 'Fwd: potvrzení objednávky',
  from: [{ address: 'puncochar.m@olmika.cz' }],
  text: `Přeposlaná zpráva od BAPA\n${html.replace(/<[^>]+>/g, ' ')}`
}
assert.equal(parseBapaOrderEmail(forwarded)?.external_order_number, 'I757311')
assert.equal(parseBapaOrderEmail({ subject: 'Běžná faktura', text: 'Dodavatel BAPA, faktura 123' }), null)
assert.throws(
  () => parseBapaOrderEmail({ subject: 'Potvrzení objednávky BAPA', text: 'BAPA Číslo objednávky I999999' }),
  /chybí datum objednávky, datum dodání, položky/
)

console.log('BAPA order parser tests passed')
