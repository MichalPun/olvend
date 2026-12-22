import assert from 'node:assert/strict'
import fs from 'node:fs'
import { runInNewContext } from 'node:vm'

const js=fs.readFileSync(new URL('../payment-orders.js',import.meta.url),'utf8')
const html=fs.readFileSync(new URL('../payment-orders.html',import.meta.url),'utf8')
const sql=fs.readFileSync(new URL('../database/finance_payment_batch_edit_v34.sql',import.meta.url),'utf8')

assert.match(js,/finance_update_payment_batch_v3/)
assert.match(js,/editingBatchId/)
assert.match(js,/Upravit/)
assert.match(js,/Původní soubor už nepoužívejte/)
assert.match(html,/reviewActionNotice/)
assert.match(html,/payment-orders\.js\?v=\S+/)
assert.match(sql,/status not in \('draft','ready'\)/)
assert.match(sql,/exported_at=null/)
assert.match(sql,/revision=coalesce\(revision,1\)\+1/)
assert.match(sql,/delete from public\.finance_payment_batch_items\s+where batch_id=p_batch_id and status='prepared'/)
assert.match(sql,/status='in_payment_batch'/)
assert.match(sql,/revoke all on function public\.finance_update_payment_batch_v3/)

const liabilitiesJs=fs.readFileSync(new URL('../liabilities.js',import.meta.url),'utf8')
const orderMarkup={}
const renderSource=liabilitiesJs.slice(liabilitiesJs.indexOf('function renderOrders()'),liabilitiesJs.indexOf('\nfunction ',liabilitiesJs.indexOf('function renderOrders()')+1))
runInNewContext(`${renderSource}\nrenderOrders()`,{
  orders:[
    { id:16, batch_number:'HP-2026-0012', status:'ready', title:'Platby prosinec', revision:2, exported_at:'2026-12-22T12:00:00Z' },
    { id:15, batch_number:'HP-2026-0011', status:'draft' },
    { id:14, batch_number:'HP-2026-0010', status:'processed' },
    { id:13, batch_number:'HP-2026-0009', status:'authorized' }
  ],
  preview:false,$:()=>orderMarkup,escapeHtml:String,date:String,integer:String,money:String,badge:()=>'',orderMap:{}
})
assert.match(orderMarkup.innerHTML,/href="payment-orders.html\?edit=16"/)
assert.match(orderMarkup.innerHTML,/href="payment-orders.html\?edit=15"/)
assert.doesNotMatch(orderMarkup.innerHTML,/\?edit=(14|13)/)
assert.match(orderMarkup.innerHTML,/Platby prosinec · revize 2/)
assert.match(orderMarkup.innerHTML,/Stažen/)
assert.match(orderMarkup.innerHTML,/Ještě nestažen/)

const editingSource=js.slice(js.indexOf('async function loadClosedItemReferences'),js.indexOf('\n\nasync function load()'))
const validationSource=js.slice(js.indexOf('function reviewErrors()'),js.indexOf('\nfunction renderReviewSummary()'))
const startup=js.slice(js.lastIndexOf('load().then('))
const selected=new Map()
const fields=new Map()
const notices=[]
const ctx={
  URL,location:{href:'https://olvend.example/payment-orders.html?edit=16'},
  $:id=>{if(!fields.has(id))fields.set(id,{});return fields.get(id)},
  load:async()=>true,
  getBatch:async id=>{
    assert.equal(id,16)
    return {
      batch:{ id, status:'ready', batch_number:'HP-2026-0012' },
      items:[
        { invoice_id:44, amount:600, status:'prepared', requested_execution_date:'2026-12-22' },
        { liability_id:146, amount:10000, status:'prepared', requested_execution_date:'2026-12-22' }
      ]
    }
  },
  supabase:{from:table=>{
    assert.equal(table,'finance_liability_overview_v1')
    return { select:()=>({ in:async (_,ids)=>{
      assert.equal(String(ids),'146')
      return { data:[{ id:146, internal_number:'ZA26146' }],error:null }
    } }) }
  }},
  candidates:[{ target_type:'invoice',target_id:44,reference:'FP44',actual_remaining_amount:600,active_order_count:1 }],
  canEditBatch:row=>row.status==='ready',keyOf:row=>`${row.target_type}:${row.target_id}`,
  selected,editingSourceDrafts:new Map(),editingBatchId:null,editingBatchNumber:'',
  cloneDraft:item=>({...item}),date:String,reviewRows:()=>[...selected.values()],today:()=> '2026-12-22',
  setView:page=>{ctx.openedView=page},renderAll:()=>{},setStatus:message=>notices.push(message),
  setTimeout:()=>{},validateRbPayment:()=>{}
}
await runInNewContext(`${editingSource}\n${validationSource}\n${startup}`,ctx)
assert.equal(ctx.editingBatchId,16)
assert.equal(ctx.openedView,'invoice')
assert.equal(selected.size,2)
assert.equal(selected.get('invoice:44').maximum,600)
assert.equal(selected.get('liability:146').maximum,0)
const check=runInNewContext(validationSource+'\nreviewErrors',ctx)
assert.equal(check()[0],'ZA26146: doklad už nemá otevřený zůstatek. Odeberte ho z příkazu.')
selected.delete('liability:146')
assert.equal(check().length,0)
assert.match(notices[0],/Upravujete příkaz HP-2026-0012/)

console.log('Payment order edit v34 and direct editor entry checks passed.')
