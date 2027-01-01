import {supabase} from './supabase.js'
import {parseMoneyLiabilitiesXml,sha256Hex} from './money-liabilities-core.mjs?v=20261121finance-liability-payees-v2'

const $=id=>document.getElementById(id)
const preview=new URL(location.href).searchParams.get('preview')==='1'
const money=(v,c='CZK')=>new Intl.NumberFormat('cs-CZ',{style:'currency',currency:c,maximumFractionDigits:2}).format(Number(v||0))
const integer=v=>new Intl.NumberFormat('cs-CZ').format(Number(v||0))
const currencySums=(rows,field)=>Object.entries(rows.reduce((s,row)=>{const currency=row.currency||'CZK';s[currency]=(s[currency]||0)+Number(row[field]||0);return s},{})).map(([currency,total])=>money(total,currency)).join(' + ')||money(0)
const date=v=>v?new Intl.DateTimeFormat('cs-CZ').format(new Date(`${v}T12:00:00`)):'—'
const escapeHtml=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const paymentMap={unpaid:['Neuhrazeno','warn'],ordered:['V příkazu','violet'],partially_paid:['Částečně','warn'],paid:['Uhrazeno','good'],overpaid:['Přeplatek','info'],cancelled:['Nulový doklad','']}
const accountingMap={not_prepared:['Nepředáno',''],prepared:['Připraveno','info'],downloaded:['Staženo účetní','violet'],booked:['Zaúčtováno','good'],returned:['Vráceno','bad']}
const orderMap={draft:['Koncept',''],ready:['Připraven','info'],uploaded:['Nahrán','violet'],awaiting_authorization:['Čeká na autorizaci','warn'],authorized:['Autorizován','info'],awaiting_bank_confirmation:['Čeká na banku','warn'],processed:['Proveden','good'],cancelled:['Zrušen','bad']}
const badge=(map,value)=>{const x=map[value]||[value||'—',''];return `<span class="badge ${x[1]}">${escapeHtml(x[0])}</span>`}
const bankStateMap={review:['Ke kontrole','warn'],partial_review:['Částečně spárováno','info'],matched:['Spárováno','good'],income:['Příjem','violet'],waiting_document:['Čeká na doklad','warn'],resolved:['Vyřešeno','good']}
const instructionStateMap={needs_review:['Ke kontrole','warn'],ready:['Připraveno','info'],accepted:['Převzato do závazků','good'],historical:['Historické / bez nové platby',''],cancelled:['Zrušeno','bad']}
const recurringStateMap={expected:['Očekáváno','info'],document_missing:['Chybí doklad','bad'],matched:['Spárováno s fakturou','good'],confirmed:['Založeno v závazcích','violet'],paid:['Uhrazeno','good'],skipped:['Přeskočeno',''],cancelled:['Zrušeno','']}
const recurringTypeLabels={loan_installment:'Splátka úvěru',leasing:'Leasing',rent:'Nájem',insurance:'Pojištění',subscription:'Předplatné',energy_advance:'Záloha na energie',service_contract:'Servisní smlouva',tax:'Daň',other:'Ostatní'}
const recurringFrequencyLabels={monthly:'Měsíčně',quarterly:'Čtvrtletně',semiannual:'Pololetně',annual:'Ročně',custom_months:'Vlastní interval'}
const query=new URLSearchParams(location.search),requestedTab=query.get('tab'),allowedTabs=['liabilities','instructions','orders','bank']
let liabilities=[],orders=[],bank=[],bankCandidates=[],invoiceTargets=[],instructions=[],instructionItems=[],cardSettlements=[],cardTerminals=[],recurringCommitments=[],recurringOccurrences=[],financeCategories=[],activeTab=allowedTabs.includes(requestedTab)?requestedTab:'liabilities',activeBankRow=null,activeInstruction=null,activeRecurring=null,importState={file:null,parsed:null,sha:null}

const normalizedDigits=value=>String(value||'').replace(/\D/g,'').replace(/^0+/,'')
const accountKey=value=>{const parts=String(value||'').split('/');return `${normalizedDigits(parts[0].split('-').pop())}/${normalizedDigits(parts[1])}`}
const bankTargets=row=>Array.isArray(row.matched_targets)?row.matched_targets:[]
const reconciliationCandidates=row=>bankCandidates.filter(candidate=>Number(candidate.bank_transaction_id)===Number(row.id)).sort((a,b)=>Number(b.confidence)-Number(a.confidence)||Number(a.date_distance)-Number(b.date_distance))
const closedLiabilityStatuses=new Set(['paid','overpaid','cancelled'])
function liabilityRemaining(row){
  if(closedLiabilityStatuses.has(row.payment_status))return 0
  const remaining=row.bank_unconfirmed_amount??(Number(row.actual_remaining_amount||0)-Number(row.bank_confirmed_amount||0))
  return Math.max(0,Number(remaining))
}
function liabilityAmounts(row){
  const remaining=liabilityRemaining(row)
  const ordered=Math.min(remaining,Math.max(0,Number(row.ordered_amount||0)))
  const orderable=Math.min(Math.max(0,remaining-ordered),Math.max(0,Number(row.orderable_remaining_amount||0)))
  return {remaining,ordered,orderable}
}
const targetRemaining=(row,kind)=>kind==='invoice'
  ?Math.max(0,Number(row.operational_remaining_amount||0))
  :liabilityRemaining(row)
function candidateScore(row,kind,tx=activeBankRow){
  if(!tx)return 0
  let score=0
  const txAmount=Number(tx.remaining_to_match||Math.abs(Number(tx.amount||0)))
  const remaining=targetRemaining(row,kind)
  if(Math.abs(remaining-txAmount)<.01)score+=60
  if(normalizedDigits(row.variable_symbol)&&normalizedDigits(row.variable_symbol)===normalizedDigits(tx.variable_symbol))score+=80
  if(accountKey(row.bank_account)!=='/'&&accountKey(row.bank_account)===accountKey(`${tx.counterparty_account||''}/${tx.counterparty_bank_code||''}`))score+=55
  const targetName=String(kind==='invoice'?row.supplier_name:row.payee_name||row.description||'').toLowerCase()
  if(targetName&&String(tx.counterparty_name||'').toLowerCase().includes(targetName.slice(0,8)))score+=20
  return score
}

function setStatus(text,type='',meta='Money S3 + Raiffeisenbank'){$('statusText').textContent=text;$('statusMeta').textContent=meta;$('statusStrip').className=`status-strip ${type}`.trim()}
function renderMetrics(){
  const amounts=liabilities.map(row=>({currency:row.currency,...liabilityAmounts(row)}))
  $('metricOpen').textContent=currencySums(amounts.filter(row=>row.remaining>0),'remaining')
  $('metricOpenNote').textContent=`${integer(amounts.filter(row=>row.remaining>.01).length)} otevřených závazků`
  $('metricOrdered').textContent=currencySums(amounts.filter(row=>row.ordered>0),'ordered')
  $('metricOrderedNote').textContent=`${integer(amounts.filter(row=>row.ordered>.01).length)} dokladů čeká na banku`
  $('metricOrderable').textContent=currencySums(amounts.filter(row=>row.orderable>0),'orderable')
  $('metricOrderableNote').textContent=`${integer(amounts.filter(row=>row.orderable>.01).length)} dokladů bez příkazu`
  $('metricBank').textContent=currencySums(liabilities.filter(row=>Number(row.bank_confirmed_amount)>0),'bank_confirmed_amount')
  $('metricBankNote').textContent=`${integer(liabilities.filter(row=>Number(row.bank_confirmed_amount)>.01).length)} závazků s bankovním důkazem`
}
function renderLiabilities(){
  const q=$('searchInput').value.trim().toLowerCase(),status=$('statusFilter').value,category=$('categoryFilter').value
  const rows=liabilities.filter(r=>(!q||`${r.internal_number} ${r.description} ${r.payee_name||''} ${r.bank_account||''} ${r.variable_symbol||''}`.toLowerCase().includes(q))&&(!status||r.payment_status===status)&&(!category||r.category===category))
  const sourceLabel=row=>({money_s3:'Money S3',recurring_commitment:'Pravidelný závazek',payment_instruction:'Podklad účetní',bank_transaction:'Z bankovního pohybu',card_settlement:'Karetní provize',manual:'Ruční závazek',api:'OLVEND'}[row.source_provider]||row.source_provider||'OLVEND')
  const balances=rows.map(row=>({row,...liabilityAmounts(row)}))
  $('liabilityBody').innerHTML=balances.length?balances.map(({row:r,remaining,ordered,orderable})=>`<tr><td><span class="cell-main">${escapeHtml(r.internal_number)}</span><span class="cell-sub">${escapeHtml(sourceLabel(r))}</span></td><td><span class="cell-main">${escapeHtml(r.payee_name||r.description)}</span><span class="cell-sub">${r.payee_name?escapeHtml(r.description):''}</span></td><td>${date(r.due_date)}</td><td>${escapeHtml(r.category)}</td><td class="money">${money(r.total_amount,r.currency)}</td><td class="money">${money(remaining,r.currency)}</td><td class="money">${money(ordered,r.currency)}</td><td class="money">${money(orderable,r.currency)}</td><td>${badge(paymentMap,r.payment_status)}</td><td>${badge(accountingMap,r.accounting_status)}</td></tr>`).join(''):'<tr><td colspan="10"><div class="empty">Pro zvolené filtry tu nejsou žádné závazky.</div></td></tr>'
  $('liabilityVisibleCount').textContent=integer(rows.length)
  $('liabilityVisibleTotal').textContent=currencySums(rows,'total_amount')
  $('liabilityVisibleOpen').textContent=currencySums(balances.filter(item=>item.remaining>0).map(({row,remaining})=>({currency:row.currency,remaining})),'remaining')
}

