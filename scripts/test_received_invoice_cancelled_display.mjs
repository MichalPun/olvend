import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

test('zrušené duplicity zůstanou v evidenci, ale nezobrazují dluh ani prodlení', async () => {
  const script=await readFile(new URL('../received-invoices.js',import.meta.url),'utf8')
  const rows=[
    {internal_number:'DUP-PF-1',status:'cancelled',payment_status:'cancelled',operational_remaining_amount:12100,due_date:'2026-11-17'},
    {internal_number:'PF-2',status:'settled',payment_status:'paid',operational_remaining_amount:0,due_date:'2026-11-17'},
    {internal_number:'PF-3',status:'ready_for_payment',payment_status:'unpaid',operational_remaining_amount:800,due_date:'2026-11-17'}
  ]
  const elements=new Map()
  const code=script.slice(script.indexOf('const paymentMap'),script.indexOf('function matchesIntakeTab'))
  const api=runInNewContext(code+`\n;({dueMarkup,invoicePaymentBadge,isOverdue,remainingAmount,
    renderMetrics,renderInvoiceTabCounts,matchesTab,setTab:tab=>activeTab=tab})`,{
    rows,invoiceAging:null,intakeRows:[],activeTab:'all',today:new Date('2026-12-22T12:00:00'),
    escapeHtml:String,date:String,money:String,integer:String,
    $:id=>{if(!elements.has(id))elements.set(id,{});return elements.get(id)}
  })
  assert.match(api.invoicePaymentBadge(rows[0]),/Zrušená duplicita/)
  assert.doesNotMatch(api.dueMarkup(rows[0]),/po splatnosti|deadline/)
  assert.equal(api.remainingAmount(rows[0]),0)
  assert.equal(api.isOverdue(rows[0]),false)
  assert.equal(api.matchesTab(rows[0]),true)
  api.setTab('open')
  assert.equal(api.matchesTab(rows[0]),false)
  assert.equal(api.matchesTab(rows[2]),true)
  assert.match(api.invoicePaymentBadge(rows[1]),/Zaplaceno/)
  assert.match(api.dueMarkup(rows[2]),/po splatnosti/)
  api.renderMetrics()
  api.renderInvoiceTabCounts()
  assert.equal(elements.get('metricOverdue').textContent,'800')
  assert.equal(elements.get('invoiceTabOpenCount').textContent,'1')
  assert.equal(elements.get('invoiceTabAllCount').textContent,'3')
})
