import { supabase } from './supabase.js'
import { createRbAboKpc, rbFileName, sha256Hex, validateRbPayment } from './rb-abo-export.mjs?v=20261123money-workspace-v1'

const $=id=>document.getElementById(id)
const preview=new URL(location.href).searchParams.get('preview')==='1'
const localIsoDate=value=>{const d=value||new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`}
const today=()=>localIsoDate(new Date())
const money=(v,c='CZK')=>new Intl.NumberFormat('cs-CZ',{style:'currency',currency:c,maximumFractionDigits:2}).format(Number(v||0))
const integer=v=>new Intl.NumberFormat('cs-CZ').format(Number(v||0))
const date=v=>v?new Intl.DateTimeFormat('cs-CZ').format(new Date(`${v}T12:00:00`)):'—'
const dateTime=v=>v?new Date(v).toLocaleString('cs-CZ',{dateStyle:'short',timeStyle:'short'}):'—'
const escapeHtml=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const keyOf=row=>`${row.target_type}:${row.target_id}`
const statusMap={draft:['Koncept',''],ready:['Připraveno pro RB','info'],uploaded:['Nahráno do RB','violet'],awaiting_authorization:['Čeká na autorizaci','warn'],authorized:['Autorizováno','info'],awaiting_bank_confirmation:['Čeká na banku','warn'],processed:['Provedeno','good'],cancelled:['Zrušeno','bad']}
const badge=(map,value)=>{const x=map[value]||[value||'—',''];return `<span class="badge ${x[1]}">${escapeHtml(x[0])}</span>`}

let candidates=[],batches=[],selected=new Map(),activeView='batches',editingBatchId=null,editingBatchNumber='',editingSourceDrafts=new Map()
function setStatus(text,type='',meta='Účet plátce 6544188002/5500'){$('statusText').textContent=text;$('statusMeta').textContent=meta;$('statusStrip').className=`status-strip ${type}`.trim()}
function defaultExecutionDate(row){return row.due_date&&row.due_date>=today()?row.due_date:today()}
function paymentDraft(row){
  const account=String(row.bank_account||'').includes('/')?String(row.bank_account):row.bank_account&&row.bank_code?`${row.bank_account}/${row.bank_code}`:String(row.bank_account||'')
  return {target_type:row.target_type,target_id:row.target_id,reference:row.reference,payee_name:row.payee_name||row.description,
    bank_account:account,bank_code:row.bank_code||'',amount:Number(row.actual_remaining_amount||0),maximum:Number(row.actual_remaining_amount||0),
    existing_order_count:Number(row.active_order_count||0),existing_order_amount:Number(row.active_ordered_amount||0),
    execution_date:defaultExecutionDate(row),variable_symbol:row.variable_symbol||'',constant_symbol:row.constant_symbol||'',specific_symbol:row.specific_symbol||'',message:row.payment_message||row.reference||''}
}
function daysTo(value){if(!value)return Infinity;return Math.ceil((new Date(`${value}T12:00:00`)-new Date(`${today()}T12:00:00`))/86400000)}
function cloneDraft(item){return {...item}}
function canEditBatch(row){return ['draft','ready'].includes(row.status)}
function filtered(){const q=$('searchInput').value.trim().toLowerCase(),due=$('dueFilter').value,type=['invoice','liability'].includes(activeView)?activeView:'invoice';return candidates.filter(r=>(Number(r.available_amount)>.009||editingSourceDrafts.has(keyOf(r)))&&r.target_type===type&&(!q||`${r.reference} ${r.payee_name} ${r.description} ${r.variable_symbol}`.toLowerCase().includes(q))&&(!due||(due==='overdue'?daysTo(r.due_date)<0:daysTo(r.due_date)>=0&&daysTo(r.due_date)<=Number(due))))}
function typeLabel(row){return row.target_type==='invoice'?'<span class="badge info">Faktura</span>':'<span class="badge violet">Závazek</span>'}
function renderCandidates(){
  const rows=filtered()
  $('candidateBody').innerHTML=rows.length?rows.map(row=>{const key=keyOf(row),draft=selected.get(key),source=editingSourceDrafts.get(key),maximum=Number(draft?.maximum??source?.maximum??row.actual_remaining_amount),orderCount=Number(row.active_order_count||0);return `<tr class="${draft?'selected':''}"><td><input class="check candidate-check" type="checkbox" data-key="${key}" ${draft?'checked':''}></td><td><span class="cell-main">${escapeHtml(row.reference)}</span><span class="cell-sub">${typeLabel(row)}</span></td><td><span class="cell-main">${escapeHtml(row.payee_name||'Bez názvu')}</span><span class="cell-sub">${escapeHtml(row.description||'')}</span></td><td>${date(row.due_date)}${daysTo(row.due_date)<0?'<span class="cell-sub" style="color:#b42318">Po splatnosti</span>':''}</td><td class="money">${money(row.actual_remaining_amount,row.currency)}</td><td class="money">${money(row.active_ordered_amount,row.currency)}${orderCount?`<span class="cell-sub" style="color:#b54708">${integer(orderCount)} ${orderCount===1?'jiný příkaz':'jiné příkazy'} · pouze upozornění</span>`:'<span class="cell-sub">Bez jiného příkazu</span>'}</td><td class="money">${money(maximum,row.currency)}</td><td><input class="field-control amount-input" data-key="${key}" type="number" min="0.01" step="0.01" max="${maximum}" value="${draft?draft.amount:maximum}" style="width:125px" ${draft?'':'disabled'}></td><td><span class="cell-main">${escapeHtml(row.bank_account?`${row.bank_account}${String(row.bank_account).includes('/')||!row.bank_code?'':`/${row.bank_code}`}`:'Doplnit účet')}</span><span class="cell-sub">VS ${escapeHtml(row.variable_symbol||'—')}</span></td></tr>`}).join(''):'<tr><td colspan="9"><div class="empty">Pro zvolené filtry nejsou žádné otevřené doklady k úhradě.</div></td></tr>'
  document.querySelectorAll('.candidate-check').forEach(input=>input.addEventListener('change',event=>{const row=candidates.find(item=>keyOf(item)===event.target.dataset.key);if(!row)return;if(event.target.checked)selected.set(keyOf(row),cloneDraft(editingSourceDrafts.get(keyOf(row))||paymentDraft(row)));else selected.delete(keyOf(row));renderAll()}))
  document.querySelectorAll('.amount-input').forEach(input=>input.addEventListener('input',event=>{const draft=selected.get(event.target.dataset.key);if(draft){draft.amount=Number(event.target.value||0);renderMetrics()}}))
}
function renderMetrics(){const available=candidates.reduce((s,r)=>s+Number(r.available_amount||0),0),selectedTotal=[...selected.values()].reduce((s,r)=>s+Number(r.amount||0),0),availableRows=candidates.filter(r=>Number(r.available_amount)>.009);$('metricAvailable').textContent=money(available);$('metricAvailableNote').textContent=`${integer(availableRows.length)} položek`;$('metricSelected').textContent=money(selectedTotal);$('metricSelectedNote').textContent=`${integer(selected.size)} položek`;$('metricMissing').textContent=integer(availableRows.filter(r=>!r.bank_account).length);$('metricBatches').textContent=integer(batches.filter(r=>r.status==='ready').length);$('metricWaiting').textContent=money(batches.filter(r=>['uploaded','awaiting_authorization','authorized','awaiting_bank_confirmation'].includes(r.status)).reduce((s,r)=>s+Number(r.total_amount||0),0));$('invoiceCandidateCount').textContent=integer(availableRows.filter(r=>r.target_type==='invoice').length);$('liabilityCandidateCount').textContent=integer(availableRows.filter(r=>r.target_type==='liability').length);$('batchCountTab').textContent=integer(batches.length);$('selectionBar').classList.toggle('show',selected.size>0||Boolean(editingBatchId));$('selectionText').textContent=editingBatchId?`Upravujete ${editingBatchNumber} · ${integer(selected.size)} položek · ${money(selectedTotal)}`:`${integer(selected.size)} vybraných · ${money(selectedTotal)}`;$('clearBtn').textContent=editingBatchId?'Zrušit úpravu':'Zrušit výběr';$('reviewSelectedTopBtn').disabled=!selected.size}
function renderBatches(){$('batchBody').innerHTML=batches.length?batches.map(row=>`<tr><td><span class="cell-main">${escapeHtml(row.batch_number)}</span><span class="cell-sub">${escapeHtml(row.title||'')}${Number(row.revision||1)>1?` · revize ${integer(row.revision)}`:''}</span></td><td>${dateTime(row.created_at)}</td><td>${date(row.requested_execution_date)}</td><td>${integer(row.payment_count)}</td><td class="money">${money(row.total_amount,row.currency)}</td><td>${row.exported_at?`<span class="badge good">Soubor stažen</span><span class="cell-sub">${dateTime(row.exported_at)}</span>`:'<span class="badge">Ještě nestažen</span>'}</td><td>${badge(statusMap,row.status)}</td><td><div class="row-actions">${canEditBatch(row)?`<button class="btn secondary small edit-existing" data-id="${row.id}" type="button">Upravit</button><button class="btn ghost small cancel-existing" data-id="${row.id}" data-number="${escapeHtml(row.batch_number)}" type="button">Zrušit a uvolnit</button>`:''}<button class="btn secondary small export-existing" data-id="${row.id}" type="button">Stáhnout pro RB</button></div></td></tr>`).join(''):'<tr><td colspan="8"><div class="empty">Zatím nebyl vytvořen žádný příkaz k úhradě.</div></td></tr>';document.querySelectorAll('.edit-existing').forEach(button=>button.addEventListener('click',()=>editExisting(Number(button.dataset.id)).catch(error=>setStatus(error.message,'error'))));document.querySelectorAll('.cancel-existing').forEach(button=>button.addEventListener('click',()=>cancelExisting(Number(button.dataset.id),button.dataset.number).catch(error=>setStatus(error.message,'error'))));document.querySelectorAll('.export-existing').forEach(button=>button.addEventListener('click',()=>exportExisting(Number(button.dataset.id)).catch(error=>setStatus(error.message,'error'))))}
function renderAll(){renderMetrics();renderCandidates();renderBatches()}

function reviewRows(){return [...selected.values()]}
function renderReview(){const items=reviewRows();$('reviewCount').textContent=integer(items.length);$('reviewTotal').textContent=money(items.reduce((s,r)=>s+Number(r.amount||0),0));$('reviewBody').innerHTML=items.map((item,index)=>`<tr data-key="${keyOf(item)}"><td><span class="cell-main">${escapeHtml(item.payee_name)}</span><span class="cell-sub">${escapeHtml(item.reference)}</span></td><td><input class="field-control review-field" data-field="bank_account" value="${escapeHtml(item.bank_account)}" placeholder="číslo/5500" style="width:170px"></td><td><input class="field-control review-field" data-field="amount" type="number" min="0.01" max="${item.maximum}" step="0.01" value="${item.amount}" style="width:125px"><span class="cell-sub">max. ${money(item.maximum)}</span></td><td><input class="field-control review-field" data-field="execution_date" type="date" min="${today()}" value="${item.execution_date}" style="width:145px"></td><td><input class="field-control review-field" data-field="variable_symbol" inputmode="numeric" maxlength="10" value="${escapeHtml(item.variable_symbol)}" style="width:112px"></td><td><input class="field-control review-field" data-field="constant_symbol" inputmode="numeric" maxlength="4" value="${escapeHtml(item.constant_symbol)}" style="width:78px"></td><td><input class="field-control review-field" data-field="specific_symbol" inputmode="numeric" maxlength="10" value="${escapeHtml(item.specific_symbol)}" style="width:105px"></td><td><input class="field-control review-field" data-field="message" maxlength="140" value="${escapeHtml(item.message)}" style="width:180px"></td><td><button class="btn ghost small remove-review" data-key="${keyOf(item)}" type="button">Odebrat</button></td></tr>`).join('');document.querySelectorAll('#reviewBody tr').forEach(row=>row.querySelectorAll('.review-field').forEach(input=>input.addEventListener('input',()=>{const item=selected.get(row.dataset.key);if(!item)return;item[input.dataset.field]=input.dataset.field==='amount'?Number(input.value||0):input.value;renderReviewSummary()})));document.querySelectorAll('.remove-review').forEach(button=>button.addEventListener('click',()=>{selected.delete(button.dataset.key);if(!selected.size)return closeReview();renderReview();renderAll()}));renderReviewSummary()}
function reviewErrors(){
  const errors=[]
  for(const item of reviewRows()){
    if(item.maximum<=0){
      errors.push(`${item.reference}: doklad už nemá otevřený zůstatek. Odeberte ho z příkazu.`)
      continue
    }
    if(Number(item.amount)<=0||Number(item.amount)>Number(item.maximum)+.001)errors.push(`${item.reference}: částka musí být mezi 0,01 a ${money(item.maximum)}.`)
    if(item.execution_date<today())errors.push(`${item.reference}: splatnost nesmí být v minulosti.`)
    try{validateRbPayment({...item,creditor_account:item.bank_account,requested_execution_date:item.execution_date})}
    catch(error){errors.push(`${item.reference}: ${error.message}`)}
  }
  return errors
}
function renderReviewSummary(){const errors=reviewErrors(),items=reviewRows(),duplicates=items.filter(item=>Number(item.existing_order_count||0)>0);$('reviewCount').textContent=integer(items.length);$('reviewTotal').textContent=money(items.reduce((s,r)=>s+Number(r.amount||0),0));$('reviewWarnings').innerHTML=errors.length?`<div class="notice" style="border-color:#fecdca;background:#fff5f5;color:#b42318"><strong>Před vytvořením opravte:</strong><br>${errors.map(escapeHtml).join('<br>')}</div>`:duplicates.length?`<div class="notice" style="border-color:#fedf89;background:#fffaeb;color:#b54708"><strong>Upozornění, které vytvoření neblokuje:</strong><br>${duplicates.map(item=>`${escapeHtml(item.reference)} už je v ${integer(item.existing_order_count)} ${Number(item.existing_order_count)===1?'jiném příkazu':'jiných příkazech'} za ${money(item.existing_order_amount)}.`).join('<br>')}<br>Skutečný stav úhrady změní až bankovní výpis.</div>`:'<div class="notice" style="border-color:#abefc6;background:#ecfdf3;color:#067647">Všechny platby prošly kontrolou. Příkaz nic nezamyká; stav úhrady změní až banka.</div>';$('createExportBtn').disabled=Boolean(errors.length)||!items.length}
function configureReviewMode(){const editing=Boolean(editingBatchId);$('reviewEyebrow').textContent=editing?`Úprava ${editingBatchNumber}`:'Krok 2 ze 2';$('reviewTitle').textContent=editing?'Zkontrolujte upravený příkaz':'Zkontrolujte příkaz';$('reviewDescription').textContent=editing?'Můžete opravit účet, částku, datum i symboly. Další položky přidáte po návratu k výběru.':'Každá částka, účet příjemce, symbol a datum lze před vytvořením upravit.';$('reviewActionNotice').innerHTML=editing?'<strong>Co se stane:</strong> starý export se zneplatní, příkaz dostane novou revizi a stáhne se nový soubor `.kpc`. Faktura zůstane otevřená až do potvrzené platby z banky.':'<strong>Co se stane:</strong> stáhne se soubor `.kpc` pro Raiffeisenbank. Vytvořením příkazu se faktura nezamkne ani neoznačí jako uhrazená; můžete vytvořit i další příkaz na stejný doklad.';$('createExportBtn').textContent=editing?'Uložit změny a stáhnout nový soubor':'Vygenerovat příkaz pro RB'}
function openReview(){if(!selected.size)return;if(!editingBatchId){const now=new Date();$('batchTitle').value=`Platby ${now.toLocaleDateString('cs-CZ')}`}configureReviewMode();renderReview();$('reviewModal').classList.add('show')}
function closeReview(){$('reviewModal').classList.remove('show')}

function resetEditing(){editingBatchId=null;editingBatchNumber='';editingSourceDrafts.clear();selected.clear();configureReviewMode()}

async function downloadBatch(data){
  const content=createRbAboKpc(data.batch,data.items),fileName=rbFileName(data.batch)
  if(!preview){
    const sha=await sha256Hex(content)
    const {error}=await supabase.rpc('finance_record_payment_batch_export_v1',{p_batch_id:data.batch.id,p_file_name:fileName,p_sha256:sha})
    if(error)throw error
  }
  const url=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=us-ascii'}))
  const link=document.createElement('a')
  link.href=url
  link.download=fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
  return fileName
}
async function createAndExport(){const errors=reviewErrors();if(errors.length)throw new Error(errors[0]);const items=reviewRows().map(item=>({...item,execution_date:item.execution_date,bank_code:String(item.bank_account).split('/')[1]||item.bank_code||''})),wasEditing=Boolean(editingBatchId),editedNumber=editingBatchNumber;$('createExportBtn').disabled=true;$('createExportBtn').textContent=wasEditing?'Ukládám novou revizi…':'Generuji příkaz…';try{let batchId,warningCount=0;if(preview){batchId=editingBatchId||999}else if(wasEditing){const {data,error}=await supabase.rpc('finance_update_payment_batch_v3',{p_batch_id:editingBatchId,p_items:items,p_title:$('batchTitle').value});if(error)throw error;batchId=data.id;warningCount=Number(data.duplicate_warning_count||0)}else{const {data,error}=await supabase.rpc('finance_create_payment_batch_v2',{p_items:items,p_debtor_account:'6544188002/5500',p_title:$('batchTitle').value});if(error)throw error;batchId=data.id;warningCount=Number(data.duplicate_warning_count||0)}const data=preview?{batch:{id:batchId,batch_number:editedNumber||'HP-2026-TEST',debtor_account:'6544188002/5500'},items:items.map((item,index)=>({...item,id:index+1,creditor_account:String(item.bank_account).split('/')[0],creditor_bank_code:item.bank_code,requested_execution_date:item.execution_date}))}:await getBatch(batchId);const fileName=await downloadBatch(data);resetEditing();closeReview();await load();setView('batches');setStatus(wasEditing?`Příkaz ${data.batch.batch_number} byl upraven a nový soubor ${fileName} stažen. Původní soubor už nepoužívejte.`:`Příkaz ${data.batch.batch_number} byl vytvořen a soubor ${fileName} stažen.`,'success',warningCount?`${integer(warningCount)} položek je i v jiném příkazu · nic není zamknuté`:'Stav úhrady změní až potvrzená platba z banky')}finally{$('createExportBtn').disabled=false;configureReviewMode()}}
async function getBatch(id){if(preview){const batch=batches.find(row=>Number(row.id)===Number(id));if(!batch)throw new Error('Příkaz k úhradě nebyl nalezen.');return {batch,items:[{id:1,batch_id:batch.id,invoice_id:1,amount:20000,creditor_account:'3592100227',creditor_name:'Dodavatel s.r.o.',creditor_bank_code:'0100',requested_execution_date:today(),variable_symbol:'26071172',constant_symbol:'',specific_symbol:'',message:'Faktura FP260371',status:'prepared'}]}}const {data,error}=await supabase.rpc('finance_get_payment_batch_export_v1',{p_batch_id:id});if(error)throw error;if(!data?.batch)throw new Error('Příkaz k úhradě nebyl nalezen.');return data}
async function exportExisting(id){const data=await getBatch(id),fileName=await downloadBatch(data);await load();setStatus(`Soubor ${fileName} byl znovu stažen.`,'success','Před importem vždy zkontrolujte datum splatnosti')}
async function cancelExisting(id,number){if(!confirm(`Opravdu zrušit nevyřízené položky příkazu ${number}? Stav faktur a závazků se tím nemění, protože příkaz nic nezamyká. Tuto volbu použijte jen tehdy, pokud zbývající položky nebyly nahrány ani autorizovány v RB.`))return;const {data,error}=await supabase.rpc('finance_cancel_payment_batch_v4',{p_batch_id:id,p_reason:'Uživatel potvrdil, že zbývající položky nebyly nahrány ani autorizovány v RB.'});if(error)throw error;await load();setStatus(`Nevyřízené položky příkazu ${data.batch_number} byly zrušeny.`,'success','Stav úhrad se nezměnil · původní soubor už nepoužívejte')}

async function loadClosedItemReferences(items,candidateMap){
  const sources=[
    {type:'invoice',table:'finance_received_invoice_overview_v1',idField:'invoice_id'},
    {type:'liability',table:'finance_liability_overview_v1',idField:'liability_id'}
  ]
  const references=new Map()
  await Promise.all(sources.map(async ({type,table,idField})=>{
    const ids=items.map(item=>item[idField]).filter(id=>id!=null&&!candidateMap.has(`${type}:${id}`))
    if(!ids.length)return
    const {data,error}=await supabase.from(table).select('id,internal_number').in('id',ids)
    if(error)throw error
    for(const row of data||[])references.set(`${type}:${row.id}`,row.internal_number)
  }))
  return references
}

async function getBatchForEditing(id){
  if(preview)return getBatch(id)
  const [header,lines]=await Promise.all([
    supabase.from('finance_payment_batches').select('*').eq('id',id).single(),
    supabase.from('finance_payment_batch_items').select('*').eq('batch_id',id)
      .not('status','in','(processed,rejected,cancelled)').order('requested_execution_date').order('id')
  ])
  if(header.error)throw header.error
  if(lines.error)throw lines.error
  return {batch:header.data,items:lines.data||[]}
}

async function editExisting(id){
  const {batch,items=[]}=await getBatchForEditing(id)
  if(!canEditBatch(batch)||items.some(item=>['uploaded','authorized'].includes(item.status))){
    throw new Error('Tento příkaz už byl odeslán nebo potvrzen bankou a nelze jej měnit.')
  }
  if(!items.length)throw new Error('V tomto příkazu už nejsou položky k úpravě.')
  const candidateMap=new Map(candidates.map(row=>[keyOf(row),row]))
  const references=await loadClosedItemReferences(items,candidateMap)
  editingBatchId=Number(batch.id)
  editingBatchNumber=batch.batch_number
  selected.clear()
  editingSourceDrafts.clear()
  for(const item of items){
    const target_type=item.invoice_id?'invoice':'liability'
    const target_id=Number(item.invoice_id||item.liability_id)
    const key=`${target_type}:${target_id}`
    const row=candidateMap.get(key)
    const bankAccount=item.creditor_account&&item.creditor_bank_code?`${item.creditor_account}/${item.creditor_bank_code}`:String(item.creditor_account||'')
    const draft={
      target_type,target_id,
      reference:row?.reference||references.get(key)||`${target_type==='invoice'?'Faktura':'Závazek'} ${target_id}`,
      payee_name:item.creditor_name||row?.payee_name||'Příjemce',
      bank_account:bankAccount,bank_code:item.creditor_bank_code||'',
      amount:Number(item.amount||0),maximum:Number(row?.actual_remaining_amount??0),
      existing_order_count:Math.max(0,Number(row?.active_order_count||0)-1),
      existing_order_amount:Math.max(0,Number(row?.active_ordered_amount||0)-Number(item.amount||0)),
      execution_date:item.requested_execution_date||defaultExecutionDate(row||{}),
      variable_symbol:item.variable_symbol||'',constant_symbol:item.constant_symbol||'',specific_symbol:item.specific_symbol||'',
      message:item.message||row?.payment_message||''
    }
    selected.set(key,draft)
    editingSourceDrafts.set(key,cloneDraft(draft))
  }
  $('batchTitle').value=batch.title||`Platby ${date(batch.requested_execution_date)}`
  setView(items.some(item=>item.invoice_id)?'invoice':'liability')
  renderAll()
  setStatus(`Upravujete příkaz ${editingBatchNumber}. Můžete přidat nebo odebrat položky a potom pokračovat ke kontrole.`,'warn','Příkaz nic nezamyká; změny se projeví až po uložení nové revize')
  setTimeout(()=>{$('candidatePanel').scrollIntoView({behavior:'smooth',block:'start'})},0)
}

async function load(){
  if(preview){candidates=[{target_type:'invoice',target_id:1,reference:'FP260371',payee_name:'Dodavatel s.r.o.',description:'Faktura 2026-371',due_date:today(),currency:'CZK',total_amount:24269,actual_remaining_amount:20000,active_ordered_amount:20000,active_order_count:1,available_amount:20000,bank_account:'3592100227',bank_code:'0100',variable_symbol:'26071172',payment_message:'Faktura FP260371'},{target_type:'liability',target_id:2,reference:'ZA26250',payee_name:'Zaměstnanec',description:'Vyúčtování mzdy',due_date:today(),currency:'CZK',total_amount:29463,actual_remaining_amount:29463,active_ordered_amount:0,active_order_count:0,available_amount:29463,bank_account:'3243484015',bank_code:'3030',variable_symbol:'102026',payment_message:'Mzda 10/2026'}];batches=[{id:999,batch_number:'HP-2026-TEST',title:'Testovací platby',created_at:new Date().toISOString(),requested_execution_date:today(),payment_count:1,total_amount:20000,currency:'CZK',status:'ready',revision:1,exported_at:new Date().toISOString()}];renderAll();setStatus('Vývojový náhled příkazů je připravený.','success','Ukázková data');return true}
  try{const [{data:c,error:ce},{data:b,error:be}]=await Promise.all([supabase.from('finance_payment_candidates_v1').select('*').order('due_date',{ascending:true}),supabase.from('finance_payment_batches').select('*').order('created_at',{ascending:false}).limit(100)]);if(ce)throw ce;if(be)throw be;candidates=c||[];batches=b||[];const params=new URL(location.href).searchParams,requestedInvoices=params.get('invoices'),requestedLiabilities=params.get('liabilities');if((requestedInvoices||requestedLiabilities)&&!selected.size){const type=requestedInvoices?'invoice':'liability',ids=new Set(String(requestedInvoices||requestedLiabilities).split(',').map(Number));candidates.filter(r=>r.target_type===type&&ids.has(Number(r.target_id))&&Number(r.available_amount)>.009).forEach(r=>selected.set(keyOf(r),paymentDraft(r)));setView(type)}renderAll();setStatus('Položky k úhradě jsou aktuální.','success',`${integer(candidates.filter(r=>Number(r.available_amount)>.009).length)} dostupných položek · náš účet 6544188002/5500`);return true}catch(error){console.error(error);setStatus(`Příkazy se nepodařilo načíst: ${error.message}`,'error')}
}

function setView(view){activeView=view;document.querySelectorAll('[data-view]').forEach(item=>item.classList.toggle('active',item.dataset.view===view));const selecting=['invoice','liability'].includes(view);$('candidatePanel').style.display=selecting?'block':'none';$('batchPanel').style.display=view==='batches'?'block':'none';if(selecting){const invoices=view==='invoice',editing=Boolean(editingBatchId);$('candidateEyebrow').textContent=editing?`Úprava ${editingBatchNumber} · ${invoices?'Faktury':'Závazky'}`:`Krok 1 ze 2 · ${invoices?'Faktury':'Závazky'}`;$('candidateTitle').textContent=editing?(invoices?'Upravte faktury v příkazu':'Upravte závazky v příkazu'):(invoices?'Vyberte faktury k úhradě':'Vyberte ostatní závazky k úhradě');$('candidateDescription').textContent=editing?'Zaškrtnuté položky v příkazu zůstanou. Další můžete přidat, chybné odebrat a částky upravit.':(invoices?'Zaškrtněte faktury, které chcete zaplatit. U každé lze zadat i jen částečnou úhradu.':'Vyberte mzdy, splátky a jiné závazky. Výběr z faktur zůstává zachovaný.');$('selectAll').checked=false;renderCandidates()}}
function startOrder(){resetEditing();renderAll();setView('invoice');setTimeout(()=>{$('candidatePanel').scrollIntoView({behavior:'smooth',block:'start'});$('searchInput').focus({preventScroll:true})},0)}
document.querySelectorAll('[data-view]').forEach(button=>button.addEventListener('click',()=>setView(button.dataset.view)))
;['searchInput','dueFilter'].forEach(id=>$(id).addEventListener(id==='searchInput'?'input':'change',renderCandidates))
$('resetPaymentFiltersBtn').addEventListener('click',()=>{$('searchInput').value='';$('dueFilter').value='';renderCandidates();$('searchInput').focus()})
$('selectAll').addEventListener('change',()=>{filtered().forEach(row=>$('selectAll').checked?selected.set(keyOf(row),selected.get(keyOf(row))||cloneDraft(editingSourceDrafts.get(keyOf(row))||paymentDraft(row))):selected.delete(keyOf(row)));renderAll()})
$('clearBtn').addEventListener('click',()=>{if(editingBatchId){resetEditing();$('selectAll').checked=false;renderAll();setView('batches');setStatus('Úpravy příkazu byly zahozeny.','success');return}selected.clear();$('selectAll').checked=false;renderAll()});$('reviewBtn').addEventListener('click',openReview);$('reviewSelectedTopBtn').addEventListener('click',openReview);$('startOrderBtn').addEventListener('click',startOrder);$('startOrderInlineBtn').addEventListener('click',startOrder);$('reviewClose').addEventListener('click',closeReview);$('reviewCancel').addEventListener('click',closeReview);$('reviewModal').addEventListener('click',event=>{if(event.target===$('reviewModal'))closeReview()});$('createExportBtn').addEventListener('click',()=>createAndExport().catch(error=>{setStatus(error.message,'error');renderReviewSummary()}))
if(window.OlvendSidebar){window.OlvendSidebar.initMobileNav($('mobileNavShell'));window.OlvendSidebar.setActive('payment-orders')}
load().then(loaded=>{
  const id=Number(new URL(location.href).searchParams.get('edit'))
  if(loaded&&Number.isSafeInteger(id)&&id>0)return editExisting(id)
}).catch(error=>setStatus(error.message,'error'))