function renderRecurring(){
  const active=recurringCommitments.filter(row=>row.active),today=new Date();today.setHours(0,0,0,0);const in30=new Date(today);in30.setDate(in30.getDate()+30)
  const open=recurringOccurrences.filter(row=>['expected','document_missing','confirmed'].includes(row.status)),next30=open.filter(row=>{const due=new Date(`${row.due_date}T12:00:00`);return due>=today&&due<=in30})
  $('recurringActiveMetric').textContent=integer(active.length)
  $('recurring30Metric').textContent=money(next30.reduce((sum,row)=>sum+Number(row.expected_amount||0),0))
  $('recurringMissingMetric').textContent=integer(open.filter(row=>row.status==='document_missing').length)
  $('recurringLiabilityMetric').textContent=integer(open.filter(row=>row.liability_id).length)
  $('recurringBody').innerHTML=recurringCommitments.length?recurringCommitments.map(row=>{
    const accountMissing=!row.requires_document&&!row.payment_account,vsMissing=!row.requires_document&&!row.payment_variable_symbol
    return `<tr><td><span class="cell-main">${escapeHtml(row.name)}</span><span class="cell-sub">${escapeHtml(row.supplier_name||recurringTypeLabels[row.commitment_type]||'Bez příjemce')}${row.contract_reference?` · ${escapeHtml(row.contract_reference)}`:''}</span></td><td>${escapeHtml(recurringFrequencyLabels[row.frequency]||row.frequency)}${row.frequency==='custom_months'?` · ${integer(row.every_n_months)} měs.`:''}</td><td class="money">${money(row.amount,row.currency)}</td><td><span class="cell-main">${date(row.nearest_due_date||row.next_due_on)}</span><span class="cell-sub">${integer(row.open_occurrences)} budoucích termínů</span></td><td>${row.requires_document?'<span class="badge info">Čeká na doklad</span>':`<span class="badge violet">Závazek ${integer(row.liability_lead_days)} dnů předem</span>`}${accountMissing?'<span class="cell-sub" style="color:#b42318">Doplnit účet pro platbu</span>':vsMissing?'<span class="cell-sub" style="color:#b42318">Doplnit variabilní symbol</span>':''}</td><td>${row.active?'<span class="badge good">Aktivní</span>':'<span class="badge">Pozastaveno</span>'}</td><td><button class="btn ghost small" data-edit-recurring="${row.id}" type="button">Upravit</button><button class="btn ghost small" data-toggle-recurring="${row.id}" type="button">${row.active?'Pozastavit':'Obnovit'}</button></td></tr>`
  }).join(''):'<tr><td colspan="7"><div class="empty">Zatím není založený žádný pravidelný závazek.</div></td></tr>'
  const occurrences=[...recurringOccurrences].filter(row=>!['cancelled'].includes(row.status)).sort((a,b)=>String(a.due_date).localeCompare(String(b.due_date))).slice(0,30)
  $('recurringOccurrenceBody').innerHTML=occurrences.length?occurrences.map(row=>`<tr><td>${date(row.due_date)}</td><td><span class="cell-main">${escapeHtml(row.commitment_name)}</span><span class="cell-sub">${escapeHtml(row.supplier_name||'Bez příjemce')}</span></td><td class="money">${money(row.expected_amount,row.currency)}</td><td>${row.liability_number?`<span class="cell-main">${escapeHtml(row.liability_number)}</span><span class="cell-sub">${escapeHtml(paymentMap[row.liability_payment_status]?.[0]||row.liability_payment_status||'')}</span>`:row.invoice_id?`Faktura #${integer(row.invoice_id)}`:row.requires_document?'Čeká na doklad':'Založí se automaticky'}</td><td>${badge(recurringStateMap,row.status)}</td><td>${['expected','document_missing','confirmed'].includes(row.status)?`<button class="btn ghost small" data-skip-recurring="${row.id}" type="button">Přeskočit</button>`:'—'}</td></tr>`).join(''):'<tr><td colspan="6"><div class="empty">Žádné budoucí splatnosti.</div></td></tr>'
}
function renderOrders(){
  const dateTime=value=>value?new Date(value).toLocaleString('cs-CZ',{dateStyle:'short',timeStyle:'short'}):'—'
  $('orderBody').innerHTML=orders.length?orders.map(row=>{
    const editLink=['draft','ready'].includes(row.status)
      ? `<a class="btn secondary small" href="payment-orders.html?edit=${encodeURIComponent(row.id)}${preview?'&amp;preview=1':''}" aria-label="Upravit příkaz ${escapeHtml(row.batch_number)}">Upravit</a>`
      : ''
    const description=[row.title||row.bank_provider,Number(row.revision)>1?`revize ${integer(row.revision)}`:''].filter(Boolean).join(' · ')
    const exportStatus=row.exported_at
      ? `<span class="badge good">Stažen</span><span class="cell-sub">${dateTime(row.exported_at)}</span>`
      : '<span class="badge">Ještě nestažen</span>'
    return `<tr><td><span class="cell-main">${escapeHtml(row.batch_number)}</span><span class="cell-sub">${escapeHtml(description)}</span></td><td>${dateTime(row.created_at)}</td><td>${date(row.requested_execution_date)}</td><td>${integer(row.payment_count)}</td><td class="money">${money(row.total_amount,row.currency)}</td><td>${exportStatus}</td><td>${badge(orderMap,row.status)}</td><td>${editLink}</td></tr>`
  }).join(''):'<tr><td colspan="8"><div class="empty">Zatím nejsou evidované žádné platební příkazy.</div></td></tr>'
}
function instructionPeriod(row){return [date(row.period_from),date(row.period_to)].filter(value=>value!=='—').join('–')||'—'}
function renderInstructions(){
  const review=instructions.filter(row=>row.status==='needs_review')
  $('instructionReviewCount').textContent=integer(review.length);$('instructionReviewCount').hidden=!review.length
  $('instructionNeedsReviewBadge').textContent=`${integer(review.length)} ke kontrole`
  $('instructionBody').innerHTML=instructions.length?instructions.map(row=>{
    const items=instructionItems.filter(item=>Number(item.instruction_id)===Number(row.id)),warnings=Array.isArray(row.warnings)?row.warnings:[]
    const detail=items.map(item=>`${item.payee_name} · ${money(item.amount,item.currency)}`).join(' | ')
    return `<tr><td>${date(String(row.message_received_at||row.created_at).slice(0,10))}</td><td><span class="cell-main">${escapeHtml(row.title)}</span><span class="cell-sub">${escapeHtml(row.sender_address||'Ruční nahrání')}${warnings.length?` · ${warnings.length} upozornění`:''}</span></td><td>${instructionPeriod(row)}</td><td><span class="cell-main">${integer(items.length)}</span><span class="cell-sub">${escapeHtml(detail||'Bez položek')}</span></td><td class="money">${money(row.total_amount,row.currency)}</td><td>${row.confidence==null?'—':`${Number(row.confidence).toLocaleString('cs-CZ')} %`}</td><td>${badge(instructionStateMap,row.status)}</td><td>${row.status==='needs_review'?`<button class="btn small" data-review-instruction="${row.id}" type="button">Zkontrolovat</button><button class="btn ghost small" data-historical-instruction="${row.id}" type="button">Jen historie</button>`:'—'}</td></tr>`
  }).join(''):'<tr><td colspan="8"><div class="empty">Zatím nepřišel žádný podklad účetní k úhradě.</div></td></tr>'
}
function renderBank(){
  const q=$('bankSearchInput').value.trim().toLowerCase(),state=$('bankStateFilter').value
  const latestRow=bank[0],latestKey=latestRow?.source_file_sha256||latestRow?.statement_number||latestRow?.booked_on
  const isLatest=row=>(row.source_file_sha256||row.statement_number||row.booked_on)===latestKey
  const unresolvedStates=['review','partial_review','waiting_document']
  const allReviewRows=bank.filter(r=>unresolvedStates.includes(r.workflow_state||r.match_state))
  const reviewRows=allReviewRows.filter(isLatest)
  const missingInvoiceRows=bank.filter(r=>r.missing_document_candidate)
  const footerReviewRows=state==='review_all'?allReviewRows:reviewRows
  const rows=bank.filter(r=>{
    const workflow=r.workflow_state||r.match_state
    const stateMatch=state==='all'||(state==='review_latest'&&unresolvedStates.includes(workflow)&&isLatest(r))||(state==='review_all'&&unresolvedStates.includes(workflow))||(state==='missing_invoice'&&r.missing_document_candidate)||(state==='matched'&&workflow==='matched')||(state==='income'&&workflow==='income')||state===workflow
    const text=`${r.counterparty_name||''} ${r.counterparty_account||''} ${r.variable_symbol||''} ${r.message||''}`.toLowerCase()
    return stateMatch&&(!q||text.includes(q))
  })
  $('bankRange').textContent=rows.length?`${date(rows[rows.length-1].booked_on)}–${date(rows[0].booked_on)}`:'—'
  $('bankReviewCount').textContent=integer(allReviewRows.length);$('bankReviewCount').hidden=!allReviewRows.length
  $('bankVisibleCount').textContent=integer(rows.length)
  $('bankReviewFooterCount').textContent=integer(footerReviewRows.length)
  $('bankReviewAmount').textContent=currencySums(footerReviewRows,'remaining_to_match')
  $('missingInvoiceBadge').textContent=`${integer(missingInvoiceRows.length)} možných chybějících faktur`
  $('missingInvoiceAmount').textContent=currencySums(missingInvoiceRows,'remaining_to_match')
  $('bankBody').innerHTML=rows.length?rows.map(r=>{
    const targets=bankTargets(r),workflow=r.workflow_state||r.match_state
    const suggestions=reconciliationCandidates(r),suggestion=suggestions[0]
    const suggestionMarkup=suggestion?`<div class="bank-match-target" style="margin-top:6px"><span class="badge ${suggestion.direct_reference?'good':'info'}">${suggestion.direct_reference?'Jednoznačný doklad':`Návrh AI ${integer(suggestion.confidence)} %`}</span><small>${escapeHtml(suggestion.internal_number)} · ${escapeHtml(suggestion.supplier_name)} · ${money(suggestion.invoice_amount,suggestion.invoice_currency)}</small><small class="bank-review-reason">${escapeHtml(suggestion.reason)}</small><button class="btn ghost small" type="button" data-match-paid="${Number(r.id)}" data-invoice-id="${Number(suggestion.invoice_id)}">Potvrdit propojení</button>${suggestions.length>1?`<small>Další návrhy: ${integer(suggestions.length-1)}</small>`:''}</div>`:''
    const targetMarkup=targets.length?`<div class="bank-match-targets">${targets.map(target=>`<div class="bank-match-target"><span class="badge good">${escapeHtml(target.number||'Doklad')}</span><small>${escapeHtml(target.name||'')} · ${money(target.amount,target.currency||r.currency)}</small>${target.bank_currency&&target.currency&&target.bank_currency!==target.currency?`<small>${money(target.bank_amount,target.bank_currency)} v bance</small>`:''}${target.method==='manual'?`<button class="btn ghost small bank-unmatch-button" type="button" data-unmatch-id="${Number(target.match_id)}">Zrušit</button>`:''}</div>`).join('')}</div>`:`${r.missing_document_candidate?'<span class="badge warn">Možná chybí faktura</span> ':''}<span class="badge ${bankStateMap[workflow]?.[1]||''}">${escapeHtml(r.resolution_label||bankStateMap[workflow]?.[0]||'—')}</span>${r.resolution_note?`<small class="bank-review-reason">${escapeHtml(r.resolution_note)}</small>`:r.review_reason?`<small class="bank-review-reason">${escapeHtml(r.review_reason)}</small>`:''}${suggestionMarkup}`
    const canMatch=['review','partial_review'].includes(workflow),canResolve=workflow==='review'
    const actions=canMatch?`<button class="btn small" type="button" data-match-bank="${Number(r.id)}">${workflow==='partial_review'?'Dopárovat':'Spárovat'}</button>${canResolve?`<button class="btn ghost small" type="button" data-resolve-bank="${Number(r.id)}">Jiné řešení</button>`:''}`:['resolved','waiting_document'].includes(workflow)?`<button class="btn ghost small" type="button" data-reopen-bank="${Number(r.id)}">Vrátit ke kontrole</button>`:''
    return `<tr class="${workflow==='review'?'bank-review-row':workflow==='partial_review'?'bank-review-row partial':''}"><td>${date(r.booked_on)}<span class="cell-sub">${integer(r.age_days||0)} dnů</span></td><td><span class="cell-main">${escapeHtml(r.counterparty_name||'—')}</span><span class="cell-sub">${escapeHtml([r.counterparty_account,r.counterparty_bank_code].filter(Boolean).join('/'))}</span></td><td><span class="cell-main">VS ${escapeHtml(r.variable_symbol||'—')}</span><span class="cell-sub">${escapeHtml(r.message||'Bez zprávy')}</span></td><td class="money" style="color:${Number(r.amount)<0?'#b42318':'#067647'}">${money(r.amount,r.currency)}${workflow==='partial_review'?`<span class="cell-sub">zbývá ${money(r.remaining_to_match,r.currency)}</span>`:''}</td><td>${targetMarkup}</td><td>${actions}</td></tr>`
  }).join(''):`<tr><td colspan="6"><div class="empty">${state.startsWith('review')?'Žádné nespárované platby ani platby čekající na doklad nejsou v tomto filtru.':'Pro zvolený filtr nejsou žádné pohyby.'}</div></td></tr>`
}
function renderCardSettlements(){
  const latest=cardSettlements[0],stateMap={ok:['Souhlasí','good'],warning:['Menší odchylka','warn'],critical:['Prověřit','bad'],unmapped:['Chybí vazba terminálu','warn'],pending:['Kontrola se dopočítává','info']}
  $('cardReportedMetric').textContent=latest?money(latest.reported_card_amount,latest.currency):'—';$('cardProviderMetric').textContent=latest?money(latest.gross_amount,latest.currency):'—';$('cardVarianceMetric').textContent=latest?money(latest.card_variance,latest.currency):'—';$('cardFeesMetric').textContent=latest?money(latest.fee_amount,latest.currency):'—'
  $('cardControlBadge').className=`badge ${latest?(stateMap[latest.control_state]?.[1]||''):''}`;$('cardControlBadge').textContent=latest?(stateMap[latest.control_state]?.[0]||latest.control_state):'Bez dat'
  $('cardSettlementBody').innerHTML=cardSettlements.length?cardSettlements.map(row=>`<tr><td><span class="cell-main">Tržba ${date(row.control_date||row.settlement_date)}</span><span class="cell-sub">Výpis ${date(row.settlement_date)} · ${escapeHtml(row.provider)} · ${escapeHtml(row.merchant_id)}</span></td><td>${integer(row.transaction_count)}</td><td class="money">${money(row.reported_card_amount,row.currency)}</td><td class="money">${money(row.gross_amount,row.currency)}</td><td class="money" style="color:${Math.abs(Number(row.card_variance||0))>5?'#b42318':'#067647'}">${money(row.card_variance,row.currency)}</td><td class="money">${money(row.fee_amount,row.currency)}</td><td class="money">${money(row.net_amount,row.currency)}</td><td>${badge(stateMap,row.control_state)}<span class="cell-sub">${integer(row.warning_terminal_count)} terminálů s odchylkou</span></td><td>${row.status==='matched'?'<span class="badge good">Připsáno v bance</span>':'<span class="badge warn">Čeká na banku</span>'}</td></tr>`).join(''):'<tr><td colspan="9"><div class="empty">Zatím nebyl načten žádný denní výpis karetních transakcí.</div></td></tr>'
  const relevant=latest?cardTerminals.filter(row=>Number(row.settlement_id)===Number(latest.id)).sort((a,b)=>Math.abs(Number(b.variance))-Math.abs(Number(a.variance))):[]
  $('cardTerminalBody').innerHTML=relevant.length?relevant.map(row=>`<tr><td><span class="cell-main">TID ${escapeHtml(row.terminal_id)}${row.evidence_number?` · EV${escapeHtml(row.evidence_number)}`:''}</span><span class="cell-sub">${escapeHtml(row.machine_name||'Terminál není propojený s automatem')}</span></td><td>${integer(row.transaction_count)}</td><td class="money">${money(row.reported_card_amount)}</td><td class="money">${money(row.provider_card_amount)}</td><td class="money" style="color:${row.control_state==='ok'?'#067647':'#b42318'}">${money(row.variance)}</td><td>${badge(stateMap,row.control_state)}</td></tr>`).join(''):'<tr><td colspan="6"><div class="empty">Po načtení výpisu se tu zobrazí kontrola jednotlivých terminálů.</div></td></tr>'
}
const bankTargetLabels={invoice:'Faktura',liability:'Závazek'}
const bankTargetKey=target=>`${target.kind}:${target.row.id}`
const normalizeBankSearch=text=>String(text??'').normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().trim()

function bankTargetsForTransaction(tx){
  if(!tx||Number(tx.amount)>=0||!tx.currency)return []
  return [
    ...invoiceTargets.map(row=>({row,kind:'invoice'})),
    ...liabilities.map(row=>({row,kind:'liability'}))
  ].filter(({row,kind})=>String(row.currency||'').toUpperCase()===String(tx.currency).toUpperCase()
    && targetRemaining(row,kind)>.009
    && row.payment_status!=='cancelled' && !row.historical_only)
}
function targetLabel({row,kind}){
  const number=kind==='invoice'?row.internal_number||row.document_number:row.internal_number
  const name=kind==='invoice'?row.supplier_name:row.payee_name||row.description
  const vs=row.variable_symbol?` · VS ${row.variable_symbol}`:''
  return [bankTargetLabels[kind],number,name||'Bez názvu',`zbývá ${money(targetRemaining(row,kind),row.currency)}${vs}`].filter(Boolean).join(' · ')
}
function renderTargetOptions(){
  const kind=$('bankTargetKind').value
  const q=normalizeBankSearch($('bankTargetSearch').value)
  const select=$('bankTargetSelect'),current=select.value
  const targets=bankTargetsForTransaction(activeBankRow)
  const rows=targets.filter(target=>{
    const {row}=target
    return (kind==='all'||target.kind===kind)&&(!q||normalizeBankSearch([
      targetLabel(target),row.document_number,row.description,row.bank_account,row.bank_code,row.total_amount,
      money(row.total_amount,row.currency)
    ].join(' ')).includes(q))
  }).map(target=>({...target,score:candidateScore(target.row,target.kind)}))
    .sort((a,b)=>b.score-a.score||String(a.row.due_date||'').localeCompare(String(b.row.due_date||'')))
  select.innerHTML='<option value="">Vyberte doklad</option>'+rows.map(target=>
    `<option value="${escapeHtml(bankTargetKey(target))}">${target.score>=60?'★ ':''}${escapeHtml(targetLabel(target))}</option>`).join('')
  select.value=rows.some(target=>bankTargetKey(target)===current)?current:''
  $('bankTargetCount').textContent=`${integer(rows.length)} z ${integer(targets.length)} otevřených dokladů v ${activeBankRow?.currency||'—'}`
  updateTargetHint()
}
function selectedTarget(){
  const key=$('bankTargetSelect').value
  return key?bankTargetsForTransaction(activeBankRow).find(target=>bankTargetKey(target)===key):null
}
function updateTargetHint(resetAmount=false){
  const target=selectedTarget(),amount=$('bankMatchAmount'),hint=$('bankTargetHint')
  $('bankMatchSave').disabled=!target
  amount.disabled=!target
  if(!target){
    amount.value=''
    hint.textContent=$('bankTargetSelect').options.length>1
      ? 'Vyberte otevřenou fakturu nebo závazek. Jinou měnu je třeba párovat s doloženým přepočtem.'
      : 'Pro zvolený typ, hledání a měnu platby není k dispozici žádný otevřený doklad.'
    return
  }
  const remaining=targetRemaining(target.row,target.kind),txRemaining=Number(activeBankRow.remaining_to_match||0)
  const suggested=Math.min(remaining,txRemaining)
  amount.max=suggested.toFixed(2)
  if(resetAmount||!amount.value||Number(amount.value)>suggested)amount.value=suggested.toFixed(2)
  hint.innerHTML=`<strong>Vybraný doklad:</strong> ${escapeHtml(targetLabel(target))}<br>Z bankovní platby lze ještě přiřadit ${money(txRemaining,activeBankRow.currency)}.`
}
function openBankMatch(row){
  activeBankRow=row
  $('bankMatchTransaction').innerHTML=`<div><span>Datum</span><strong>${date(row.booked_on)}</strong></div><div><span>Protistrana</span><strong>${escapeHtml(row.counterparty_name||'—')}</strong></div><div><span>VS</span><strong>${escapeHtml(row.variable_symbol||'—')}</strong></div><div><span>Zbývá přiřadit</span><strong>${money(row.remaining_to_match,row.currency)}</strong></div>`
  $('bankTargetSearch').value='';$('bankMatchNote').value='';$('bankMatchAmount').value=''
  $('bankTargetSelect').value='';$('bankTargetKind').value='all'
  renderTargetOptions();$('bankMatchModal').classList.add('show');$('bankTargetSearch').focus()
}
function closeBankMatch(){$('bankMatchModal').classList.remove('show');activeBankRow=null}
async function saveBankMatch(){
  const target=selectedTarget(),button=$('bankMatchSave'),amount=Number($('bankMatchAmount').value)
  if(!activeBankRow||!target){setStatus('Vyberte konkrétní doklad.','error');return}
  if(!Number.isFinite(amount)||amount<=0||amount>Number($('bankMatchAmount').max)){setStatus('Zadejte částku do výše zbývající platby a zůstatku dokladu.','error');return}
  button.disabled=true;button.textContent='Ukládám…'
  try{
    if(preview){closeBankMatch();return}
    const {error}=await supabase.rpc('finance_manual_match_bank_transaction_v1',{p_bank_transaction_id:activeBankRow.id,p_target_kind:target.kind,p_target_id:target.row.id,p_amount:amount,p_note:$('bankMatchNote').value.trim()||null})
    if(error)throw error
    closeBankMatch();await load();activeTab='bank';showActiveTab();setStatus('Bankovní platba byla spárována a zůstatky dokladu jsou přepočítané.','success','Ruční potvrzení')
  }catch(error){console.error(error);setStatus(`Párování se nepodařilo: ${error.message}`,'error')}
  finally{button.disabled=false;button.textContent='Potvrdit spárování'}
}
async function rejectManualMatch(matchId){
  if(!confirm('Opravdu zrušit toto ruční párování? Bankovní pohyb se vrátí do fronty ke kontrole.'))return
  try{
    if(!preview){const {error}=await supabase.rpc('finance_reject_manual_bank_match_v1',{p_match_id:matchId});if(error)throw error}
    await load();setStatus('Ruční párování bylo zrušeno a platba je znovu ke kontrole.','success','Bez změny bankovního originálu')
  }catch(error){console.error(error);setStatus(`Párování nelze zrušit: ${error.message}`,'error')}
}
async function matchPaidMoneyInvoice(transactionId,invoiceId){
  const candidate=bankCandidates.find(row=>Number(row.bank_transaction_id)===Number(transactionId)&&Number(row.invoice_id)===Number(invoiceId))
  if(!candidate)return
  if(!candidate.direct_reference&&!confirm(`Propojit ${money(candidate.bank_amount,candidate.bank_currency)} s již uhrazeným dokladem ${candidate.internal_number} za ${money(candidate.invoice_amount,candidate.invoice_currency)}?\n\nMoney vede doklad jako uhrazený; tímto pouze doplníte bankovní důkaz.`))return
  try{
    if(!preview){const {error}=await supabase.rpc('finance_match_paid_money_invoice_v3',{p_bank_transaction_id:transactionId,p_invoice_id:invoiceId,p_bank_amount:null,p_note:candidate.direct_reference?'Potvrzeno podle čísla dokladu ve zprávě banky.':'Potvrzen návrh podle dodavatele a data.'});if(error)throw error}
    await load();activeTab='bank';showActiveTab();setStatus('Bankovní pohyb je propojený s již uhrazeným dokladem z Money.','success',`${money(candidate.bank_amount,candidate.bank_currency)} v bance · ${money(candidate.invoice_amount,candidate.invoice_currency)} na dokladu`)
  }catch(error){setStatus(`Propojení se nepodařilo: ${error.message}`,'error')}
}
const liabilityTypeLabels={wage_net:'Čistá mzda',social_insurance:'Sociální pojištění',health_insurance:'Zdravotní pojištění',payroll_tax:'Daň ze mzdy',vat:'DPH',income_tax:'Daň z příjmu',other_tax:'Jiná daň',loan_payment:'Splátka',other:'Ostatní'}
function openInstructionReview(id){
  activeInstruction=instructions.find(row=>Number(row.id)===Number(id));if(!activeInstruction)return
  const items=instructionItems.filter(item=>Number(item.instruction_id)===Number(id)),warnings=Array.isArray(activeInstruction.warnings)?activeInstruction.warnings:[]
  $('instructionReviewTitle').textContent=activeInstruction.title
  $('instructionReviewWarnings').innerHTML=warnings.length?`<strong>AI potřebuje ověřit:</strong><br>${warnings.map(escapeHtml).join('<br>')}`:'<strong>Údaje vypadají úplně.</strong> Před převzetím je porovnejte s originálem.'
  $('instructionReviewItems').innerHTML=items.map(item=>`<tr data-instruction-item="${item.id}"><td><select class="field-control" data-field="liability_type">${Object.entries(liabilityTypeLabels).map(([value,label])=>`<option value="${value}" ${value===item.liability_type?'selected':''}>${label}</option>`).join('')}</select></td><td><input class="field-control" data-field="payee_name" value="${escapeHtml(item.payee_name||'')}" /></td><td><input class="field-control" data-field="bank_account" value="${escapeHtml(item.iban||[item.bank_account,item.bank_code].filter(Boolean).join('/'))}" placeholder="Účet/kód nebo IBAN" /></td><td><input class="field-control" data-field="variable_symbol" value="${escapeHtml(item.variable_symbol||'')}" /></td><td><input class="field-control" data-field="due_date" type="date" value="${escapeHtml(item.due_date||'')}" /></td><td><input class="field-control" data-field="amount" type="number" min="0.01" step="0.01" value="${Number(item.amount||0)}" /></td></tr>`).join('')
  $('instructionReviewNote').value='';$('instructionReviewError').textContent='';$('instructionReviewModal').classList.add('show')
}
function closeInstructionReview(){$('instructionReviewModal').classList.remove('show');activeInstruction=null}
async function saveInstructionAndMaterialize(){
  if(!activeInstruction)return
  const instructionId=activeInstruction.id
  const submit=$('instructionReviewSave')
  const feedback=$('instructionReviewError')
  if(submit.disabled)return
  feedback.textContent=''
  submit.disabled=true
  try{
    const items=[...$('instructionReviewItems').querySelectorAll('[data-instruction-item]')].map(row=>{
      const id=row.dataset.instructionItem
      const saved=instructionItems.find(item=>String(item.id)===id)
      const value=field=>row.querySelector(`[data-field="${field}"]`).value.trim()
      const account=value('bank_account')
      const iban=/^[A-Z]{2}/i.test(account)?account.replace(/\s/g,'').toUpperCase():null
      const parts=iban?[]:account.split('/')
      const item={
        id,last_seen_at:saved?.updated_at,liability_type:value('liability_type'),payee_name:value('payee_name'),
        bank_account:iban?null:parts[0]?.replace(/\s/g,'')||null,
        bank_code:iban?null:parts[1]?.replace(/\D/g,'')||null,
        iban,variable_symbol:value('variable_symbol')||null,due_date:value('due_date')||null,amount:Number(value('amount'))
      }
      if(!item.payee_name)throw new Error('U každé položky musí být příjemce.')
      if(!iban&&(!item.bank_account||!item.bank_code))throw new Error('U každé položky doplňte účet včetně kódu banky nebo IBAN.')
      if(!item.due_date)throw new Error('U každé položky doplňte splatnost.')
      if(!Number.isFinite(item.amount)||item.amount<=0)throw new Error('Částka musí být vyšší než nula.')
      return item
    })
    let alreadyAccepted=false
    let pairingError=false
    if(!preview){
      const {data,error}=await supabase.rpc('finance_review_payment_instruction',{
        p_instruction_id:instructionId,p_items:items,p_note:$('instructionReviewNote').value.trim()||'Zkontrolováno uživatelem.'
      })
      if(error)throw error
      alreadyAccepted=data?.status==='already_accepted'
      if(!alreadyAccepted){
        try{
          const retried=await supabase.rpc('finance_retry_unmatched_bank_v2')
          pairingError=Boolean(retried.error)
        }catch{
          pairingError=true
        }
      }
    }
    closeInstructionReview()
    await load()
    activeTab='instructions'
    showActiveTab()
    if(alreadyAccepted)setStatus('Tento podklad už byl převzat do závazků.','success')
    else if(pairingError)setStatus('Podklad byl převzat do závazků. Obnovení párování s bankou se nezdařilo.','warning')
    else setStatus('Podklad byl opraven a převeden do závazků. Platební příkaz nevznikl.','success','Bez automatické platby')
  }catch(error){
    feedback.textContent=error.message||'Podklad se nepodařilo převzít.'
    setStatus(feedback.textContent,'error')
  }finally{
    submit.disabled=false
  }
}
async function materializeInstruction(id,historical=false){
  const prompt=historical?'Označit tento podklad pouze jako historický? Nevznikne z něj otevřený závazek ani platební příkaz.':'Převzít položky jako otevřené závazky? Platební příkaz se nevytvoří automaticky.'
  if(!confirm(prompt))return
  try{
    if(!preview){const {error}=await supabase.rpc('finance_materialize_payment_instruction_v1',{p_instruction_id:id,p_historical:historical,p_note:historical?'Označeno uživatelem jako historické/testovací.':'Převzato uživatelem po kontrole podkladu účetní.'});if(error)throw error;if(!historical){const retried=await supabase.rpc('finance_retry_unmatched_bank_v2');if(retried.error)throw retried.error}}
    await load();activeTab='instructions';showActiveTab();setStatus(historical?'Podklad je uložený pouze v historii.':'Podklad byl převeden do závazků. Platební příkaz nevznikl.','success','Bez automatické platby')
  }catch(error){setStatus(`Podklad nelze převzít: ${error.message}`,'error')}
}
function openBankResolve(row){
  activeBankRow=row
  $('bankResolveTransaction').innerHTML=`<div><span>Datum</span><strong>${date(row.booked_on)}</strong></div><div><span>Protistrana</span><strong>${escapeHtml(row.counterparty_name||'—')}</strong></div><div><span>VS</span><strong>${escapeHtml(row.variable_symbol||'—')}</strong></div><div><span>Částka</span><strong>${money(row.remaining_to_match,row.currency)}</strong></div>`
  $('bankResolutionNote').value='';$('bankLiabilityDescription').value=row.message||row.counterparty_name||'Bankovní výdaj';$('bankResolutionType').value='missing_document';$('bankResolveModal').classList.add('show')
}
function closeBankResolve(){$('bankResolveModal').classList.remove('show');activeBankRow=null}
async function resolveBank(){
  if(!activeBankRow)return
  try{const note=$('bankResolutionNote').value.trim();if(!preview){const {error}=await supabase.rpc('finance_resolve_bank_transaction_v2',{p_bank_transaction_id:activeBankRow.id,p_resolution_type:$('bankResolutionType').value,p_note:note});if(error)throw error}closeBankResolve();await load();activeTab='bank';showActiveTab();setStatus('Vysvětlení pohybu bylo uloženo. Originál výpisu zůstal beze změny.','success')}catch(error){setStatus(error.message,'error')}
}
async function createLiabilityFromBank(){
  if(!activeBankRow)return
  try{if(!preview){const {error}=await supabase.rpc('finance_create_liability_from_bank_v1',{p_bank_transaction_id:activeBankRow.id,p_category:$('bankLiabilityCategory').value,p_description:$('bankLiabilityDescription').value.trim()});if(error)throw error}closeBankResolve();await load();activeTab='bank';showActiveTab();setStatus('Chybějící závazek byl vytvořen a bankovní pohyb je spárovaný.','success')}catch(error){setStatus(error.message,'error')}
}
async function reopenBank(id){try{if(!preview){const {error}=await supabase.rpc('finance_reopen_bank_transaction_v1',{p_bank_transaction_id:id});if(error)throw error}await load();activeTab='bank';showActiveTab();setStatus('Pohyb je znovu ve frontě ke kontrole.','success')}catch(error){setStatus(error.message,'error')}}
async function sha256File(file){const hash=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());return [...new Uint8Array(hash)].map(value=>value.toString(16).padStart(2,'0')).join('')}
const safeFileName=value=>String(value||'podklad').normalize('NFKD').replace(/[^a-zA-Z0-9._-]+/g,'-').slice(0,100)
async function uploadFinanceFiles(files){
  const list=Array.from(files||[]);if(!list.length)return
  let done=0
  try{for(const file of list){setStatus(`Nahrávám a zpracovávám ${done+1}/${list.length}: ${file.name}…`,'','AI + bezpečný import');const sha=await sha256File(file),path=`uploads/${new Date().toISOString().slice(0,7)}/${crypto.randomUUID()}-${safeFileName(file.name)}`
    const uploaded=await supabase.storage.from('finance-private').upload(path,file,{contentType:file.type||'application/octet-stream'});if(uploaded.error)throw uploaded.error
    const queued=await supabase.from('finance_document_intake_queue').insert({source_kind:'upload',file_name:file.name,mime_type:file.type||'application/octet-stream',size_bytes:file.size,sha256:sha,storage_path:path,status:'queued'}).select('id').single()
    if(queued.error){await supabase.storage.from('finance-private').remove([path]);throw queued.error}
    const processed=await supabase.functions.invoke('finance-document-ai',{body:{queue_id:queued.data.id}});if(processed.error||processed.data?.error)throw processed.error||new Error(processed.data.error);done++}
    await load();setStatus(`${done} souborů bylo bezpečně zpracováno.`,'success','Faktury · podklady · bankovní výpisy')
  }catch(error){setStatus(`Zpracováno ${done}/${list.length}. ${error.message}`,'error')}finally{$('financeUpload').value=''}
}
function recurringCategoryOptions(selected=''){return `<option value="">Automaticky podle typu</option>`+financeCategories.map(row=>`<option value="${escapeHtml(row.category_key)}" ${row.category_key===selected?'selected':''}>${escapeHtml(row.label)}</option>`).join('')}
function setRecurringFrequencyVisibility(){$('recurringEveryWrap').style.display=$('recurringFrequency').value==='custom_months'?'block':'none'}
function setRecurringDocumentMode(){$('recurringLead').disabled=$('recurringRequiresDocument').checked}
function openRecurring(id=null){
  activeRecurring=id?recurringCommitments.find(row=>Number(row.id)===Number(id)):null
  const row=activeRecurring||{},payment=row.payment_details||{},defaultStart=new Date();defaultStart.setDate(defaultStart.getDate()+30)
  $('recurringModalTitle').textContent=activeRecurring?'Upravit pravidelný závazek':'Nový pravidelný závazek'
  $('recurringName').value=row.name||'';$('recurringType').value=row.commitment_type||'rent';$('recurringSupplier').value=row.supplier_name||''
  $('recurringCategory').innerHTML=recurringCategoryOptions(row.category_key||'');$('recurringAmount').value=row.amount||'';$('recurringCurrency').value=row.currency||'CZK'
  $('recurringFrequency').value=row.frequency||'monthly';$('recurringEvery').value=row.every_n_months||1;$('recurringStart').value=row.starts_on||defaultStart.toISOString().slice(0,10);$('recurringEnd').value=row.ends_on||''
  $('recurringLead').value=String(row.liability_lead_days??30);$('recurringReference').value=row.contract_reference||''
  $('recurringAccount').value=payment.iban||[payment.bank_account,payment.bank_code].filter(Boolean).join('/')||'';$('recurringVs').value=payment.variable_symbol||'';$('recurringMessage').value=payment.message||'';$('recurringNote').value=row.note||''
  $('recurringRequiresDocument').checked=row.requires_document??true;setRecurringFrequencyVisibility();setRecurringDocumentMode();$('recurringModal').classList.add('show')
}
function closeRecurring(){$('recurringModal').classList.remove('show');activeRecurring=null}
async function saveRecurring(){
  const button=$('recurringSave')
  try{
    const account=$('recurringAccount').value.trim(),iban=/^[A-Z]{2}/i.test(account)?account.replace(/\s/g,'').toUpperCase():null,parts=iban?[]:account.split('/')
    const payload={id:activeRecurring?.id||null,name:$('recurringName').value.trim(),commitment_type:$('recurringType').value,supplier_name:$('recurringSupplier').value.trim()||null,
      category_key:$('recurringCategory').value||null,amount:Number($('recurringAmount').value),currency:$('recurringCurrency').value,frequency:$('recurringFrequency').value,
      every_n_months:Number($('recurringEvery').value||1),starts_on:$('recurringStart').value,ends_on:$('recurringEnd').value||null,liability_lead_days:Number($('recurringLead').value||0),
      materialize_days_ahead:365,requires_document:$('recurringRequiresDocument').checked,active:activeRecurring?.active??true,contract_reference:$('recurringReference').value.trim()||null,
      payment_details:{bank_account:iban?null:parts[0]?.replace(/\s/g,'')||null,bank_code:iban?null:parts[1]?.replace(/\D/g,'')||null,iban,variable_symbol:$('recurringVs').value.replace(/\D/g,'')||null,message:$('recurringMessage').value.trim()||null},note:$('recurringNote').value.trim()||null}
    if(!payload.name)throw new Error('Doplňte název závazku.');if(!(payload.amount>0))throw new Error('Doplňte platnou částku.');if(!payload.starts_on)throw new Error('Doplňte první splatnost.')
    button.disabled=true;button.textContent='Ukládám…'
    if(!preview){const {error}=await supabase.rpc('finance_save_recurring_commitment_v3',{p_payload:payload});if(error)throw error}
    closeRecurring();await load();setStatus('Pravidelný závazek je uložený a splatnosti byly doplněny. Bankovní příkaz nevznikl.','success','Bez automatické platby')
  }catch(error){setStatus(`Pravidelný závazek nelze uložit: ${error.message}`,'error')}
  finally{button.disabled=false;button.textContent='Uložit závazek'}
}
async function toggleRecurring(id){
  const row=recurringCommitments.find(item=>Number(item.id)===Number(id));if(!row)return
  if(row.active&&!confirm(`Pozastavit „${row.name}“? Budoucí nezaplacené splatnosti se zruší, historie zůstane zachovaná.`))return
  try{if(!preview){const {error}=await supabase.rpc('finance_set_recurring_active_v3',{p_commitment_id:id,p_active:!row.active});if(error)throw error}await load();setStatus(row.active?'Pravidelný závazek byl pozastaven.':'Pravidelný závazek je znovu aktivní.','success','Bez automatické platby')}catch(error){setStatus(error.message,'error')}
}
async function skipRecurring(id){
  const row=recurringOccurrences.find(item=>Number(item.id)===Number(id));if(!row||!confirm(`Přeskočit splatnost ${date(row.due_date)} u „${row.commitment_name}“?`))return
  try{if(!preview){const {error}=await supabase.rpc('finance_skip_expected_obligation_v3',{p_obligation_id:id,p_note:'Přeskočeno uživatelem v agendě závazků.'});if(error)throw error}await load();setStatus('Splatnost byla přeskočena. Ostatní termíny zůstávají beze změny.','success')}catch(error){setStatus(error.message,'error')}
}
function showActiveTab(){
  document.querySelectorAll('[data-tab]').forEach(button=>button.classList.toggle('active',button.dataset.tab===activeTab))
  $('liabilityPanel').style.display=activeTab==='liabilities'?'block':'none';$('instructionPanel').style.display=activeTab==='instructions'?'block':'none';$('orderPanel').style.display=activeTab==='orders'?'block':'none';$('bankPanel').style.display=activeTab==='bank'?'block':'none'
}
function renderAll(){renderMetrics();renderLiabilities();renderRecurring();renderInstructions();renderOrders();renderBank();renderCardSettlements()}
async function loadDocumentPages(buildQuery){
  const rows=[],pageSize=500
  for(let offset=0;;offset+=pageSize){
    const {data,error}=await buildQuery().range(offset,offset+pageSize-1)
    if(error)return {error}
    rows.push(...data)
    if(data.length<pageSize)return {data:rows}
  }
}
async function load(){
  if(preview){liabilities=[{id:1,source_provider:'recurring_commitment',internal_number:'PZ-26-000001',description:'Ukázkový leasing',payee_name:'DEMO Leasing',category:'Splátky a financování',due_date:'2026-12-08',currency:'CZK',total_amount:12768.79,actual_remaining_amount:12768.79,bank_unconfirmed_amount:12768.79,ordered_amount:0,orderable_remaining_amount:12768.79,bank_confirmed_amount:0,payment_status:'unpaid',accounting_status:'not_prepared'}];instructions=[{id:1,title:'Mzdy a odvody – listopad',sender_address:'ucetni@example.cz',message_received_at:'2026-11-28',period_from:'2026-11-01',period_to:'2026-11-30',currency:'CZK',total_amount:45200,confidence:98,status:'needs_review',warnings:['Ověřit účet jedné položky.']}];instructionItems=[{instruction_id:1,payee_name:'Ukázkový zaměstnanec',amount:45200,currency:'CZK'}];invoiceTargets=[{id:2,internal_number:'FP-DEMO-01',supplier_name:'DEMO dodavatel',document_number:'DEMO-2026-01',due_date:'2026-11-22',currency:'CZK',total_amount:1234.56,operational_remaining_amount:1234.56,variable_symbol:'20260001',bank_account:'123456789/0100'}];orders=[];bank=[{id:11,booked_on:'2026-11-20',counterparty_name:'DEMO Italia',amount:-220.44,currency:'EUR',remaining_to_match:220.44,workflow_state:'review',match_state:'review',missing_document_candidate:true,review_reason:'Doklad je v Money vedený v korunách.',age_days:9,message:'Náhradní díly',matched_targets:[]}];bankCandidates=[{bank_transaction_id:11,invoice_id:12,internal_number:'FP260999',supplier_name:'DEMO Italia',invoice_amount:5531.83,invoice_currency:'CZK',bank_amount:220.44,bank_currency:'EUR',confidence:95,direct_reference:false,date_distance:10,reason:'Shoduje se dodavatel a přepočet odpovídá kurzu 25,09 CZK/EUR.'}];cardSettlements=[{id:1,settlement_date:'2026-11-29',control_date:'2026-11-28',provider:'Global Payments',merchant_id:'728650001',currency:'CZK',transaction_count:464,reported_card_amount:11365,gross_amount:11264,card_variance:101,fee_amount:390.82,net_amount:10873.18,warning_terminal_count:4,control_state:'warning',status:'awaiting_bank'}];cardTerminals=[];financeCategories=[{category_key:'loan',label:'Splátky a financování'},{category_key:'premises',label:'Nájem a provoz'}];recurringCommitments=[{id:1,name:'Ukázkový leasing',commitment_type:'leasing',supplier_name:'DEMO Leasing',amount:12768.79,currency:'CZK',frequency:'monthly',every_n_months:1,starts_on:'2026-12-08',next_due_on:'2027-01-08',liability_lead_days:30,requires_document:false,active:true,open_occurrences:2,nearest_due_date:'2026-12-08',payment_account:'123456789',payment_details:{bank_account:'123456789',bank_code:'0100',variable_symbol:'12345'}}];recurringOccurrences=[{id:1,commitment_id:1,commitment_name:'Ukázkový leasing',supplier_name:'DEMO Leasing',due_date:'2026-12-08',expected_amount:12768.79,currency:'CZK',status:'confirmed',liability_id:1,liability_number:'PZ-26-000001',liability_payment_status:'unpaid',requires_document:false},{id:2,commitment_id:1,commitment_name:'Ukázkový leasing',supplier_name:'DEMO Leasing',due_date:'2027-01-08',expected_amount:13149.79,currency:'CZK',status:'expected',requires_document:false}];renderAll();setStatus('Vývojový náhled je připravený.','success','Smyšlená demo data');return}
  try{
    const [{data:l,error:le},{data:o,error:oe},{data:b,error:be},{data:review,error:re},{data:candidates,error:candidateError},{data:invoices,error:ie},{data:instructionRows,error:instructionError},{data:itemRows,error:itemError},{data:recurringRows,error:recurringError},{data:occurrenceRows,error:occurrenceError},{data:categoryRows,error:categoryError}]=await Promise.all([
      loadDocumentPages(()=>supabase.from('finance_liability_overview_v1').select('*').order('due_date',{ascending:false}).order('id')),
      supabase.from('finance_payment_batches').select('*').order('requested_execution_date',{ascending:false}),
      supabase.from('finance_bank_transaction_overview_v2').select('*').eq('work_queue_scope','current').order('booked_on',{ascending:false}).order('id',{ascending:false}).limit(500),
      supabase.from('finance_bank_transaction_overview_v2').select('*').eq('work_queue_scope','current').in('workflow_state',['review','partial_review','waiting_document']).order('booked_on',{ascending:false}).order('id',{ascending:false}),
      supabase.rpc('finance_paid_invoice_reconciliation_candidates_v4'),
      loadDocumentPages(()=>supabase.from('finance_received_invoice_overview_v1').select('id,internal_number,supplier_name,document_number,due_date,currency,total_amount,operational_remaining_amount,variable_symbol,bank_account,payment_status').gt('operational_remaining_amount',.009).order('due_date',{ascending:false}).order('id')),
      supabase.from('finance_payment_instructions_v3').select('*').order('message_received_at',{ascending:false}).limit(250),
      supabase.from('finance_payment_instruction_items_v3').select('*').order('line_number'),
      supabase.from('finance_recurring_commitment_overview_v3').select('*').order('active',{ascending:false}).order('nearest_due_date'),
      supabase.from('finance_expected_obligation_overview_v3').select('*').gte('due_date',new Date(Date.now()-90*86400000).toISOString().slice(0,10)).order('due_date').limit(250),
      supabase.from('finance_categories_v2').select('category_key,label').eq('active',true).order('sort_order')
    ])
    if(le)throw le;if(oe)throw oe;if(be)throw be;if(re)throw re;if(candidateError)throw candidateError;if(ie)throw ie;if(instructionError)throw instructionError;if(itemError)throw itemError;if(recurringError)throw recurringError;if(occurrenceError)throw occurrenceError;if(categoryError)throw categoryError
    liabilities=l||[];orders=o||[];bankCandidates=candidates||[];invoiceTargets=invoices||[];instructions=instructionRows||[];instructionItems=itemRows||[];recurringCommitments=recurringRows||[];recurringOccurrences=occurrenceRows||[];financeCategories=categoryRows||[]
    bank=[...new Map([...(review||[]),...(b||[])].map(row=>[row.id,row])).values()].sort((a,b)=>String(b.booked_on).localeCompare(String(a.booked_on))||Number(b.id)-Number(a.id))
    const categories=[...new Set(liabilities.map(r=>r.category).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'cs'))
    $('categoryFilter').innerHTML='<option value="">Všechny kategorie</option>'+categories.map(x=>`<option>${escapeHtml(x)}</option>`).join('')
    const latestKey=bank[0]?.source_file_sha256||bank[0]?.statement_number||bank[0]?.booked_on
    const unresolved=bank.filter(row=>['review','partial_review','waiting_document'].includes(row.workflow_state||row.match_state))
    const latestReviewCount=unresolved.filter(row=>(row.source_file_sha256||row.statement_number||row.booked_on)===latestKey).length
    renderAll();setStatus('Závazky a bankovní pohyby jsou aktuální.','success',`${integer(unresolved.length)} nespárovaných nebo čekajících na doklad · ${integer(latestReviewCount)} z posledního výpisu`)
    const [settlementResult,terminalResult]=await Promise.allSettled([
      supabase.from('finance_card_settlement_overview_v1').select('*').order('settlement_date',{ascending:false}).limit(90),
      supabase.from('finance_card_terminal_control_v1').select('*').order('settlement_date',{ascending:false})
    ])
    const settlementValue=settlementResult.status==='fulfilled'?settlementResult.value:null,terminalValue=terminalResult.status==='fulfilled'?terminalResult.value:null
    if(settlementValue&&!settlementValue.error)cardSettlements=settlementValue.data||[]
    if(terminalValue&&!terminalValue.error)cardTerminals=terminalValue.data||[]
    renderCardSettlements()
    const cardError=settlementValue?.error||terminalValue?.error||(settlementResult.status==='rejected'?settlementResult.reason:null)||(terminalResult.status==='rejected'?terminalResult.reason:null)
    if(cardError)setStatus('Finance jsou načtené; pouze kontrolu karetních terminálů se nyní nepodařilo obnovit.','warning','Ostatní data zůstávají dostupná')
  }catch(error){console.error(error);setStatus(`Data se nepodařilo načíst: ${error.message}`,'error')}
}
function openImport(){importState={file:null,parsed:null,sha:null};$('xmlFile').value='';['previewCount','previewOpen','previewOrdered','previewOrderable'].forEach(id=>$(id).textContent='—');$('previewNote').style.display='none';$('importRun').disabled=true;$('importModal').classList.add('show')}
function closeImport(){$('importModal').classList.remove('show')}
async function previewFile(){const file=$('xmlFile').files?.[0];if(!file)return;try{const buffer=await file.arrayBuffer(),parsed=parseMoneyLiabilitiesXml(new TextDecoder('utf-8').decode(buffer));importState={file,parsed,sha:await sha256Hex(buffer)};$('previewCount').textContent=integer(parsed.summary.liabilities);$('previewOpen').textContent=money(parsed.summary.actual_remaining_amount);$('previewOrdered').textContent=money(parsed.summary.ordered_amount);$('previewOrderable').textContent=money(parsed.summary.orderable_remaining_amount);$('previewNote').style.display='block';$('previewNote').innerHTML=`<strong>${escapeHtml(file.name)}</strong><br>Export ${escapeHtml(parsed.exported_at||'—')} · SHA-256 ${escapeHtml(importState.sha.slice(0,12))}…`;$('importRun').disabled=false}catch(error){setStatus(`XML nelze načíst: ${error.message}`,'error')}}
async function runImport(){if(!importState.parsed)return;const button=$('importRun'),chunks=[];for(let i=0;i<importState.parsed.rows.length;i+=75)chunks.push(importState.parsed.rows.slice(i,i+75));button.disabled=true;try{for(let i=0;i<chunks.length;i++){button.textContent=`Načítám ${i+1}/${chunks.length}…`;if(preview)continue;const {error}=await supabase.rpc('finance_import_money_liabilities_v1',{p_rows:chunks[i],p_file_name:importState.file.name,p_file_sha256:importState.sha,p_exported_at:importState.parsed.exported_at,p_total_rows:importState.parsed.rows.length,p_is_final:i===chunks.length-1});if(error)throw error}closeImport();await load();setStatus(`Načteno ${integer(importState.parsed.rows.length)} závazků z Money S3.`,'success','Bez MD/D a bez duplicit')}catch(error){setStatus(`Import se nezdařil: ${error.message}`,'error')}finally{button.disabled=false;button.textContent='Načíst do evidence'}}

