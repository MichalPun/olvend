const compact = value => String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase()

export function normalizeDocumentDate(value) {
  const text=String(value||'').trim()
  let year,month,day
  let match=text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if(match)[year,month,day]=match.slice(1).map(Number)
  else {
    match=text.match(/^(\d{1,2})\s*\.\s*(\d{1,2})\s*\.\s*(\d{4})$/)
    if(!match)return null
    ;[day,month,year]=match.slice(1).map(Number)
  }
  const date=new Date(Date.UTC(year,month-1,day))
  if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return null
  return `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`
}

export function isPayrollSupportingAttachment(extracted = {}, queue = {}) {
  const signal=compact(`${queue.file_name||''} ${queue.subject||''} ${extracted.title||''} ${(extracted.warnings||[]).join(' ')}`)
  const collapsed=signal.replace(/[^a-z0-9]+/g,'')
  const payslipSignal=/(vyplatni(pask|listek|listk|list)|vyplatnic|payslip)/.test(collapsed)
  if(!payslipSignal)return false
  const items=Array.isArray(extracted.items)?extracted.items:[]
  return !items.length || items.every(item=>!String(item?.bank_account||'').trim()&&!String(item?.iban||'').trim())
}

export function decodeXmlText(bytes) {
  const raw=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes)
  const header=String.fromCharCode(...raw.subarray(0,Math.min(raw.length,512)))
  const declared=String(header.match(/<\?xml[^>]*encoding=["']\s*([^"']+)/i)?.[1]||'').trim().toLowerCase()
  let encoding='utf-8'
  if(/^(windows-1250|cp1250|x-cp1250)$/.test(declared))encoding='windows-1250'
  else if(/^(iso-8859-2|latin2|iso-ir-101)$/.test(declared))encoding='iso-8859-2'
  else if(/^(utf-16|utf-16le)$/.test(declared)||(raw[0]===0xff&&raw[1]===0xfe))encoding='utf-16le'
  else if(declared==='utf-16be'||(raw[0]===0xfe&&raw[1]===0xff))encoding='utf-16be'
  return new TextDecoder(encoding).decode(raw)
}

export function inferDueDate(issueDate, defaultDueDays, previousInvoices = []) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(issueDate||'')))return null
  const hasDefault=defaultDueDays!==null&&defaultDueDays!==undefined&&String(defaultDueDays).trim()!==''
  let days=hasDefault?Number(defaultDueDays):Number.NaN
  let source='supplier_default'
  if(!Number.isInteger(days)||days<0||days>180){
    source='supplier_history'
    const terms=previousInvoices.map(row=>{
      if(!/^\d{4}-\d{2}-\d{2}$/.test(String(row?.issue_date||''))||!/^\d{4}-\d{2}-\d{2}$/.test(String(row?.due_date||'')))return null
      const start=Date.parse(`${row.issue_date}T00:00:00Z`),end=Date.parse(`${row.due_date}T00:00:00Z`)
      const value=Math.round((end-start)/86400000)
      return Number.isInteger(value)&&value>=0&&value<=180?value:null
    }).filter(value=>value!==null)
    const counts=new Map()
    for(const value of terms)counts.set(value,(counts.get(value)||0)+1)
    const best=[...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0]-b[0])[0]
    if(!best||best[1]<3||best[1]/terms.length<0.6)return null
    days=best[0]
  }
  const date=new Date(`${issueDate}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate()+days)
  return {date:date.toISOString().slice(0,10),days,source}
}

export function deterministicDocumentKind(queue = {}) {
  const name=compact(queue.file_name),subject=compact(queue.subject),mime=compact(queue.mime_type)
  const signal=`${name} ${subject}`
  if (/\.gpc$/.test(name) || /gpc/.test(mime)) return 'bank_statement'
  if (/^vypis_d_\d+_(czk|eur)_\d{4}_\d{3}\.pdf$/.test(name)
    || (/vypis z uctu|bankovni vypis/.test(subject) && /\.pdf$/.test(name))) return 'bank_statement'
  // Účetní posílá výplatní pásky ve stejném e-mailu jako hromadný příkaz.
  // Pásky jsou auditní příloha, nikdy samostatný platební podklad.
  const collapsedName=name.replace(/[^a-z0-9]+/g,'')
  if (/(vyplatni(pask|listek|listk|list)|vyplatnic|payslip)/.test(collapsedName)) return 'supporting_attachment'
  if (/global payments/.test(signal) && /(faktur|dobropis|credit note)/.test(signal)) return 'invoice'
  if (/^\d{7,12}_\d{8}_(czk|eur)\.pdf$/.test(name)
    || /(gpnmerchant|vypis plateb|výpis plateb)/.test(signal)) return 'card_settlement'
  if (/\.(isdoc|isdocx)$/.test(name) || /isdoc/.test(mime)) return 'invoice'
  const invoiceSignal=/(faktura|invoice|danovy doklad|vyuctovani)/.test(signal)
  if (!invoiceSignal && /(cenov.{0,3}nabid|nabidka|quotation|price quote|quote|odhad ceny|naceneni)/.test(signal)) return 'non_financial'
  if (/(prikaz|podklad|rekapitulace|vyuctovani).*(mz|odvod|social|zdravot|dph|dan)/.test(signal)
    || /(mzdy|odvody|socialni pojisteni|zdravotni pojisteni|dph k uhrade)/.test(signal)) return 'payment_instruction'
  return null
}

export function normalizeInstruction(extracted = {}, queue = {}) {
  const items=(Array.isArray(extracted.items)?extracted.items:[]).map((item,index)=>({
    line_number:index+1,
    liability_type:item.liability_type || 'other',
    payee_name:String(item.payee_name || item.employee_name || 'Neurčený příjemce').trim(),
    employee_name:item.employee_name ? String(item.employee_name).trim() : null,
    bank_account:item.bank_account ? String(item.bank_account).replace(/\s/g,'') : null,
    bank_code:item.bank_code ? String(item.bank_code).replace(/\D/g,'').slice(0,4) : null,
    iban:item.iban ? String(item.iban).replace(/\s/g,'').toUpperCase() : null,
    variable_symbol:item.variable_symbol ? String(item.variable_symbol).replace(/\D/g,'') : null,
    constant_symbol:item.constant_symbol ? String(item.constant_symbol).replace(/\D/g,'') : null,
    specific_symbol:item.specific_symbol ? String(item.specific_symbol).replace(/\D/g,'') : null,
    payment_message:item.payment_message ? String(item.payment_message).trim() : null,
    due_date:normalizeDocumentDate(item.due_date),
    amount:Number(item.amount || 0),currency:String(item.currency || extracted.currency || 'CZK').toUpperCase(),
    confidence:Math.max(0,Math.min(100,Number(item.confidence || 0))),
    warnings:Array.isArray(item.warnings)?item.warnings.map(String):[]
  })).filter(item=>item.amount>0)
  const warnings=Array.isArray(extracted.warnings)?extracted.warnings.map(String):[]
  for (const item of items) {
    if (!item.bank_account && !item.iban) item.warnings.push('Chybí bankovní účet nebo IBAN.')
    if (!item.due_date) item.warnings.push('Chybí datum splatnosti.')
    if (item.payee_name==='Neurčený příjemce') item.warnings.push('Chybí příjemce platby.')
  }
  const confidence=Math.max(0,Math.min(100,Number(extracted.confidence || 0)))
  const historical=Boolean(extracted.is_historical)
    || /(test|zkouska|histor|jiz uhrazen|nehradit|nezadavat znovu)/.test(compact(`${queue.subject||''} ${extracted.title||''}`))
  const hasBlockingWarning=item=>item.warnings.some(warning=>!/(nazev prijemce.*zkracen)/.test(compact(warning)))
  const needsReview=confidence<99 || !items.length || items.some(item=>item.confidence<99 || hasBlockingWarning(item))
  return {
    instruction_type:extracted.instruction_type || 'other',title:String(extracted.title || queue.subject || 'Podklad k úhradě').trim(),
    period_from:/^\d{4}-\d{2}-\d{2}$/.test(String(extracted.period_from||''))?extracted.period_from:null,
    period_to:/^\d{4}-\d{2}-\d{2}$/.test(String(extracted.period_to||''))?extracted.period_to:null,
    currency:String(extracted.currency || items[0]?.currency || 'CZK').toUpperCase(),
    total_amount:items.reduce((sum,item)=>sum+item.amount,0),confidence,
    is_historical:historical,warnings:[...warnings,...items.flatMap(item=>item.warnings)],
    status:historical?'historical':needsReview?'needs_review':'ready',items
  }
}

function gpcDate(value) {
  const text=String(value||'').trim()
  if(!/^\d{6}$/.test(text)||text==='000000')return null
  const day=Number(text.slice(0,2)),month=Number(text.slice(2,4)),year=2000+Number(text.slice(4,6))
  const date=new Date(Date.UTC(year,month-1,day))
  return date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day
    ? `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`:null
}

async function sha256Hex(bytes) {
  const digest=await crypto.subtle.digest('SHA-256',bytes)
  return [...new Uint8Array(digest)].map(value=>value.toString(16).padStart(2,'0')).join('')
}

export async function normalizePdfBankStatement(extracted = {}, queue = {}, bytes = new Uint8Array()) {
  const raw=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes)
  const sourceSha=await sha256Hex(raw)
  const currency=String(extracted.currency||queue.file_name?.match(/_(CZK|EUR)_/i)?.[1]||'CZK').toUpperCase()
  const accountId=String(extracted.account_id||'').replace(/\s/g,'').replace(/^0+/,'')||'0'
  const statementNumber=String(extracted.statement_number||queue.file_name?.match(/_(\d{3})\.pdf$/i)?.[1]||'').trim()||null
  const inputRows=Array.isArray(extracted.transactions)?extracted.transactions:[]
  const warnings=Array.isArray(extracted.warnings)?extracted.warnings.map(String):[]
  const rows=[]
  for(let index=0;index<inputRows.length;index+=1){
    const item=inputRows[index]||{},bookedOn=normalizeDocumentDate(item.booked_on),valueOn=normalizeDocumentDate(item.value_on)
    const amount=Number(item.amount),itemCurrency=String(item.currency||currency).toUpperCase()
    if(!bookedOn||!Number.isFinite(amount)||Math.abs(amount)<0.00001){
      warnings.push(`Řádek ${index+1} nemá platné datum nebo částku.`)
      continue
    }
    if(itemCurrency!==currency)warnings.push(`Řádek ${index+1} má měnu ${itemCurrency}, ale výpis je v ${currency}.`)
    const sequence=index+1
    const fingerprint=new TextEncoder().encode(`${accountId}|${sourceSha}|${sequence}|${bookedOn}|${amount}|${item.counterparty_account||''}|${item.variable_symbol||''}`)
    rows.push({
      account_id:accountId,external_id:await sha256Hex(fingerprint),booked_on:bookedOn,value_on:valueOn,amount,currency:itemCurrency,
      counterparty_name:String(item.counterparty_name||'').trim()||null,counterparty_account:String(item.counterparty_account||'').replace(/\s/g,'').replace(/^0+/,'')||null,
      counterparty_bank_code:String(item.counterparty_bank_code||'').replace(/\D/g,'').slice(0,4)||null,
      variable_symbol:String(item.variable_symbol||'').replace(/\D/g,'').replace(/^0+/,'')||null,message:String(item.message||'').trim()||null,
      statement_number:statementNumber,booking_code:String(item.booking_code||'').trim()||null,source_file_name:queue.file_name||'bank-statement.pdf',
      source_file_sha256:sourceSha,source_sequence:sequence,import_sha256:sourceSha
    })
    if(Number(item.confidence||0)<99)warnings.push(`Řádek ${index+1} má jistotu pouze ${Number(item.confidence||0)} %.`)
  }
  const expectedCount=Number(extracted.transaction_count||0)
  if(expectedCount&&expectedCount!==rows.length)warnings.push(`Výpis uvádí ${expectedCount} pohybů, bezpečně vytěženo bylo ${rows.length}.`)
  const opening=Number(extracted.opening_balance),closing=Number(extracted.closing_balance),sum=rows.reduce((total,row)=>total+row.amount,0)
  const balanceDifference=Number.isFinite(opening)&&Number.isFinite(closing)?Math.round((opening+sum-closing)*100)/100:null
  if(balanceDifference!==null&&Math.abs(balanceDifference)>.02)warnings.push(`Kontrola zůstatku nesouhlasí o ${balanceDifference.toFixed(2)} ${currency}.`)
  if(!rows.length)throw new Error('PDF bankovní výpis neobsahuje žádný bezpečně vytěžený pohyb.')
  if(warnings.length)throw new Error(`PDF bankovní výpis vyžaduje kontrolu: ${warnings.join(' ')}`)
  return {rows,import_sha256:sourceSha,statement_count:1,source_name:queue.file_name||'bank-statement.pdf',statement_number:statementNumber,
    account_id:accountId,currency,opening_balance:opening,closing_balance:closing,balance_difference:balanceDifference,confidence:Number(extracted.confidence||0),warnings}
}

export async function parseGpc(bytes,fileName='statement.gpc') {
  const raw=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes)
  const sourceSha=await sha256Hex(raw),text=new TextDecoder('windows-1250').decode(raw)
  const lines=text.split(/\r?\n/),header=lines.find(line=>line.startsWith('074'))
  if(!header)throw new Error('Soubor neobsahuje hlavičku bankovního výpisu GPC (074).')
  const accountId=header.slice(3,19).replace(/^0+/,'')||'0'
  const statementNumber=header.slice(105,108).trim()
  const currency=(fileName.match(/_(CZK|EUR)_/i)?.[1]||'CZK').toUpperCase()
  const rows=[];let current=null,sequence=0
  for(const line of lines){
    if(line.startsWith('075')){
      if(current)rows.push(current)
      sequence+=1
      const code=line.slice(60,61),minor=Number(line.slice(48,60)||0)
      let amount=minor/100;if(['1','4'].includes(code))amount=-amount
      const fingerprint=new TextEncoder().encode(`${accountId}|${sourceSha}|${sequence}|${line}`)
      current={account_id:accountId,external_id:await sha256Hex(fingerprint),booked_on:gpcDate(line.slice(122,128))||gpcDate(header.slice(108,114)),
        value_on:gpcDate(line.slice(91,97)),amount,currency,counterparty_name:line.slice(97,117).trim()||null,
        counterparty_account:line.slice(19,35).replace(/^0+/,'')||null,counterparty_bank_code:line.slice(73,77).trim()||null,
        variable_symbol:line.slice(61,71).trim().replace(/^0+/,'')||null,message:null,statement_number:statementNumber||null,
        booking_code:code||null,source_file_name:fileName,source_file_sha256:sourceSha,source_sequence:sequence,import_sha256:sourceSha}
    }else if(current&&['078','079'].includes(line.slice(0,3))){
      const addition=line.slice(3).trim();if(addition)current.message=[current.message,addition].filter(Boolean).join(' ')
    }
  }
  if(current)rows.push(current)
  if(!rows.length)throw new Error('Výpis GPC neobsahuje žádný bankovní pohyb (075).')
  return {rows,import_sha256:sourceSha,statement_count:1,source_name:fileName}
}