document.querySelectorAll('[data-tab]').forEach(btn=>btn.addEventListener('click',()=>{activeTab=btn.dataset.tab;showActiveTab();if(activeTab==='bank'){$('bankStateFilter').value='review_latest';renderBank()}}))
;['searchInput','statusFilter','categoryFilter'].forEach(id=>$(id).addEventListener(id==='searchInput'?'input':'change',renderLiabilities))
$('resetLiabilityFiltersBtn').addEventListener('click',()=>{$('searchInput').value='';$('statusFilter').value='';$('categoryFilter').value='';renderLiabilities();$('searchInput').focus()})
$('bankSearchInput').addEventListener('input',renderBank);$('bankStateFilter').addEventListener('change',renderBank)
$('resetBankFiltersBtn').addEventListener('click',()=>{$('bankSearchInput').value='';$('bankStateFilter').value='review_latest';renderBank();$('bankSearchInput').focus()})
$('instructionBody').addEventListener('click',event=>{const review=event.target.closest('[data-review-instruction]'),historical=event.target.closest('[data-historical-instruction]');if(review)openInstructionReview(Number(review.dataset.reviewInstruction));else if(historical)materializeInstruction(Number(historical.dataset.historicalInstruction),true)})
$('bankBody').addEventListener('click',event=>{const paidButton=event.target.closest('[data-match-paid]'),matchButton=event.target.closest('[data-match-bank]'),unmatchButton=event.target.closest('[data-unmatch-id]'),resolveButton=event.target.closest('[data-resolve-bank]'),reopenButton=event.target.closest('[data-reopen-bank]');if(paidButton)matchPaidMoneyInvoice(Number(paidButton.dataset.matchPaid),Number(paidButton.dataset.invoiceId));else if(matchButton){const row=bank.find(item=>Number(item.id)===Number(matchButton.dataset.matchBank));if(row)openBankMatch(row)}else if(unmatchButton)rejectManualMatch(Number(unmatchButton.dataset.unmatchId));else if(resolveButton){const row=bank.find(item=>Number(item.id)===Number(resolveButton.dataset.resolveBank));if(row)openBankResolve(row)}else if(reopenButton)reopenBank(Number(reopenButton.dataset.reopenBank))})
$('bankTargetKind').addEventListener('change',renderTargetOptions);$('bankTargetSearch').addEventListener('input',renderTargetOptions);$('bankTargetSelect').addEventListener('change',()=>updateTargetHint(true))
$('bankMatchClose').addEventListener('click',closeBankMatch);$('bankMatchCancel').addEventListener('click',closeBankMatch);$('bankMatchSave').addEventListener('click',saveBankMatch);$('bankMatchModal').addEventListener('click',event=>{if(event.target===$('bankMatchModal'))closeBankMatch()})
$('bankResolveClose').addEventListener('click',closeBankResolve);$('bankResolveCancel').addEventListener('click',closeBankResolve);$('bankResolveSave').addEventListener('click',resolveBank);$('bankCreateLiability').addEventListener('click',createLiabilityFromBank);$('bankResolveModal').addEventListener('click',event=>{if(event.target===$('bankResolveModal'))closeBankResolve()})
$('instructionReviewClose').addEventListener('click',closeInstructionReview);$('instructionReviewCancel').addEventListener('click',closeInstructionReview);$('instructionReviewSave').addEventListener('click',saveInstructionAndMaterialize);$('instructionReviewHistorical').addEventListener('click',()=>{const id=activeInstruction?.id;closeInstructionReview();if(id)materializeInstruction(id,true)});$('instructionReviewModal').addEventListener('click',event=>{if(event.target===$('instructionReviewModal'))closeInstructionReview()})
$('newRecurringBtn').addEventListener('click',()=>openRecurring());$('recurringClose').addEventListener('click',closeRecurring);$('recurringCancel').addEventListener('click',closeRecurring);$('recurringSave').addEventListener('click',saveRecurring);$('recurringFrequency').addEventListener('change',setRecurringFrequencyVisibility);$('recurringRequiresDocument').addEventListener('change',setRecurringDocumentMode);$('recurringModal').addEventListener('click',event=>{if(event.target===$('recurringModal'))closeRecurring()})
$('recurringBody').addEventListener('click',event=>{const edit=event.target.closest('[data-edit-recurring]'),toggle=event.target.closest('[data-toggle-recurring]');if(edit)openRecurring(Number(edit.dataset.editRecurring));else if(toggle)toggleRecurring(Number(toggle.dataset.toggleRecurring))})
$('recurringOccurrenceBody').addEventListener('click',event=>{const skip=event.target.closest('[data-skip-recurring]');if(skip)skipRecurring(Number(skip.dataset.skipRecurring))})
$('importBtn').addEventListener('click',openImport);$('importClose').addEventListener('click',closeImport);$('importCancel').addEventListener('click',closeImport);$('xmlFile').addEventListener('change',previewFile);$('importRun').addEventListener('click',runImport);$('importModal').addEventListener('click',e=>{if(e.target===$('importModal'))closeImport()})
$('financeUploadBtn').addEventListener('click',()=>$('financeUpload').click());$('financeUpload').addEventListener('change',event=>uploadFinanceFiles(event.target.files))
if(activeTab==='bank'&&query.get('state'))$('bankStateFilter').value=query.get('state')
document.querySelectorAll('[data-finance-section]').forEach((item)=>item.classList.toggle('active',item.dataset.financeSection===(activeTab==='bank'?'bank':'liabilities')))
showActiveTab()
if(window.OlvendSidebar){window.OlvendSidebar.initMobileNav($('mobileNavShell'));window.OlvendSidebar.setActive(activeTab==='bank'?'bank-unmatched':'liabilities')}
load()
