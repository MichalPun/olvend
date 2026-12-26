import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { XMLParser } from 'https://esm.sh/fast-xml-parser@4.5.3'
import * as XLSX from 'npm:xlsx@0.18.5'
import {
  CATEGORY_KEYS, applyRules, matchProduct, matchSupplier, matchVehicleRegistration, normalizeExtraction,
  normalizeText, outputText, parseCnbDailyRate, sameDocumentNumber, settlementPaymentState, unknownDocumentDisposition, validateExtraction
} from '../_shared/finance-ai/core.mjs'
import {decodeXmlText,deterministicDocumentKind,inferDueDate,isPayrollSupportingAttachment,normalizeInstruction,normalizePdfBankStatement,parseGpc} from '../_shared/finance-ai/intake-routing.mjs'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY') || ''
const MODEL = Deno.env.get('OPENAI_FINANCE_MODEL') || 'gpt-6.2-astra'
const INPUT_COST_PER_MILLION = Number(Deno.env.get('OPENAI_FINANCE_INPUT_COST_PER_MILLION') || 0)
const OUTPUT_COST_PER_MILLION = Number(Deno.env.get('OPENAI_FINANCE_OUTPUT_COST_PER_MILLION') || 0)
const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } })
}

function dataUrl(mime: string, bytes: Uint8Array) {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  return `data:${mime};base64,${btoa(binary)}`
}

function safeDate(value: unknown) {
  const text = String(value || '')
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null
}

async function cnbExchangeRate(currency: unknown, date: unknown) {
  const code=String(currency || '').trim().toUpperCase()
  if (!code || code==='CZK') return 1
  const sourceDate=safeDate(date) || new Date().toISOString().slice(0,10)
  const [year,month,day]=sourceDate.split('-')
  const url=`https://www.cnb.cz/en/financial-markets/foreign-exchange-market/central-bank-exchange-rate-fixing/central-bank-exchange-rate-fixing/daily.txt?date=${day}.${month}.${year}`
  const response=await fetch(url,{headers:{accept:'text/plain'}})
  if (!response.ok) throw new Error(`ČNB vrátila HTTP ${response.status}.`)
  const rate=parseCnbDailyRate(await response.text(),code)
  if (!rate) throw new Error(`ČNB nevrátila kurz měny ${code}.`)
  return rate
}

function uniqueKey(prefix: string, invoiceId: number, suffix = 'document') {
  return `${prefix}:${invoiceId}:${suffix}`
}

function isStockLine(line: any) {
  const description=normalizeText(line?.description)
  return Number(line?.quantity || 0)>0
    && Number(line?.net_amount || 0)>0
    && !/(zaokrouhlen|rounding|halerove vyrovnani)/.test(description)
}

function productQuestionCandidates(description: unknown, products: any[]) {
  const wanted=normalizeText(description)
  const semanticGroups=[
    {test:/(poharek|kelimek)/,product:/(poharek|kelimek)/},
    {test:/\bvicko\b/,product:/\bvicko\b/},
    {test:/\bmatcha\b/,product:/\bmatcha\b/},
    {test:/\b(cappuccino|kapucino)\b/,product:/\b(cappuccino|kapucino)\b/}
  ]
  const group=semanticGroups.find(item=>item.test.test(wanted))
  const pool=group ? products.filter((product:any)=>group.product.test(normalizeText(product.name))) : products
  const words=wanted.split(' ').filter((word:string)=>word.length>3 && !/\d/.test(word) && !['prichuti','papirovy','vending','logo'].includes(word))
  const scored=pool.map((product:any)=>{
    const name=normalizeText(product.name)
    return {product,score:words.reduce((sum:number,word:string)=>sum+(name.includes(word)?1:0),0)}
  }).filter((item:any)=>item.score>0).sort((a:any,b:any)=>b.score-a.score || String(a.product.name).localeCompare(String(b.product.name),'cs'))
  if (scored.length) return scored.slice(0,20).map((item:any)=>item.product)
  return group ? pool.slice(0,20) : []
}

const xmlParser = new XMLParser({ ignoreAttributes:false, attributeNamePrefix:'', removeNSPrefix:true, trimValues:true, parseTagValue:false })
const first = (value:any) => Array.isArray(value) ? value[0] : value
const xmlValue = (value:any) => {
  const node=first(value)
  if (node == null) return null
  if (typeof node === 'object') return node['#text'] == null ? null : String(node['#text']).trim()
  return String(node).trim()
}
const xmlNumber = (value:any) => {
  const parsed=Number(String(xmlValue(value) ?? '').replace(/\s/g,'').replace(',','.'))
  return Number.isFinite(parsed) ? parsed : null
}
const xmlArray = (value:any) => value == null ? [] : Array.isArray(value) ? value : [value]

function parseIsdoc(xml:string) {
  const parsed=xmlParser.parse(xml)
  const invoice=first(parsed?.Invoice || parsed?.InvoiceDocument || parsed?.CreditNote)
  if (!invoice || typeof invoice!=='object') throw new Error('V XML není platná ISDOC faktura.')
  const supplier=first(invoice.AccountingSupplierParty),party=first(supplier?.Party || supplier)
  const partyName=first(party?.PartyName),legal=first(party?.PartyLegalEntity),identification=first(party?.PartyIdentification)
  const taxScheme=first(party?.PartyTaxScheme),payment=first(invoice.PaymentMeans),accounts=first(payment?.PaymentMeansAccounts)
  const account=first(accounts?.PaymentMeansAccount || payment?.PaymentMeansAccount || accounts)
  const monetary=first(invoice.LegalMonetaryTotal || invoice.MonetaryTotal),taxTotal=first(invoice.TaxTotal)
  const rawLines=xmlArray(invoice.InvoiceLines?.InvoiceLine || invoice.InvoiceLine || invoice.CreditNoteLines?.CreditNoteLine || invoice.CreditNoteLine)
  const lines=rawLines.map((raw:any,index:number)=>{
    const line=first(raw)||{},item=first(line.Item)||{},qty=first(line.InvoicedQuantity || line.CreditedQuantity)
    const sellers=first(item.SellersItemIdentification),catalogue=first(item.CatalogueItemIdentification)
    const tax=first(line.ClassifiedTaxCategory || item.ClassifiedTaxCategory),lineTax=first(line.TaxTotal)
    const net=xmlNumber(line.LineExtensionAmount),vat=xmlNumber(lineTax?.TaxAmount),rate=xmlNumber(tax?.Percent)
    const quantity=xmlNumber(qty)
    return {
      line_number:index+1,source_line_id:xmlValue(line.ID),supplier_item_code:xmlValue(sellers?.ID),ean:xmlValue(catalogue?.ID),
      description:xmlValue(item.Description) || xmlValue(item.Name) || `Položka ${index+1}`,
      quantity:quantity ?? 0,unit_code:qty?.unitCode || null,unit_price_net:xmlNumber(line.UnitPrice || line.Price?.PriceAmount),
      net_amount:net ?? 0,vat_rate:rate,vat_amount:vat ?? (net != null && rate != null ? net*rate/100 : 0),
      total_amount:xmlNumber(line.LineExtensionAmountTaxInclusive) ?? ((net ?? 0)+(vat ?? 0)),
      lot_code:null,best_before_date:null,use_by_date:null
    }
  }).filter((line:any)=>line.description || line.quantity || line.total_amount)
  const documentTypeCode=xmlValue(invoice.InvoiceTypeCode || invoice.CreditNoteTypeCode)
  return {
    document_type:parsed?.CreditNote || ['381','383'].includes(String(documentTypeCode||'')) ? 'credit_note' : 'invoice',
    supplier_name:xmlValue(partyName?.Name) || xmlValue(party?.Name),
    supplier_company_id:xmlValue(legal?.CompanyID) || xmlValue(identification?.ID),
    supplier_tax_id:xmlValue(taxScheme?.CompanyID),document_number:xmlValue(invoice.ID),
    issue_date:xmlValue(invoice.IssueDate),taxable_date:xmlValue(invoice.TaxPointDate),due_date:xmlValue(invoice.DueDate),
    currency:xmlValue(invoice.ForeignCurrencyCode || invoice.DocumentCurrencyCode || invoice.CurrencyCode || invoice.LocalCurrencyCode) || 'CZK',
    exchange_rate:xmlNumber(invoice.CurrRate || invoice.ExchangeRate) ?? 1,
    net_amount:xmlNumber(monetary?.TaxExclusiveAmount),vat_amount:xmlNumber(taxTotal?.TaxAmount),
    total_amount:xmlNumber(monetary?.TaxInclusiveAmount || monetary?.PayableAmount),amount_due:xmlNumber(monetary?.PayableAmount),
    bank_account:xmlValue(account?.ID),bank_code:xmlValue(account?.BankCode),iban:xmlValue(account?.IBAN),swift:xmlValue(account?.BIC || account?.SWIFT),
    variable_symbol:xmlValue(invoice.VariableSymbol || payment?.PaymentReference),payment_message:xmlValue(payment?.PaymentMessage),lines
  }
}

function mergeExactDocument(ai:any,exact:any) {
  const merged={...ai}
  for (const key of ['document_type','supplier_name','supplier_company_id','supplier_tax_id','document_number','issue_date','taxable_date','due_date','currency','exchange_rate','net_amount','vat_amount','total_amount','amount_due','bank_account','bank_code','iban','swift','variable_symbol','payment_message']) {
    if (exact[key] !== null && exact[key] !== undefined && exact[key] !== '') merged[key]=exact[key]
  }
  if (exact.lines?.length) merged.lines=exact.lines.map((line:any,index:number)=>({
    ...line,category_key:ai.lines?.[index]?.category_key || ai.category_key || null,confidence:100,
    warnings:ai.lines?.[index]?.warnings || []
  }))
  merged.warnings=[...(ai.warnings || []),'Částky a položky byly převzaty přesným parserem ISDOC/XML.']
  return normalizeExtraction(merged)
}

async function authorize(req: Request) {
  const token = String(req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
  const apiKey = String(req.headers.get('apikey') || '')
  if (!token) throw Object.assign(new Error('Přihlášení je povinné.'), { status: 401 })
  // Supabase may expose the project service role either as the legacy JWT or as
  // a rotated sb_secret_ key. The gateway validates the apikey header before the
  // request reaches this function; requiring both headers to contain the same
  // secret prevents a public user JWT from taking the internal processing path.
  let tokenRole = ''
  if (token.includes('.')) {
    try {
      const payloadPart = token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')
      tokenRole = String(JSON.parse(atob(payloadPart.padEnd(Math.ceil(payloadPart.length / 4) * 4,'=')))?.role || '')
    } catch { tokenRole = '' }
  }
  const internalServiceCall = token === SERVICE_KEY
    || (token === apiKey && (token.startsWith('sb_secret_') || tokenRole === 'service_role'))
  if (internalServiceCall) return { user:{ id:'service_role' }, employee:{ id:null,role:'service_role',active:true } }
  const { data: { user }, error } = await admin.auth.getUser(token)
  if (error || !user) throw Object.assign(new Error('Přihlášení není platné.'), { status: 401 })
  const { data: employee } = await admin.from('employees').select('id,role,active').eq('auth_user_id', user.id).maybeSingle()
  if (!employee || employee.active === false || !/(admin|manager|manaž|manaz|vedouc|majitel|finance)/i.test(String(employee.role || ''))) {
    throw Object.assign(new Error('Pro zpracování finančních dokladů nemáte oprávnění.'), { status: 403 })
  }
  return { user, employee }
}

const lineSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    line_number: { type: 'integer' }, source_line_id: { type: ['string','null'] },
    supplier_item_code: { type: ['string','null'] }, ean: { type: ['string','null'] },
    description: { type: 'string' }, quantity: { type: 'number' }, unit_code: { type: ['string','null'] },
    unit_price_net: { type: ['number','null'] }, net_amount: { type: 'number' },
    vat_rate: { type: ['number','null'] }, vat_amount: { type: 'number' }, total_amount: { type: 'number' },
    category_key: { type: ['string','null'], enum: [...CATEGORY_KEYS, null] },
    lot_code: { type: ['string','null'] }, best_before_date: { type: ['string','null'] }, use_by_date: { type: ['string','null'] },
    confidence: { type: 'number', minimum: 0, maximum: 100 }, warnings: { type: 'array', items: { type: 'string' } }
  },
  required: ['line_number','source_line_id','supplier_item_code','ean','description','quantity','unit_code','unit_price_net','net_amount','vat_rate','vat_amount','total_amount','category_key','lot_code','best_before_date','use_by_date','confidence','warnings']
}

const extractionSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    document_type: { type: 'string', enum: ['invoice','credit_note','advance_invoice','other'] },
    supplier_name: { type: 'string' }, supplier_company_id: { type: ['string','null'] }, supplier_tax_id: { type: ['string','null'] },
    document_number: { type: 'string' }, issue_date: { type: ['string','null'] }, taxable_date: { type: ['string','null'] }, due_date: { type: ['string','null'] },
    currency: { type: 'string' }, exchange_rate: { type: 'number' }, net_amount: { type: 'number' }, vat_amount: { type: 'number' }, total_amount: { type: 'number' }, amount_due:{type:'number'},
    bank_account: { type: ['string','null'] }, bank_code: { type: ['string','null'] }, iban: { type: ['string','null'] }, swift: { type: ['string','null'] },
    variable_symbol: { type: ['string','null'] }, payment_message: { type: ['string','null'] },
    category_key: { type: 'string', enum: CATEGORY_KEYS }, subcategory_key: { type: ['string','null'] },
    operational_summary: { type: 'string' }, period_from: { type: ['string','null'] }, period_to: { type: ['string','null'] },
    target_kind: { type: ['string','null'], enum: ['warehouse','vehicle','machine','location','technical_job','general',null] },
    target_hint: { type: ['string','null'] }, requires_physical_receipt: { type: 'boolean' },
    confidence: { type: 'number', minimum: 0, maximum: 100 }, warnings: { type: 'array', items: { type: 'string' } },
    lines: { type: 'array', items: lineSchema }
  },
  required: ['document_type','supplier_name','supplier_company_id','supplier_tax_id','document_number','issue_date','taxable_date','due_date','currency','exchange_rate','net_amount','vat_amount','total_amount','amount_due','bank_account','bank_code','iban','swift','variable_symbol','payment_message','category_key','subcategory_key','operational_summary','period_from','period_to','target_kind','target_hint','requires_physical_receipt','confidence','warnings','lines']
}

const bankClassificationSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          transaction_id: { type: 'integer' },
          category_key: { type: 'string', enum: CATEGORY_KEYS },
          summary: { type: 'string' },
          confidence: { type: 'number', minimum: 0, maximum: 100 },
          target_kind: { type: ['string','null'], enum: ['vehicle','machine','location','general',null] },
          target_hint: { type: ['string','null'] },
          requires_document: { type: 'boolean' }
        },
        required: ['transaction_id','category_key','summary','confidence','target_kind','target_hint','requires_document']
      }
    }
  },
  required: ['items']
}

const documentKindSchema = {
  type:'object',additionalProperties:false,
  properties:{document_kind:{type:'string',enum:['invoice','payment_instruction','bank_statement','card_settlement','supporting_attachment','non_financial','unknown']},reason:{type:'string'},confidence:{type:'number',minimum:0,maximum:100}},
  required:['document_kind','reason','confidence']
}

const bankStatementTransactionSchema={
  type:'object',additionalProperties:false,
  properties:{
    booked_on:{type:'string'},value_on:{type:['string','null']},amount:{type:'number'},currency:{type:'string'},
    counterparty_name:{type:['string','null']},counterparty_account:{type:['string','null']},counterparty_bank_code:{type:['string','null']},
    variable_symbol:{type:['string','null']},message:{type:['string','null']},booking_code:{type:['string','null']},
    confidence:{type:'number',minimum:0,maximum:100}
  },
  required:['booked_on','value_on','amount','currency','counterparty_name','counterparty_account','counterparty_bank_code','variable_symbol','message','booking_code','confidence']
}
const bankStatementSchema={
  type:'object',additionalProperties:false,
  properties:{
    statement_number:{type:['string','null']},account_id:{type:'string'},currency:{type:'string'},period_from:{type:'string'},period_to:{type:'string'},
    opening_balance:{type:'number'},closing_balance:{type:'number'},transaction_count:{type:'integer'},confidence:{type:'number',minimum:0,maximum:100},
    warnings:{type:'array',items:{type:'string'}},transactions:{type:'array',items:bankStatementTransactionSchema}
  },
  required:['statement_number','account_id','currency','period_from','period_to','opening_balance','closing_balance','transaction_count','confidence','warnings','transactions']
}

const paymentInstructionItemSchema = {
  type:'object',additionalProperties:false,
  properties:{
    liability_type:{type:'string',enum:['wage_net','social_insurance','health_insurance','payroll_tax','vat','income_tax','other_tax','loan_payment','other']},
    payee_name:{type:'string'},employee_name:{type:['string','null']},bank_account:{type:['string','null']},bank_code:{type:['string','null']},iban:{type:['string','null']},
    variable_symbol:{type:['string','null']},constant_symbol:{type:['string','null']},specific_symbol:{type:['string','null']},payment_message:{type:['string','null']},
    due_date:{type:['string','null']},amount:{type:'number'},currency:{type:'string'},confidence:{type:'number',minimum:0,maximum:100},warnings:{type:'array',items:{type:'string'}}
  },
  required:['liability_type','payee_name','employee_name','bank_account','bank_code','iban','variable_symbol','constant_symbol','specific_symbol','payment_message','due_date','amount','currency','confidence','warnings']
}

const paymentInstructionSchema = {
  type:'object',additionalProperties:false,
  properties:{
    instruction_type:{type:'string',enum:['payroll','social_insurance','health_insurance','payroll_tax','vat','income_tax','mixed','other']},
    title:{type:'string'},period_from:{type:['string','null']},period_to:{type:['string','null']},currency:{type:'string'},
    is_historical:{type:'boolean'},confidence:{type:'number',minimum:0,maximum:100},warnings:{type:'array',items:{type:'string'}},
    items:{type:'array',items:paymentInstructionItemSchema}
  },
  required:['instruction_type','title','period_from','period_to','currency','is_historical','confidence','warnings','items']
}

const offsetNoticeItemSchema={
  type:'object',additionalProperties:false,
  properties:{
    document_number:{type:'string'},variable_symbol:{type:['string','null']},document_date:{type:['string','null']},
    amount:{type:'number'},currency:{type:'string'},description:{type:['string','null']}
  },
  required:['document_number','variable_symbol','document_date','amount','currency','description']
}
const offsetNoticeSchema={
  type:'object',additionalProperties:false,
  properties:{
    counterparty_name:{type:'string'},counterparty_company_id:{type:['string','null']},agreement_number:{type:['string','null']},
    document_date:{type:['string','null']},currency:{type:'string'},total_offset_amount:{type:'number'},remaining_balance:{type:'number'},
    claims_of_olmika:{type:'array',items:offsetNoticeItemSchema},liabilities_of_olmika:{type:'array',items:offsetNoticeItemSchema},
    summary:{type:'string'},confidence:{type:'number',minimum:0,maximum:100},warnings:{type:'array',items:{type:'string'}}
  },
  required:['counterparty_name','counterparty_company_id','agreement_number','document_date','currency','total_offset_amount','remaining_balance','claims_of_olmika','liabilities_of_olmika','summary','confidence','warnings']
}

const cardSettlementTerminalSchema={
  type:'object',additionalProperties:false,
  properties:{terminal_id:{type:'string'},transaction_count:{type:'integer'},gross_amount:{type:'number'},fee_amount:{type:'number'},dcc_income:{type:'number'},gratuity_amount:{type:'number'},net_amount:{type:'number'}},
  required:['terminal_id','transaction_count','gross_amount','fee_amount','dcc_income','gratuity_amount','net_amount']
}
const cardSettlementSchema={
  type:'object',additionalProperties:false,
  properties:{provider:{type:'string'},merchant_id:{type:'string'},settlement_date:{type:'string'},period_from:{type:['string','null']},period_to:{type:['string','null']},transaction_from:{type:['string','null']},transaction_to:{type:['string','null']},
    payout_reference:{type:['string','null']},bank_account_last4:{type:['string','null']},currency:{type:'string'},transaction_count:{type:'integer'},gross_amount:{type:'number'},
    fee_amount:{type:'number'},dcc_income:{type:'number'},chargeback_amount:{type:'number'},net_amount:{type:'number'},confidence:{type:'number',minimum:0,maximum:100},
    warnings:{type:'array',items:{type:'string'}},terminals:{type:'array',items:cardSettlementTerminalSchema}},
  required:['provider','merchant_id','settlement_date','period_from','period_to','transaction_from','transaction_to','payout_reference','bank_account_last4','currency','transaction_count','gross_amount','fee_amount','dcc_income','chargeback_amount','net_amount','confidence','warnings','terminals']
}

function inputContent(bytes:Uint8Array,mime:string,fileName:string,prompt:string) {
  const content:any[]=[{type:'input_text',text:prompt}]
  if(/^image\//i.test(mime))content.push({type:'input_image',image_url:dataUrl(mime,bytes),detail:'high'})
  else if(/\.(xlsx|xls)$/i.test(fileName)||/spreadsheet|excel/i.test(mime)){
    const workbook=XLSX.read(bytes,{type:'array',cellDates:true})
    const sheets=workbook.SheetNames.map(name=>`LIST: ${name}\n${XLSX.utils.sheet_to_csv(workbook.Sheets[name],{FS:'\t'})}`).join('\n\n')
    content.push({type:'input_text',text:sheets.slice(0,600000)})
  }else if(/xml|isdoc/i.test(mime)||/\.(xml|isdoc)$/i.test(fileName))content.push({type:'input_text',text:decodeXmlText(bytes)})
  else if(/text/i.test(mime)||/\.(csv|txt)$/i.test(fileName))content.push({type:'input_text',text:new TextDecoder('utf-8').decode(bytes)})
  else content.push({type:'input_file',filename:fileName||'doklad.pdf',file_data:dataUrl(mime,bytes),detail:'high'})
  return content
}

async function openAiStructured(content:any[],schema:any,name:string,instructions:string) {
  if(!OPENAI_API_KEY)throw new Error('Na serveru chybí OPENAI_API_KEY.')
  const body={model:MODEL,store:false,instructions,input:[{role:'user',content}],text:{format:{type:'json_schema',name,strict:true,schema}}}
  let response:Response|null=null,payload:any=null,attempts=0
  while(attempts<3){
    attempts+=1
    response=await fetch('https://api.openai.com/v1/responses',{method:'POST',headers:{Authorization:`Bearer ${OPENAI_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify(body)})
    payload=await response.json().catch(()=>({}))
    if(response.ok)break
    if(![408,409,429,500,502,503,504].includes(response.status)||attempts>=3)throw Object.assign(new Error(payload?.error?.message||`AI služba vrátila chybu ${response.status}.`),{attempts})
    await new Promise(resolve=>setTimeout(resolve,Math.min(3000,500*attempts*attempts)))
  }
  const value=outputText(payload);if(!value)throw new Error('AI nevrátila strukturovaný výsledek.')
  return {value:JSON.parse(value),providerRequestId:payload.id||null,usage:payload.usage||{},attempts}
}

function isOffsetNotice(queue:any){
  const text=normalizeText(`${queue?.subject||''} ${queue?.file_name||''}`)
  return /(^| )(zapocet|vzajemny zapocet|dohoda o zapoctu)( |$)/.test(text)
}

async function extractOffsetNotice(file:Blob,queue:any){
  const bytes=new Uint8Array(await file.arrayBuffer()),mime=queue.mime_type||file.type||'application/octet-stream'
  const prompt='Vytěž přesně doklad o vzájemném zápočtu firmy OLMIKA. claims_of_olmika jsou pohledávky OLMIKA vůči protistraně (typicky naše vystavené faktury). liabilities_of_olmika jsou závazky OLMIKA vůči protistraně (typicky přijaté faktury). Čísla dokladů a částky opisuj doslova. Znaménko částek vrať kladné; směr určuje seznam. Pokud dokument uvádí zůstatek po zápočtu, vrať jej v remaining_balance, jinak 0. Nic si nevymýšlej.'
  return openAiStructured(inputContent(bytes,mime,queue.file_name,prompt),offsetNoticeSchema,'olvend_offset_notice','Jsi přesný pracovník české firmy. Rozliš pohledávky OLMIKA od jejích závazků a zachovej přesná čísla dokladů i částky.')
}

async function storeOffsetReview(queue:any,extracted:any){
  const notice=extracted.value
  const received=await admin.from('finance_received_invoices').select('id,internal_number,document_number,supplier_name,total_amount,currency,payment_status,operational_remaining_amount').order('id',{ascending:false}).limit(2500)
  if(received.error)throw received.error
  const normalized=(value:any)=>normalizeText(value).replace(/[^a-z0-9]/g,'')
  const matchReceived=(item:any)=>{
    const wanted=normalized(item.document_number||item.variable_symbol)
    const candidates=(received.data||[]).filter((invoice:any)=>wanted && [invoice.document_number,invoice.internal_number].some(value=>normalized(value)===wanted))
    return {...item,matches:candidates}
  }
  const matchedReceived=(notice.liabilities_of_olmika||[]).map(matchReceived)
  const matchedClaims=(notice.claims_of_olmika||[]).map(matchReceived)
  const payload={disposition:'offset_notice',...notice,claims_of_olmika:matchedClaims,liabilities_of_olmika:matchedReceived}
  const matchedCount=matchedReceived.filter((item:any)=>item.matches.length===1).length
  const matchedClaimCount=matchedClaims.filter((item:any)=>item.matches.length===1).length
  const warning=`Zápočet dočten: ${notice.summary} Přesně spárováno ${matchedCount} z ${matchedReceived.length} závazků a ${matchedClaimCount} z ${matchedClaims.length} protidokladů. Před změnou úhrad je nutné potvrdit shodu obou stran zápočtu.`
  const updated=await admin.from('finance_document_intake_queue').update({
    document_kind:'offset_notice',status:'needs_review',extraction_confidence:notice.confidence,
    extracted_payload:payload,warnings:[warning,...(notice.warnings||[])],processed_at:new Date().toISOString(),error_message:null
  }).eq('id',queue.id)
  if(updated.error)throw updated.error
  return {state:'offset_review',document_kind:'offset_notice',matched_received:matchedCount,total_received:matchedReceived.length,matched_claims:matchedClaimCount,total_claims:matchedClaims.length,offset_notice:payload}
}

async function classifyDocumentKind(file:Blob,queue:any) {
  const deterministic=deterministicDocumentKind(queue)
  if(deterministic)return {document_kind:deterministic,reason:'Jednoznačný typ podle názvu, formátu nebo předmětu.',confidence:100,usage:{}}
  const bytes=new Uint8Array(await file.arrayBuffer()),mime=queue.mime_type||file.type||'application/octet-stream'
  const prompt='Rozliš dokument. invoice = přijatá faktura/dobropis/zálohová faktura. payment_instruction = skutečný podklad k úhradě mezd, odvodů, sociálního či zdravotního pojištění, daně nebo DPH, který obsahuje příjemce a platební údaje. bank_statement = bankovní výpis z běžného účtu se zůstatky a jednotlivými příchozími a odchozími pohyby. supporting_attachment = výplatní pásky, mzdové listy a jiné přílohy, které pouze vysvětlují částky, ale samy nejsou příkazem k úhradě. card_settlement = denní výpis karetních transakcí/zúčtování poskytovatele jako Global Payments se souhrnem bruto, provizí a netto. non_financial = cenová nabídka, kalkulace, rozpočet nebo pouhá nabídka bez daňového dokladu. unknown = ostatní. Bankovní výpis z účtu nikdy nezaměň za card_settlement. Výplatní pásku nikdy neoznač jako payment_instruction, ani když obsahuje doplatek na účet. Cenovou nabídku nikdy neoznač jako invoice, ani když obsahuje dodavatele, položky, DPH a konečnou cenu. Nic neúčtuj ani nevytvářej platbu.'
  const result=await openAiStructured(inputContent(bytes,mime,queue.file_name,prompt),documentKindSchema,'olvend_document_kind','Jsi bezpečný třídič českých finančních dokumentů. Rozlišuj fakturu od pouhého podkladu k úhradě.')
  return {...result.value,usage:result.usage,providerRequestId:result.providerRequestId,attempts:result.attempts}
}

async function ignoreNonFinancialDocument(queue:any,classified:any) {
  const reason=classified.reason || 'Dokument není faktura ani jiný samostatný finanční doklad.'
  const warning=`Dokument nebyl zařazen jako přijatá faktura: ${reason}`
  const updated=await admin.from('finance_document_intake_queue').update({
    document_kind:'non_financial',status:'ignored',invoice_id:null,
    extraction_confidence:classified.confidence,warnings:[warning],
    processed_at:new Date().toISOString(),error_message:null,
    extracted_payload:{disposition:'automatic_ignore',classification_reason:reason}
  }).eq('id',queue.id)
  if(updated.error)throw updated.error
  return {state:'ignored',document_kind:'non_financial',reason}
}

async function ignoreSupportingAttachment(queue:any,classified:any) {
  const reason=classified.reason || 'Dokument je podpůrná příloha a není samostatným pokynem k úhradě.'
  const warning=`Dokument byl ponechán jako podpůrná příloha bez vytvoření závazku: ${reason}`
  const updated=await admin.from('finance_document_intake_queue').update({
    document_kind:'supporting_attachment',status:'ignored',invoice_id:null,payment_instruction_id:null,
    extraction_confidence:classified.confidence,warnings:[warning],
    processed_at:new Date().toISOString(),error_message:null,
    extracted_payload:{disposition:'supporting_attachment',classification_reason:reason}
  }).eq('id',queue.id)
  if(updated.error)throw updated.error
  return {state:'ignored',document_kind:'supporting_attachment',reason}
}

async function resolveUnknownDocument(queue:any,classified:any) {
  const invoiceResult=await admin.from('finance_received_invoices').select('id,document_number').not('document_number','is',null).order('id',{ascending:false}).limit(1500)
  if(invoiceResult.error)throw invoiceResult.error
  const disposition=unknownDocumentDisposition({
    reason:classified.reason,confidence:classified.confidence,file_name:queue.file_name,subject:queue.subject
  },invoiceResult.data || [])
  const warning=`Dokument nebyl zařazen jako samostatný finanční doklad: ${classified.reason}`
  if(disposition.kind==='supporting_attachment'){
    const attachment=await admin.from('finance_invoice_attachments').upsert({
      invoice_id:disposition.invoice_id,kind:'supporting',storage_bucket:'finance-private',storage_path:queue.storage_path,
      file_name:queue.file_name,mime_type:queue.mime_type,size_bytes:queue.size_bytes || 0,sha256:queue.sha256,immutable:true
    },{onConflict:'invoice_id,sha256'})
    if(attachment.error)throw attachment.error
    const updated=await admin.from('finance_document_intake_queue').update({
      document_kind:'supporting_attachment',status:'invoice_created',invoice_id:disposition.invoice_id,
      extraction_confidence:classified.confidence,warnings:[warning],processed_at:new Date().toISOString(),error_message:null,
      extracted_payload:{disposition:'attached_to_invoice',related_document_number:disposition.document_number,classification_reason:classified.reason}
    }).eq('id',queue.id)
    if(updated.error)throw updated.error
    const event=await admin.from('finance_invoice_events').insert({invoice_id:disposition.invoice_id,event_type:'intake_attachment_assigned',
      note:'Doplňující příloha byla automaticky přiřazena k existující faktuře.',metadata:{queue_id:queue.id,file_name:queue.file_name,match_method:'document_number'}})
    if(event.error)throw event.error
    return {state:'invoice_created',document_kind:'supporting_attachment',invoice_id:disposition.invoice_id,reason:classified.reason}
  }
  if(disposition.kind==='non_financial'){
    const updated=await admin.from('finance_document_intake_queue').update({
      document_kind:'non_financial',status:'ignored',extraction_confidence:classified.confidence,warnings:[warning],
      processed_at:new Date().toISOString(),error_message:null,
      extracted_payload:{disposition:'automatic_ignore',classification_reason:classified.reason}
    }).eq('id',queue.id)
    if(updated.error)throw updated.error
    return {state:'ignored',document_kind:'non_financial',reason:classified.reason}
  }
  const updated=await admin.from('finance_document_intake_queue').update({document_kind:'unknown',status:'needs_review',extraction_confidence:classified.confidence,
    warnings:[warning],processed_at:new Date().toISOString()}).eq('id',queue.id)
  if(updated.error)throw updated.error
  return {state:'needs_review',document_kind:'unknown',reason:classified.reason}
}

async function extractPaymentInstruction(file:Blob,queue:any) {
  const bytes=new Uint8Array(await file.arrayBuffer()),mime=queue.mime_type||file.type||'application/octet-stream'
  const prompt=`Vytěž podklad účetní k úhradě pro OLMIKA/OLVEND. Každý příjemce musí být samostatná položka. Rozliš čisté mzdy, sociální, zdravotní, daň ze mzdy, DPH, daň z příjmu a ostatní. Částky, účty, symboly a splatnosti opisuj doslova. Pokud dokument říká TEST, historické, již uhrazeno, nehradit nebo nezadávat znovu, nastav is_historical=true. Chybějící údaje nech null a uveď varování. Kontext e-mailu: ${JSON.stringify({sender:queue.sender_address,subject:queue.subject,received_at:queue.message_received_at})}`
  const result=await openAiStructured(inputContent(bytes,mime,queue.file_name,prompt),paymentInstructionSchema,'olvend_payment_instruction','Jsi přesný pracovník závazků. Nevytváříš účetní MD/D ani bankovní platbu. Všechna confidence jsou procenta 0 až 100.')
  return {...result,instruction:normalizeInstruction(result.value,queue)}
}

async function extractCardSettlement(file:Blob,queue:any){
  const bytes=new Uint8Array(await file.arrayBuffer()),mime=queue.mime_type||file.type||'application/pdf'
  const prompt='Vytěž pouze souhrn denního karetního zúčtování a tabulku Souhrn za platební terminály. Nevypisuj stovky jednotlivých transakcí. period_from/period_to a transaction_from/transaction_to určete podle skutečně nejstaršího a nejnovějšího času v Podrobném přehledu transakcí, nikoli podle formálního sledovaného období v hlavičce. Čas vrať jako ISO 8601 s českým časovým posunem, například 2026-11-28T22:48:00+01:00. fee_amount vrať jako kladnou absolutní částku, přestože je v PDF provize záporně. chargeback_amount vrať jako kladnou srážku. Ověř rovnici gross_amount - fee_amount + dcc_income - chargeback_amount = net_amount. payout_reference je pořadové číslo výpisu. Tento dokument není faktura a tržby se nesmí podruhé zapisovat.'
  const result=await openAiStructured(inputContent(bytes,mime,queue.file_name,prompt),cardSettlementSchema,'olvend_card_settlement','Jsi přesný pracovník párování karetních zúčtování. Částky opisuj ze souhrnu a nic si nevymýšlej.')
  const value=result.value
  value.fee_amount=Math.abs(Number(value.fee_amount||0));value.chargeback_amount=Math.abs(Number(value.chargeback_amount||0));value.gross_amount=Number(value.gross_amount||0);value.net_amount=Number(value.net_amount||0);value.dcc_income=Number(value.dcc_income||0)
  value.terminals=(Array.isArray(value.terminals)?value.terminals:[]).map((item:any)=>({...item,fee_amount:Math.abs(Number(item.fee_amount||0))}))
  return {...result,settlement:value}
}

async function extractPdfBankStatement(file:Blob,queue:any){
  const bytes=new Uint8Array(await file.arrayBuffer()),mime=queue.mime_type||file.type||'application/pdf'
  const prompt='Vytěž bankovní výpis z běžného účtu. Vrať KAŽDÝ jednotlivý pohyb přesně jednou a ve stejném pořadí jako v PDF. Debetní/odchozí pohyb musí mít zápornou částku, kreditní/příchozí pohyb kladnou. Zůstatky nejsou transakce. booked_on je datum zaúčtování, value_on datum valuty. Číslo účtu, protistranu, kód banky, variabilní symbol, zprávu a kód operace opisuj doslova; chybějící údaje nech null. opening_balance a closing_balance opiš z rekapitulace a ověř, že opening_balance + součet všech podepsaných částek = closing_balance. transaction_count musí být počet vrácených pohybů. Pokud si nejsi jistý jediným řádkem nebo kontrola zůstatku nesouhlasí, přidej konkrétní warnings a sniž confidence. Nejde o karetní zúčtování Global Payments.'
  const result=await openAiStructured(inputContent(bytes,mime,queue.file_name,prompt),bankStatementSchema,'olvend_bank_statement','Jsi přesný pracovník importu bankovních výpisů. Nesmíš vynechat, sloučit ani domyslet jediný pohyb.')
  return {...result,statement:await normalizePdfBankStatement(result.value,queue,bytes)}
}

async function storeCardSettlement(queue:any,extracted:any){
  const imported=await admin.rpc('finance_import_card_settlement_v1',{p_queue_id:queue.id,p_payload:extracted.settlement})
  if(imported.error)throw imported.error
  const refreshed=await admin.rpc('finance_refresh_card_control_v2',{p_settlement_id:imported.data?.settlement_id})
  if(refreshed.error)throw refreshed.error
  await admin.from('finance_document_intake_queue').update({document_kind:'card_settlement',status:'card_settlement_imported',
    extraction_confidence:extracted.settlement.confidence,extracted_payload:extracted.settlement,warnings:extracted.settlement.warnings,
    processed_at:new Date().toISOString(),error_message:null}).eq('id',queue.id)
  return {document_kind:'card_settlement',card_settlement_id:imported.data?.settlement_id,state:'card_settlement_imported',...imported.data}
}

async function storePaymentInstruction(queue:any,extracted:any) {
  const instruction=extracted.instruction,number=`ZU-${String(queue.message_received_at||queue.discovered_at||new Date().toISOString()).slice(0,4)}-${String(queue.id).padStart(7,'0')}`
  const upserted=await admin.from('finance_payment_instructions_v3').upsert({
    queue_id:queue.id,instruction_number:number,instruction_type:instruction.instruction_type,title:instruction.title,
    sender_address:queue.sender_address||null,subject:queue.subject||null,message_received_at:queue.message_received_at||queue.discovered_at,
    period_from:instruction.period_from,period_to:instruction.period_to,currency:instruction.currency,total_amount:instruction.total_amount,
    status:instruction.status,is_historical:instruction.is_historical,confidence:instruction.confidence,warnings:instruction.warnings,
    source_payload:extracted.value,updated_at:new Date().toISOString()
  },{onConflict:'queue_id'}).select('id,status').single()
  if(upserted.error)throw upserted.error
  const instructionId=upserted.data.id
  const existing=await admin.from('finance_payment_instruction_items_v3').select('id,liability_id').eq('instruction_id',instructionId)
  if(existing.error)throw existing.error
  if(!(existing.data||[]).some((item:any)=>item.liability_id)){
    await admin.from('finance_payment_instruction_items_v3').delete().eq('instruction_id',instructionId)
    if(instruction.items.length){
      const inserted=await admin.from('finance_payment_instruction_items_v3').insert(instruction.items.map((item:any)=>({...item,instruction_id:instructionId})))
      if(inserted.error)throw inserted.error
    }
  }
  let materialized:any=null
  if(instruction.status==='ready'){
    const rpc=await admin.rpc('finance_materialize_payment_instruction_v1',{p_instruction_id:instructionId,p_historical:false,p_note:'Automaticky převzato z podkladu s jistotou 99 % nebo vyšší. Platební příkaz nebyl vytvořen.'})
    if(rpc.error)throw rpc.error;materialized=rpc.data
    const retried=await admin.rpc('finance_retry_unmatched_bank_v2')
    if(retried.error)throw retried.error
    materialized={...materialized,bank_reconciliation:retried.data}
  }
  await admin.from('finance_document_intake_queue').update({document_kind:'payment_instruction',payment_instruction_id:instructionId,
    historical_mode:instruction.is_historical,status:'instruction_created',extraction_confidence:instruction.confidence,
    extracted_payload:extracted.value,warnings:instruction.warnings,processed_at:new Date().toISOString(),error_message:null}).eq('id',queue.id)
  return {document_kind:'payment_instruction',payment_instruction_id:instructionId,state:instruction.status,items:instruction.items.length,total_amount:instruction.total_amount,materialized}
}

async function importBankStatement(file:Blob,queue:any) {
  let parsed:any,extracted:any=null
  if(/\.gpc$/i.test(String(queue.file_name||'')) || /gpc/i.test(String(queue.mime_type||''))){
    parsed=await parseGpc(new Uint8Array(await file.arrayBuffer()),queue.file_name)
  }else{
    extracted=await extractPdfBankStatement(file,queue)
    parsed=extracted.statement
  }
  for(let offset=0;offset<parsed.rows.length;offset+=125){
    const rpc=await admin.rpc('finance_import_gpc_transactions_v1',{p_rows:parsed.rows.slice(offset,offset+125),p_import_sha256:parsed.import_sha256,
      p_source_name:parsed.source_name,p_statement_count:parsed.statement_count,p_total_rows:parsed.rows.length,p_is_final:offset+125>=parsed.rows.length})
    if(rpc.error)throw rpc.error
  }
  const reconciled=await admin.rpc('finance_reconcile_bank_import_v2',{p_import_sha256:parsed.import_sha256})
  if(reconciled.error)throw reconciled.error
  const incomingReconciled=await admin.rpc('finance_reconcile_incoming_sales_v1',{p_import_sha256:parsed.import_sha256})
  if(incomingReconciled.error)throw incomingReconciled.error
  const cardMatched=await admin.rpc('finance_match_card_settlements_v1')
  if(cardMatched.error)throw cardMatched.error
  await admin.from('finance_document_intake_queue').update({document_kind:'bank_statement',bank_import_sha256:parsed.import_sha256,
    status:'bank_imported',extraction_confidence:Number(parsed.confidence||100),extracted_payload:{transaction_count:parsed.rows.length,statement_count:parsed.statement_count,
      statement_number:parsed.statement_number||null,account_id:parsed.account_id||null,currency:parsed.currency||null,opening_balance:parsed.opening_balance??null,
      closing_balance:parsed.closing_balance??null,balance_difference:parsed.balance_difference??null,reconciliation:reconciled.data,
      incoming_sales_reconciliation:incomingReconciled.data,card_settlements:cardMatched.data},
    warnings:parsed.warnings||[],processed_at:new Date().toISOString(),error_message:null}).eq('id',queue.id)
  return {result:{document_kind:'bank_statement',bank_import_sha256:parsed.import_sha256,state:'bank_imported',transactions:parsed.rows.length,
    reconciliation:reconciled.data,incoming_sales_reconciliation:incomingReconciled.data},usage:extracted?.usage||{},providerRequestId:extracted?.providerRequestId||null,attempts:extracted?.attempts||0}
}

async function directoryContext() {
  const [categories, rules, suppliers, mappings, products, locations, vehicles, machines, technicalJobs, warehouses, stockLocations, commitments, settings] = await Promise.all([
    admin.from('finance_categories_v2').select('category_key,label,description,default_action_type,requires_operational_target,requires_physical_receipt').eq('active', true).order('sort_order'),
    admin.from('finance_ai_rules_v2').select('id,name,scope,priority,matcher,outcome,auto_execute,active,verified_at').eq('active', true).order('priority').limit(500),
    admin.from('purchase_suppliers').select('id,name,company_id,tax_id,default_due_days,active').eq('active', true).limit(1000),
    admin.from('supplier_product_mappings').select('id,supplier_id,product_id,supplier_item_code,ean,supplier_item_name,invoice_unit_code,base_units_per_invoice_unit,last_unit_price,active').eq('active', true).limit(5000),
    admin.from('products').select('id,name,sku,ean,base_unit,product_category,usage_type,purchase_price,expiry_tracking_mode,requires_batch_tracking,active').eq('active', true).limit(5000),
    admin.from('locations').select('id,name,city,address,active').eq('active', true).limit(1000),
    admin.from('vehicles').select('id,name,plate,brand,model,active').eq('active', true).limit(250),
    admin.from('machines').select('id,evidence_number,name,location_id,active,status').eq('active', true).neq('status','removed').limit(1500),
    admin.from('technical_jobs').select('id,title,machine_id,location_id,status,planned_date,active').eq('active',true).not('status','in','(closed,cancelled)').limit(500),
    admin.from('warehouses').select('id,name,code,city,active').eq('active', true).limit(100),
    admin.from('stock_locations').select('id,name,warehouse_id,location_type,active').eq('active', true).eq('location_type', 'warehouse').limit(250),
    admin.from('finance_recurring_commitments_v2').select('id,name,commitment_type,supplier_name,supplier_company_id,contract_reference,category_key,amount,currency,next_due_on,active,auto_match_document').eq('active', true).limit(500),
    admin.from('finance_ai_settings_v2').select('*').eq('id',true).maybeSingle()
  ])
  for (const result of [categories,rules,suppliers,mappings,products,locations,vehicles,machines,technicalJobs,warehouses,stockLocations,commitments,settings]) if (result.error) throw result.error
  return {
    categories: categories.data || [], rules: rules.data || [], suppliers: suppliers.data || [], mappings: mappings.data || [],
    products: products.data || [], locations: locations.data || [], vehicles: vehicles.data || [], machines:machines.data || [], technicalJobs:technicalJobs.data || [], warehouses: warehouses.data || [],
    stockLocations: stockLocations.data || [], commitments: commitments.data || [], settings:settings.data || {maximum_attempts:3}
  }
}

async function extractDocument(file: Blob, queue: any, context: any) {
  if (!OPENAI_API_KEY) throw new Error('Na serveru chybí OPENAI_API_KEY.')
  if (file.size > 25 * 1024 * 1024) throw new Error('Doklad je větší než bezpečný limit 25 MB.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const mime = queue.mime_type || file.type || 'application/octet-stream'
  const compactContext = {
    categories: context.categories,
    verified_rules: context.rules.filter((rule: any) => rule.verified_at || rule.auto_execute).slice(0, 150),
    vehicles: context.vehicles.map((row: any) => ({ id:row.id,name:row.name,plate:row.plate })),
    machines: context.machines.slice(0,500).map((row:any)=>({id:row.id,evidence_number:row.evidence_number,name:row.name,location_id:row.location_id})),
    warehouses: context.warehouses.map((row: any) => ({ id:row.id,name:row.name,code:row.code })),
    locations: context.locations.slice(0, 300).map((row: any) => ({ id:row.id,name:row.name,city:row.city }))
  }
  let exactDocument:any=null
  const content: any[] = [{
    type:'input_text',
    text:`Zpracuj přijatý provozní doklad firmy OLMIKA/OLVEND. Neprováděj účetní MD/D ani předkontace. Vrať pouze fakta z dokladu, provozní kategorii a návrh cíle. Nic si nevymýšlej; nečitelné nebo chybějící hodnoty nech null/prázdné a přidej varování. Rozliš zálohovou fakturu (advance_invoice) od konečného vyúčtování. total_amount je účetní celková částka dokladu před odečtením uhrazených záloh; amount_due je skutečná částka zbývající k úhradě po zálohách. U dokladu „JIŽ UHRAZENO / NEPLAŤTE“ vrať amount_due 0 a odečet zálohy zachovej jako zápornou položku. Kategorie a známý kontext: ${JSON.stringify(compactContext)}`
  }]
  if (/^image\//i.test(mime)) content.push({ type:'input_image', image_url:dataUrl(mime,bytes), detail:'high' })
  else if (/xml|isdoc|text/i.test(mime) || /\.(xml|isdoc)$/i.test(queue.file_name || '')) {
    const xml=decodeXmlText(bytes)
    try {
      exactDocument=parseIsdoc(xml)
      content.push({type:'input_text',text:`Toto je přesně parsovaný ISDOC. Neměň fakta ani částky; pouze doplň provozní kategorii, cíl a shrnutí: ${JSON.stringify(exactDocument)}`})
    } catch (error) {
      if (/\.isdoc$/i.test(queue.file_name || '')) throw error
      content.push({ type:'input_text', text:xml })
    }
  } else content.push({ type:'input_file', filename:queue.file_name || 'doklad.pdf', file_data:dataUrl(mime,bytes), detail:'high' })

  const requestBody={model:MODEL,store:false,instructions:'Jsi přesný dokumentový pracovník české firmy. Extrahuj doklad a navrhni pouze provozní zařazení. Účetnictví řeší samostatně účetní. Částky a identifikátory opisuj doslova a nejistotu přiznej. Všechna pole confidence vrať jako procento v rozsahu 0 až 100, například 99 znamená 99 %; nikdy nepoužívej desetinnou pravděpodobnost 0 až 1.',input:[{role:'user',content}],text:{format:{type:'json_schema',name:'olvend_finance_document',strict:true,schema:extractionSchema}}}
  let response:Response|null=null,payload:any=null,attempts=0
  const maximumAttempts=Number(context.settings?.maximum_attempts||3)
  while(attempts<maximumAttempts){
    attempts+=1
    response=await fetch('https://api.openai.com/v1/responses',{method:'POST',headers:{Authorization:`Bearer ${OPENAI_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify(requestBody)})
    payload=await response.json().catch(()=>({}))
    if(response.ok)break
    if(![408,409,429,500,502,503,504].includes(response.status)||attempts>=maximumAttempts)throw Object.assign(new Error(payload?.error?.message||`AI služba vrátila chybu ${response.status}.`),{attempts})
    await new Promise(resolve=>setTimeout(resolve,Math.min(3000,500*attempts*attempts)))
  }
  const text = outputText(payload)
  if (!text) throw new Error('AI nevrátila vytěžený doklad.')
  const aiDocument=normalizeExtraction(JSON.parse(text))
  return {document:exactDocument?mergeExactDocument(aiDocument,exactDocument):aiDocument,providerRequestId:payload.id||null,usage:payload.usage||{},attempts}
}

async function classifyBankTransactions(input: any) {
  if (!OPENAI_API_KEY) throw new Error('Na serveru chybí OPENAI_API_KEY.')
  const context=await directoryContext()
  if (context.settings?.bank_ai_enabled===false) throw Object.assign(new Error('AI třídění banky je vypnuté.'),{status:409})
  const cutover=String(context.settings?.bank_ai_cutover_at || '')
  if (!cutover) throw Object.assign(new Error('Chybí bezpečná hranice bankovní historie.'),{status:409})
  const requestedIds=Array.isArray(input.transaction_ids) ? input.transaction_ids.map(Number).filter((id:number)=>Number.isInteger(id)&&id>0).slice(0,25) : []
  const batchSize=Math.min(25,Math.max(1,Number(context.settings?.bank_ai_batch_size||20)))
  let query=admin.from('finance_bank_transactions')
    .select('id,booked_on,amount,currency,counterparty_name,counterparty_account,counterparty_bank_code,variable_symbol,message,imported_at,ai_review_state')
    .lt('amount',0).gte('imported_at',cutover)
    .in('ai_review_state',['pending_ai','needs_review','failed'])
    .order('imported_at',{ascending:true}).limit(batchSize)
  if (requestedIds.length) query=query.in('id',requestedIds)
  const found=await query
  if (found.error) throw found.error
  const transactions=found.data || []
  if (!transactions.length) return {ok:true,processed:0,needs_review:0,classified:0,usage:{},providerRequestId:null,attempts:0,first_transaction_id:null}

  const ids=transactions.map((row:any)=>row.id)
  const marked=await admin.from('finance_bank_transactions').update({ai_review_state:'classifying',last_ai_error:null,ai_last_run_at:new Date().toISOString()}).in('id',ids).neq('ai_review_state','historical')
  if (marked.error) throw marked.error
  await admin.from('finance_bank_ai_events_v3').insert(transactions.map((row:any)=>({bank_transaction_id:row.id,event_type:'ai_started',from_state:row.ai_review_state,to_state:'classifying',metadata:{model:MODEL}})))

  const compactCategories=context.categories.map((row:any)=>({key:row.category_key,label:row.label,description:row.description}))
  const learnedBankRules=context.rules.filter((row:any)=>row.verified_at && (row.matcher?.bank_counterparty_account || row.matcher?.bank_counterparty_name)).map((row:any)=>({matcher:row.matcher,outcome:row.outcome}))
  const compactTransactions=transactions.map((row:any)=>({
    id:row.id,booked_on:row.booked_on,amount:Math.abs(Number(row.amount)),currency:row.currency,
    counterparty_name:row.counterparty_name,counterparty_account:row.counterparty_account,
    counterparty_bank_code:row.counterparty_bank_code,variable_symbol:row.variable_symbol,message:row.message
  }))
  const body={
    model:MODEL,store:false,
    instructions:'Jsi provozní finanční asistent české firmy OLVEND. Neúčtuješ a nepoužíváš MD/D. Třídíš pouze provozní účel odchozí bankovní platby. Nic si nevymýšlej; při nejistotě sniž confidence. Kategorie other je správná, pokud z údajů nelze bezpečně určit účel. Confidence vrať jako procento 0 až 100, nikdy jako desetinnou pravděpodobnost 0 až 1.',
    input:[{role:'user',content:[{type:'input_text',text:`Zařaď každou novou odchozí bankovní transakci. Vrať přesně jeden výsledek pro každé ID. Ověřená pravidla z dřívějších odpovědí mají přednost. Kategorie: ${JSON.stringify(compactCategories)}. Ověřená pravidla: ${JSON.stringify(learnedBankRules)}. Transakce: ${JSON.stringify(compactTransactions)}`}]}],
    text:{format:{type:'json_schema',name:'olvend_bank_classification',strict:true,schema:bankClassificationSchema}}
  }
  let response:Response|null=null,payload:any=null,attempts=0
  const maximumAttempts=Number(context.settings?.maximum_attempts||3)
  try {
    while(attempts<maximumAttempts){
      attempts+=1
      response=await fetch('https://api.openai.com/v1/responses',{method:'POST',headers:{Authorization:`Bearer ${OPENAI_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify(body)})
      payload=await response.json().catch(()=>({}))
      if(response.ok)break
      if(![408,409,429,500,502,503,504].includes(response.status)||attempts>=maximumAttempts)throw Object.assign(new Error(payload?.error?.message||`AI služba vrátila chybu ${response.status}.`),{attempts})
      await new Promise(resolve=>setTimeout(resolve,Math.min(3000,500*attempts*attempts)))
    }
    const text=outputText(payload)
    if(!text)throw new Error('AI nevrátila zařazení bankovních pohybů.')
    const parsed=JSON.parse(text)
    const byId=new Map((Array.isArray(parsed.items)?parsed.items:[]).map((item:any)=>[Number(item.transaction_id),item]))
    const allowed=new Set(ids)
    if(byId.size!==ids.length || [...byId.keys()].some(id=>!allowed.has(id)))throw new Error('AI nevrátila úplné zařazení bankovní dávky.')
    let classified=0,needsReview=0
    for(const transaction of transactions){
      const item:any=byId.get(Number(transaction.id))
      const confidence=Math.max(0,Math.min(100,Number(item.confidence||0)))
      const state=confidence>=85 && item.category_key!=='other' ? 'classified' : 'needs_review'
      if(state==='classified')classified+=1;else needsReview+=1
      const classification={...item,model:MODEL,classified_at:new Date().toISOString()}
      const updated=await admin.from('finance_bank_transactions').update({
        category_key:item.category_key,category_confidence:confidence,category_source:'ai',ai_summary:item.summary,
        target_kind:item.target_kind,target_hint:item.target_hint,requires_document:Boolean(item.requires_document),
        classification_payload:classification,ai_review_state:state,last_ai_error:null,ai_last_run_at:new Date().toISOString()
      }).eq('id',transaction.id).neq('ai_review_state','historical')
      if(updated.error)throw updated.error
      await admin.from('finance_bank_ai_events_v3').insert({bank_transaction_id:transaction.id,event_type:'ai_classified',from_state:'classifying',to_state:state,category_key:item.category_key,confidence,note:item.summary,metadata:{model:MODEL,target_kind:item.target_kind,target_hint:item.target_hint,requires_document:Boolean(item.requires_document)}})
    }
    return {ok:true,processed:transactions.length,classified,needs_review:needsReview,usage:payload.usage||{},providerRequestId:payload.id||null,attempts,first_transaction_id:ids[0]}
  } catch(error) {
    const message=error instanceof Error?error.message:'Neznámá chyba AI.'
    await admin.from('finance_bank_transactions').update({ai_review_state:'failed',last_ai_error:message,ai_last_run_at:new Date().toISOString()}).in('id',ids).eq('ai_review_state','classifying')
    await admin.from('finance_bank_ai_events_v3').insert(transactions.map((row:any)=>({bank_transaction_id:row.id,event_type:'ai_failed',from_state:'classifying',to_state:'failed',note:message,metadata:{model:MODEL}})))
    throw error
  }
}

function bestTarget(hint: string | null, rows: any[], fields: string[]) {
  const wanted = normalizeText(hint)
  if (!wanted) return null
  const matches = rows.filter(row => fields.some(field => {
    const candidate = normalizeText(row[field])
    if (/^\d+$/.test(candidate)) {
      return new RegExp(`(?:^|\\s)ev${candidate}(?:\\s|$)`).test(wanted)
    }
    return candidate.length > 0 && (candidate.includes(wanted) || wanted.includes(candidate))
  }))
  return matches.length === 1 ? matches[0] : null
}

function purchaseOrderDocumentCandidates(documentNumber: unknown, variableSymbol: unknown) {
  const values=new Set<string>()
  for (const source of [documentNumber,variableSymbol]) {
    const value=String(source || '').trim()
    if (!value) continue
    values.add(value)
    const withoutYear=value.replace(/[\s\/-]+\d{2,4}$/,'').trim()
    if (withoutYear && withoutYear!==value) values.add(withoutYear)
  }
  return [...values]
}

async function fillKnownSupplierDueDate(document:any,supplier:any){
  if(safeDate(document.due_date)||!safeDate(document.issue_date))return document
  let history:any[]=[]
  if(document.supplier_company_id){
    const result=await admin.from('finance_received_invoices').select('issue_date,due_date')
      .eq('supplier_company_id',document.supplier_company_id).not('due_date','is',null)
      .order('issue_date',{ascending:false}).limit(12)
    if(result.error)throw result.error
    history=result.data||[]
  }
  const inferred=inferDueDate(document.issue_date,supplier?.default_due_days,history)
  if(!inferred)return document
  document.due_date=inferred.date
  document.warnings=[...(document.warnings||[]),`Datum splatnosti ${inferred.date} bylo dopočteno z obvyklé ${inferred.days}denní lhůty dodavatele.`]
  return document
}

async function findExistingPurchaseOrder(extraction: any, supplierId: number | null) {
  const candidates=purchaseOrderDocumentCandidates(extraction.document_number,extraction.variable_symbol)
  if (!candidates.length) return null
  let query=admin.from('purchase_orders')
    .select('id,status,invoice_number,supplier_id,received_at,received_stock_location_id')
    .in('invoice_number',candidates).neq('status','cancelled').order('id',{ascending:false}).limit(10)
  if (supplierId) query=query.eq('supplier_id',supplierId)
  const result=await query
  if (result.error) throw result.error
  return result.data?.length===1 ? result.data[0] : null
}

async function saveInvoiceOriginal(queue: any, invoiceId: number) {
  if (!queue.storage_path) return
  const saved=await admin.from('finance_invoice_attachments').upsert({
    invoice_id:invoiceId,kind:'original',storage_bucket:'finance-private',storage_path:queue.storage_path,
    file_name:queue.file_name,mime_type:queue.mime_type,size_bytes:queue.size_bytes || 0,sha256:queue.sha256,immutable:true
  },{onConflict:'invoice_id,sha256'})
  if (saved.error) throw saved.error
}

async function upsertInvoice(queue: any, extraction: any, context: any) {
  const sourceProvider = queue.source_kind === 'email' ? 'email' : queue.source_kind === 'api' ? 'api' : 'manual'
  const supplier = matchSupplier(extraction, context.suppliers)
  const applied = applyRules(extraction, context.rules)
  await fillKnownSupplierDueDate(applied,supplier)
  if (applied.currency!=='CZK' && Number(applied.exchange_rate || 0)<=1) {
    try {
      applied.exchange_rate=await cnbExchangeRate(applied.currency,applied.taxable_date || applied.issue_date)
      applied.warnings=[...(applied.warnings || []),`Kurz ${applied.currency} ${applied.exchange_rate} CZK byl doplněn z kurzovního lístku ČNB.`]
    } catch (error) {
      applied.warnings=[...(applied.warnings || []),`Kurz ${applied.currency} se nepodařilo načíst z ČNB: ${error instanceof Error ? error.message : String(error)}`]
    }
  }
  const categoryDefinition=context.categories.find((row:any)=>row.category_key===applied.category_key)
  const documentType=applied.document_type || 'invoice'
  const settlement=settlementPaymentState(applied)
  const isOrdinaryInvoice=documentType==='invoice'
  const requiresPhysicalReceipt=isOrdinaryInvoice && Boolean(applied.requires_physical_receipt || categoryDefinition?.requires_physical_receipt)
  const checks = validateExtraction(applied)
  if(settlement.fully_settled)checks.warnings.push(settlement.settled_by_advance
    ? 'Doklad je plně uhrazen použitou zálohou; do plateb se nezařadí.'
    : 'Doklad uvádí nulovou částku k úhradě; do plateb se nezařadí.')
  if (checks.errors.some((message: string) => /nenulová částka/.test(message))) {
    throw new Error(checks.errors.join(' '))
  }
  const duplicateQuery = admin.from('finance_received_invoices')
    .select('id,internal_number,document_number,document_type,issue_date,bank_account,bank_code,iban,processing_state,status,payment_status,source_queue_id')
    .eq('total_amount', applied.total_amount)
    .eq('currency', applied.currency)
    .neq('payment_status','cancelled')
    .or(`source_queue_id.is.null,source_queue_id.neq.${queue.id}`)
    .order('id',{ascending:false})
    .limit(25)
  if (applied.supplier_company_id) duplicateQuery.eq('supplier_company_id', applied.supplier_company_id)
  else duplicateQuery.ilike('supplier_name', applied.supplier_name)
  const duplicateResult = await duplicateQuery
  if (duplicateResult.error) throw duplicateResult.error
  const comparable = (first: any, second: any) =>
    !first || !second || normalizeText(first).replaceAll(' ','')===normalizeText(second).replaceAll(' ','')
  const duplicates = (duplicateResult.data || []).filter((row:any)=>
    sameDocumentNumber(applied.document_number,row.document_number) && row.document_type===documentType
    && (!row.issue_date || !applied.issue_date || row.issue_date.slice(0,4)===String(applied.issue_date).slice(0,4))
    && comparable(row.bank_account,applied.bank_account) && comparable(row.bank_code,applied.bank_code)
    && comparable(row.iban,applied.iban))

  if (duplicates.length===1) {
    const existing=duplicates[0]
    const duplicateWarning=`Doklad je kopií již evidované faktury ${existing.internal_number}; nové evidenční číslo nebylo vytvořeno.`
    await saveInvoiceOriginal(queue,existing.id)
    const queueUpdate=await admin.from('finance_document_intake_queue').update({
      status:'invoice_created',invoice_id:existing.id,extraction_confidence:applied.confidence,
      extracted_payload:applied,warnings:[...checks.errors,...checks.warnings,duplicateWarning],
      processed_at:new Date().toISOString(),error_message:null
    }).eq('id',queue.id)
    if (queueUpdate.error) throw queueUpdate.error
    const event=await admin.from('finance_invoice_events').insert({
      invoice_id:existing.id,event_type:'duplicate_attachment_linked',to_status:existing.processing_state,
      note:duplicateWarning,metadata:{queue_id:queue.id,source_document_number:applied.document_number,matched_document_number:existing.document_number,match_method:'normalized_supplier_document_number_amount_currency'}
    })
    if (event.error) throw event.error
    return {
      invoice_id:existing.id,internal_number:existing.internal_number,state:existing.processing_state,
      questions:0,actions:0,warnings:[...checks.errors,...checks.warnings,duplicateWarning],reused_existing:true
    }
  }

  const invoicePayload = {
    source_provider:sourceProvider, source_external_id:queue.sha256, source_event_id:queue.mail_message_id || null,
    source_received_at:queue.discovered_at || new Date().toISOString(), source_payload:{ queue_id:queue.id, subject:queue.subject, sender:queue.sender_address },
    supplier_name:applied.supplier_name || 'Neznámý dodavatel', supplier_company_id:applied.supplier_company_id, supplier_tax_id:applied.supplier_tax_id,
    document_number:applied.document_number || `NEURCENO-${queue.id}`, document_type:documentType, document_class:documentType,
    issue_date:safeDate(applied.issue_date), taxable_date:safeDate(applied.taxable_date), due_date:safeDate(applied.due_date),
    currency:applied.currency, exchange_rate:applied.exchange_rate, net_amount:applied.net_amount, vat_amount:applied.vat_amount, total_amount:applied.total_amount,
    bank_account:applied.bank_account, bank_code:applied.bank_code, iban:applied.iban, swift:applied.swift, variable_symbol:applied.variable_symbol,
    payment_message:applied.payment_message, category:context.categories.find((row:any)=>row.category_key===applied.category_key)?.label || applied.category_key,
    category_key:applied.category_key, subcategory_key:applied.subcategory_key, operational_summary:applied.operational_summary,
    document_period_from:safeDate(applied.period_from), document_period_to:safeDate(applied.period_to),
    extraction_confidence:applied.confidence, extraction_warnings:[...checks.errors,...checks.warnings],
    processing_state:'extracting', requires_physical_receipt:requiresPhysicalReceipt,
    ai_model:MODEL, ai_last_run_at:new Date().toISOString(), source_queue_id:queue.id,
    status:'new', updated_at:new Date().toISOString(),
    ...(!queue.invoice_id && isOrdinaryInvoice && Number(applied.amount_due)>0
      && Number(applied.amount_due)<=Number(applied.total_amount) ? {operational_remaining_amount:applied.amount_due} : {}),
    ...(settlement.fully_settled ? {payment_status:'paid',operational_remaining_amount:0,paid_at:safeDate(applied.issue_date),payment_evidence:settlement.settled_by_advance?'advance':'manual'} : {})
  }
  let { data: invoice, error } = await admin.from('finance_received_invoices').upsert(invoicePayload,{ onConflict:'source_provider,source_external_id' }).select('*').single()
  if (error) throw error

  await saveInvoiceOriginal(queue,invoice.id)
  if (invoice.version_conflicting_invoice_ids?.length) {
    const warning='Dodavatel už má doklad se stejným číslem. Porovnejte originály a potvrďte platnou verzi. Do té doby jsou verze blokované pro platby.'
    const warnings=[...checks.errors,...checks.warnings,warning]
    const marked=await admin.from('finance_received_invoices').update({
      processing_state:'needs_review',handoff_status:'not_ready',extraction_warnings:warnings
    }).eq('id',invoice.id)
    if (marked.error) throw marked.error
    const stored=await admin.from('finance_document_intake_queue').update({
      document_class:documentType,document_kind:'invoice',status:'needs_review',invoice_id:invoice.id,
      extraction_confidence:applied.confidence,extracted_payload:applied,warnings,processed_at:new Date().toISOString(),error_message:null
    }).eq('id',queue.id)
    if (stored.error) throw stored.error
    return {invoice_id:invoice.id,internal_number:invoice.internal_number,state:'needs_review',version_review_required:true,warnings}
  }

  await admin.from('finance_ai_questions_v2').update({ status:'superseded' }).eq('invoice_id',invoice.id).eq('status','open')
  const completed = await admin.from('finance_ai_actions_v2').select('id').eq('invoice_id',invoice.id).eq('status','completed').limit(1)
  if (completed.data?.length) throw new Error('Doklad s již provedenou provozní akcí nelze znovu vytěžit.')
  await admin.from('finance_ai_actions_v2').delete().eq('invoice_id',invoice.id).neq('status','completed')
  await admin.from('finance_invoice_lines_v2').delete().eq('invoice_id',invoice.id)

  if(settlement.settled_by_advance && settlement.advance_references.length){
    let advanceQuery=admin.from('finance_received_invoices')
      .select('id,internal_number,document_number,payment_status')
      .eq('document_type','advance_invoice').in('document_number',settlement.advance_references)
      .neq('payment_status','cancelled')
    if(applied.supplier_company_id)advanceQuery=advanceQuery.eq('supplier_company_id',applied.supplier_company_id)
    else advanceQuery=advanceQuery.ilike('supplier_name',applied.supplier_name)
    const advanceResult=await advanceQuery
    if(advanceResult.error)throw advanceResult.error
    for(const advance of advanceResult.data || []){
      const updatedAdvance=await admin.from('finance_received_invoices').update({
        payment_status:'paid',operational_remaining_amount:0,paid_at:safeDate(applied.issue_date),payment_evidence:'advance',updated_at:new Date().toISOString()
      }).eq('id',advance.id)
      if(updatedAdvance.error)throw updatedAdvance.error
      const linkId=`invoice:${advance.id}`
      const existingLink=await admin.from('finance_document_links_v2').select('id').eq('invoice_id',invoice.id).eq('link_type','other').eq('link_id',linkId).maybeSingle()
      if(existingLink.error)throw existingLink.error
      if(!existingLink.data){
        const insertedLink=await admin.from('finance_document_links_v2').insert({
          invoice_id:invoice.id,link_type:'other',link_id:linkId,label:`Vyúčtováno zálohou ${advance.document_number}`,
          source:'system',confidence:100,confirmed_at:new Date().toISOString(),
          metadata:{relationship:'advance_settlement',advance_invoice_id:advance.id,advance_internal_number:advance.internal_number,advance_document_number:advance.document_number,amount:settlement.amount_due}
        })
        if(insertedLink.error)throw insertedLink.error
        await admin.from('finance_invoice_events').insert({invoice_id:advance.id,event_type:'advance_settled_by_final_invoice',to_status:'paid',
          note:`Záloha byla použita ve vyúčtování ${invoice.internal_number}.`,metadata:{settlement_invoice_id:invoice.id,settlement_internal_number:invoice.internal_number}})
      }
    }
  }

  const normalizedCompanyId=String(applied.supplier_company_id || '').replace(/\D/g,'')
  const normalizedTaxId=String(applied.supplier_tax_id || '').replace(/\s/g,'').toUpperCase()
  const hasStrongSupplierIdentity=normalizedCompanyId.length===8 || /^CZ\d{8,10}$/.test(normalizedTaxId)
  if (!supplier && applied.supplier_name && (hasStrongSupplierIdentity || applied.confidence >= 90)) {
    const created = await admin.from('purchase_suppliers').insert({
      name:applied.supplier_name,company_id:applied.supplier_company_id,tax_id:applied.supplier_tax_id,active:true,
      note:`Automaticky založeno z dokladu ${applied.document_number}; ověřit při první kontrole.`
    }).select('*').single()
    if (!created.error) context.suppliers.push(created.data)
  }
  const activeSupplier = supplier || matchSupplier(applied, context.suppliers)
  const existingPurchaseOrder=isOrdinaryInvoice ? await findExistingPurchaseOrder(applied,activeSupplier?.id || null) : null
  const existingStockReceived=existingPurchaseOrder?.status==='received'
  if (existingPurchaseOrder) {
    const stockReceiptStatus=existingStockReceived ? 'received' : 'ordered'
    const linked=await admin.from('finance_received_invoices').update({
      purchase_order_id:existingPurchaseOrder.id,stock_receipt_status:stockReceiptStatus,updated_at:new Date().toISOString()
    }).eq('id',invoice.id)
    if (linked.error) throw linked.error
    invoice={...invoice,purchase_order_id:existingPurchaseOrder.id,stock_receipt_status:stockReceiptStatus}
    await admin.from('finance_document_links_v2').upsert({
      invoice_id:invoice.id,link_type:'purchase_order',link_id:String(existingPurchaseOrder.id),
      label:existingStockReceived?'Dříve přijatá skladová příjemka':'Existující nákupní objednávka',source:'system',
      confirmed_at:new Date().toISOString(),metadata:{matched_by:'supplier_and_document_number',invoice_number:existingPurchaseOrder.invoice_number,status:existingPurchaseOrder.status}
    },{onConflict:'invoice_id,link_type,link_id'})
  }

  const lineRows:any[] = []
  const unresolved:any[] = []
  for (const line of applied.lines) {
    const match = matchProduct(line,context.mappings,context.products,activeSupplier?.id)
    lineRows.push({
      invoice_id:invoice.id,line_number:line.line_number,source_line_id:line.source_line_id,supplier_item_code:line.supplier_item_code,ean:line.ean,
      description:line.description,quantity:line.quantity,unit_code:line.unit_code,unit_price_net:line.unit_price_net,net_amount:line.net_amount,
      vat_rate:line.vat_rate,vat_amount:line.vat_amount,total_amount:line.total_amount,category_key:line.category_key || applied.category_key,
      product_id:match.product?.id || null,supplier_mapping_id:match.mapping?.id || null,
      base_units_per_invoice_unit:Number(match.mapping?.base_units_per_invoice_unit || 1),lot_code:line.lot_code,
      best_before_date:safeDate(line.best_before_date),use_by_date:safeDate(line.use_by_date),confidence:Math.min(line.confidence,match.product ? match.confidence : line.confidence),
      warnings:[...(line.warnings || []),...(!match.product && requiresPhysicalReceipt && !existingStockReceived && isStockLine(line) ? ['Položka není spárovaná se skladovou kartou.'] : [])],raw_payload:line
    })
  }
  let savedLines:any[]=[]
  if (lineRows.length) {
    const saved = await admin.from('finance_invoice_lines_v2').insert(lineRows).select('*')
    if (saved.error) throw saved.error
    savedLines=saved.data || []
  }

  const questions:any[]=[]
  if (!applied.document_number) questions.push({ question_key:'document_number',question:'Jaké je číslo tohoto dokladu?',explanation:'Číslo dokladu se nepodařilo bezpečně přečíst.',answer_type:'text',options:[],blocking:true })
  if (applied.category_key==='other') questions.push({
    question_key:'document_category',question:'Do jaké provozní kategorie tento doklad patří?',
    explanation:checks.warnings.join(' ') || 'AI nemá dostatečnou jistotu.',answer_type:'choice',
    options:context.categories.filter((row:any)=>!['goods','fleet','premises'].includes(row.category_key)).map((row:any)=>({ value:row.category_key,label:row.label })),
    suggested_answer:{ value:applied.category_key },blocking:true,
    rule_matcher:{ supplier_company_id:applied.supplier_company_id,supplier_name_contains:applied.supplier_name },
    rule_outcome:{ category_key:'$answer' }
  })
  if (duplicates?.length) questions.push({
    question_key:'duplicate',question:`Je doklad duplicitou ${duplicates[0].internal_number}?`,
    explanation:'Stejný dodavatel, číslo dokladu a částka už v OLVENDU existují.',answer_type:'boolean',options:[{value:true,label:'Ano, je to duplicita'},{value:false,label:'Ne, je to nový doklad'}],blocking:true
  })
  for (const line of savedLines) if (requiresPhysicalReceipt && !existingStockReceived && isStockLine(line) && !line.product_id) {
    const candidates=productQuestionCandidates(line.description,context.products)
    questions.push({
      invoice_id:invoice.id,line_id:line.id,question_key:`line_product_${line.id}`,
      question:`Jaká skladová karta odpovídá položce „${line.description}“?`,
      explanation:'Po odpovědi si OLVEND vazbu na kód dodavatele zapamatuje.',answer_type:'entity',
      options:candidates.map((row:any)=>({value:row.id,label:row.name,meta:row.sku || row.base_unit})),blocking:true,
      rule_matcher:{ supplier_company_id:applied.supplier_company_id,supplier_item_code:line.supplier_item_code,line_description_contains:line.description },
      rule_outcome:{ product_id:'$answer' }
    })
    unresolved.push(line)
  }

  const category = context.categories.find((row:any)=>row.category_key===applied.category_key)
  const actions:any[]=[]
  if (documentType==='advance_invoice') {
    // An advance invoice is payment evidence, not a cost or a warehouse document.
    // The operational cost/receipt belongs to the final settlement invoice.
  } else if (documentType==='credit_note') {
    actions.push({
      invoice_id:invoice.id,action_type:'record_cost',status:'ready',title:'Zapsat snížení provozního nákladu',
      description:'Dobropis sníží náklad v živém finančním přehledu OLVENDU.',
      requires_confirmation:!applied.applied_rule_ids?.length,idempotency_key:uniqueKey('record_cost',invoice.id),
      payload:{category_key:applied.category_key,amount_effect:'decrease_cost',document_type:'credit_note'}
    })
  } else if (existingStockReceived) {
    // The warehouse receipt is already the completed operational action.  Do not
    // ask for a location or create a second cost/stock action for the same goods.
  } else if (category?.default_action_type==='stock_receipt' || requiresPhysicalReceipt) {
    const hintedWarehouse=bestTarget(applied.target_hint,context.warehouses,['name','code'])
    const stockLocation=context.stockLocations.find((row:any)=>String(row.id)===String(applied.stock_location_id||'')) || context.stockLocations.find((row:any)=>String(row.warehouse_id)===String(hintedWarehouse?.id)) || (context.stockLocations.length===1 ? context.stockLocations[0] : null)
    if (!stockLocation) questions.push({
      invoice_id:invoice.id,question_key:'receipt_warehouse',question:'Na který sklad máme zboží přijmout?',
      explanation:'Doklad neobsahuje jednoznačný cílový sklad.',answer_type:'entity',
      options:context.stockLocations.map((row:any)=>({value:row.id,label:row.name})),blocking:true,
      rule_matcher:{supplier_company_id:applied.supplier_company_id},rule_outcome:{stock_location_id:'$answer'}
    })
    actions.push({
      invoice_id:invoice.id,action_type:'stock_receipt',status:unresolved.length || !stockLocation ? 'waiting_input':'waiting_delivery',
      title:'Přijmout zboží na sklad',description:'Po potvrzení fyzického doručení vytvoří skladové pohyby, šarže a aktualizuje nákupní ceny.',
      requires_confirmation:true,idempotency_key:uniqueKey('stock_receipt',invoice.id),payload:{
        supplier_id:activeSupplier?.id || null,stock_location_id:stockLocation?.id || null,warehouse_id:stockLocation?.warehouse_id || null,
        lines:savedLines.filter(isStockLine).map((line:any)=>({line_id:line.id,line_number:line.line_number,product_id:line.product_id,stock_location_id:stockLocation?.id || null,
          quantity_base_units:Number(line.quantity)*Number(line.base_units_per_invoice_unit || 1),unit_cost:line.unit_price_net == null ? null : Number(line.unit_price_net)/Number(line.base_units_per_invoice_unit || 1),
          lot_code:line.lot_code,best_before_date:line.best_before_date,use_by_date:line.use_by_date}))
      }
    })
  } else if (category?.default_action_type==='vehicle_expense') {
    const vehicle=matchVehicleRegistration(extraction,context.vehicles)
    if (!vehicle) questions.push({
      invoice_id:invoice.id,question_key:'vehicle_target',question:'Ke kterému vozidlu tento náklad patří?',
      explanation:'Z dokladu se nepodařilo rozpoznat jednoznačnou registrační značku.',answer_type:'entity',
      options:context.vehicles.map((row:any)=>({value:row.id,label:`${row.name} · ${row.plate}`})),blocking:true
    })
    actions.push({ invoice_id:invoice.id,action_type:'vehicle_expense',status:vehicle?'ready':'waiting_input',title:'Zapsat náklad vozidla',
      description:'Vytvoří provozní náklad ve vozovém parku.',requires_confirmation:true,
      idempotency_key:uniqueKey('vehicle_expense',invoice.id),payload:{vehicle_id:vehicle?.id || null,vehicle_label:vehicle?`${vehicle.name} · ${vehicle.plate}`:null,vehicle_category:applied.category_key==='fuel'?'fuel_card':applied.category_key==='vehicle_insurance'?'insurance':'repair'} })
  } else if (category?.default_action_type==='service_link') {
    const machine=context.machines.find((row:any)=>String(row.id)===String(applied.machine_id||'')) || bestTarget(applied.target_hint,context.machines,['evidence_number','name'])
    actions.push({ invoice_id:invoice.id,action_type:'service_link',status:machine?'ready':'waiting_input',title:'Přiřadit servisní náklad',description:'Propojí doklad s automatem nebo technickým zásahem.',requires_confirmation:!applied.applied_rule_ids?.length,idempotency_key:uniqueKey('service_link',invoice.id),payload:{machine_id:machine?.id || null,machine_label:machine?`EV${machine.evidence_number||machine.id} · ${machine.name||'automat'}`:null} })
    if (!machine) questions.push({invoice_id:invoice.id,question_key:'service_target',question:'Ke kterému automatu nebo servisnímu zásahu doklad patří?',explanation:'Doklad je servisní, ale cíl není jednoznačný.',answer_type:'entity',options:context.machines.slice(0,200).map((row:any)=>({value:row.id,label:`EV${row.evidence_number||row.id} · ${row.name||'automat'}`})),blocking:true,rule_matcher:{supplier_company_id:applied.supplier_company_id},rule_outcome:{machine_id:'$answer'}})
  } else {
    const location=context.locations.find((row:any)=>String(row.id)===String(applied.location_id||'')) || bestTarget(applied.target_hint,context.locations,['name','city','address'])
    if(category?.requires_operational_target&&!location)questions.push({invoice_id:invoice.id,question_key:'location_target',question:'Ke které provozovně nebo lokalitě tento náklad patří?',explanation:'Kategorie vyžaduje provozní cíl, aby byl náklad užitečný pro řízení firmy.',answer_type:'entity',options:context.locations.map((row:any)=>({value:row.id,label:`${row.name}${row.city?` · ${row.city}`:''}`})),blocking:true,rule_matcher:{supplier_company_id:applied.supplier_company_id},rule_outcome:{location_id:'$answer'}})
    actions.push({ invoice_id:invoice.id,action_type:'record_cost',status:category?.requires_operational_target&&!location?'waiting_input':'ready',title:'Zapsat provozní náklad',description:'Zařadí náklad do živého finančního přehledu OLVENDU.',requires_confirmation:!applied.applied_rule_ids?.length,idempotency_key:uniqueKey('record_cost',invoice.id),payload:{category_key:applied.category_key,target_kind:applied.target_kind,target_hint:applied.target_hint,location_id:location?.id||null,location_label:location?`${location.name}${location.city?` · ${location.city}`:''}`:null} })
  }

  await admin.rpc('finance_materialize_recurring_v2',{p_until:new Date(Date.now()+120*86400000).toISOString().slice(0,10)})
  const due = applied.due_date ? new Date(applied.due_date) : null
  const obligation = context.commitments.find((row:any) => {
    const supplierMatch=(applied.supplier_company_id && String(row.supplier_company_id||'')===String(applied.supplier_company_id)) || normalizeText(row.supplier_name)===normalizeText(applied.supplier_name)
    return supplierMatch && row.currency===applied.currency && Math.abs(Number(row.amount)-Math.abs(applied.total_amount))<=Math.max(5,Math.abs(applied.total_amount)*0.02)
  })
  if (obligation) {
    let expectedQuery=admin.from('finance_expected_obligations_v2').select('id,due_date').eq('commitment_id',obligation.id).in('status',['expected','document_missing']).limit(24)
    if (due) {
      const from=new Date(due.getTime()-35*86400000).toISOString().slice(0,10)
      const until=new Date(due.getTime()+35*86400000).toISOString().slice(0,10)
      expectedQuery=expectedQuery.gte('due_date',from).lte('due_date',until)
    }
    const expected=await expectedQuery
    const nearest=(expected.data || []).sort((a:any,b:any)=>due ? Math.abs(due.getTime()-new Date(a.due_date).getTime())-Math.abs(due.getTime()-new Date(b.due_date).getTime()) : String(a.due_date).localeCompare(String(b.due_date)))[0]
    if (nearest) await admin.rpc('finance_match_expected_obligation_v2',{p_invoice_id:invoice.id,p_obligation_id:nearest.id,p_confidence:98})
  }

  if (questions.length) {
    const rows=questions.map(q=>({invoice_id:invoice.id,...q}))
    const inserted=await admin.from('finance_ai_questions_v2').insert(rows)
    if (inserted.error) throw inserted.error
  }
  let insertedActions:any[]=[]
  if (actions.length) {
    const inserted=await admin.from('finance_ai_actions_v2').insert(actions).select('id,action_type,requires_confirmation,status')
    if (inserted.error) throw inserted.error
    insertedActions=inserted.data || []
  }
  const stockAction=actions.find((action:any)=>action.action_type==='stock_receipt')
  const stockReceiptStatus=existingPurchaseOrder
    ? (existingStockReceived ? 'received' : 'ordered')
    : stockAction
      ? (stockAction.status==='waiting_input' ? 'needs_mapping' : 'ready')
      : 'not_applicable'
  let state = questions.length ? 'waiting_answer' : actions.some(a=>a.action_type==='stock_receipt') ? 'waiting_delivery' : actions.length ? 'ready_to_execute' : 'accountant_ready'
  const { error:updateError }=await admin.from('finance_received_invoices').update({processing_state:state,stock_receipt_status:stockReceiptStatus,status:state==='accountant_ready'?'handoff_ready':'approval',handoff_status:state==='accountant_ready'?'ready':'not_ready',updated_at:new Date().toISOString()}).eq('id',invoice.id)
  if (updateError) throw updateError
  await admin.from('finance_document_intake_queue').update({status:'invoice_created',invoice_id:invoice.id,extraction_confidence:applied.confidence,extracted_payload:applied,warnings:[...checks.errors,...checks.warnings],processed_at:new Date().toISOString(),error_message:null}).eq('id',queue.id)
  await admin.from('finance_invoice_events').insert({invoice_id:invoice.id,event_type:'ai_document_processed',to_status:state,note:applied.operational_summary,metadata:{model:MODEL,questions:questions.length,actions:actions.length,applied_rule_ids:applied.applied_rule_ids || []}})
  if (!questions.length) {
    for (const action of insertedActions.filter((row:any)=>row.status==='ready' && !row.requires_confirmation && row.action_type!=='stock_receipt')) {
      const executed=await admin.rpc('finance_execute_action_v2',{p_action_id:action.id,p_confirmed:false,p_note:'Automaticky provedeno podle ověřeného pravidla OLVENDU.'})
      if (executed.error || executed.data?.ok===false) throw executed.error || new Error(executed.data?.error || 'Automatická provozní akce selhala.')
    }
    const recalculated=await admin.rpc('finance_recalculate_state_v2',{p_invoice_id:invoice.id})
    if (!recalculated.error && recalculated.data) state=recalculated.data
  }
  if (invoice.version_review_refresh_pending) {
    const released=await admin.from('finance_received_invoices').update({version_review_refresh_pending:false}).eq('id',invoice.id)
    if (released.error) throw released.error
  }
  return { invoice_id:invoice.id,internal_number:invoice.internal_number,state,questions:questions.length,actions:actions.length,warnings:[...checks.errors,...checks.warnings] }
}

Deno.serve(async req => {
  if (req.method==='OPTIONS') return new Response('ok',{headers:cors})
  if (req.method!=='POST') return json({error:'Method not allowed.'},405)
  let queueId=0,runId=0,startedAt=Date.now()
  try {
    await authorize(req)
    const input=await req.json().catch(()=>({}))
    if (input.action==='health') return json({ok:true,model:MODEL,openai_configured:Boolean(OPENAI_API_KEY)})
    if (input.action==='classify_bank') {
      const bankResult=await classifyBankTransactions(input)
      const inputTokens=Number(bankResult.usage?.input_tokens||0),outputTokens=Number(bankResult.usage?.output_tokens||0)
      const estimatedCost=(inputTokens/1_000_000*INPUT_COST_PER_MILLION)+(outputTokens/1_000_000*OUTPUT_COST_PER_MILLION)
      if(bankResult.processed){
        const run=await admin.from('finance_ai_runs_v2').insert({bank_transaction_id:bankResult.first_transaction_id||null,model:MODEL,status:'completed',provider_request_id:bankResult.providerRequestId,input_tokens:inputTokens,output_tokens:outputTokens,total_tokens:Number(bankResult.usage?.total_tokens||inputTokens+outputTokens),estimated_cost_usd:estimatedCost||null,latency_ms:Date.now()-startedAt,attempt_count:bankResult.attempts||1,completed_at:new Date().toISOString()})
        if(run.error)throw run.error
      }
      return json({...bankResult,usage:{input_tokens:inputTokens,output_tokens:outputTokens,estimated_cost_usd:estimatedCost||null}})
    }
    queueId=Number(input.queue_id)
    if (!Number.isFinite(queueId) || queueId<=0) return json({error:'queue_id je povinné.'},400)
    const queueResult=await admin.from('finance_document_intake_queue').select('*').eq('id',queueId).single()
    if (queueResult.error) throw queueResult.error
    const queue=queueResult.data
    await admin.from('finance_document_intake_queue').update({status:'extracting',processing_started_at:new Date().toISOString(),error_message:null}).eq('id',queue.id)
    const download=await admin.storage.from('finance-private').download(queue.storage_path)
    if (download.error || !download.data) throw download.error || new Error('Originální soubor se nepodařilo načíst.')
    const run=await admin.from('finance_ai_runs_v2').insert({queue_id:queue.id,model:MODEL,status:'running'}).select('id').single()
    if(run.error)throw run.error
    runId=run.data.id
    const offsetNotice=isOffsetNotice(queue)
    const classified=offsetNotice
      ? {document_kind:'offset_notice',reason:'Předmět nebo název souboru označuje vzájemný zápočet.',confidence:100,usage:{}}
      : await classifyDocumentKind(download.data,queue)
    let result:any,usage:any=classified.usage||{},providerRequestId=classified.providerRequestId||null,attempts=classified.attempts||1
    if(classified.document_kind==='offset_notice'){
      const extracted=await extractOffsetNotice(download.data,queue)
      result=await storeOffsetReview(queue,extracted)
      usage=extracted.usage||{};providerRequestId=extracted.providerRequestId||providerRequestId;attempts+=Number(extracted.attempts||1)
    }else if(classified.document_kind==='bank_statement'){
      const imported=await importBankStatement(download.data,queue)
      result=imported.result
      usage={input_tokens:Number(usage.input_tokens||0)+Number(imported.usage?.input_tokens||0),output_tokens:Number(usage.output_tokens||0)+Number(imported.usage?.output_tokens||0)}
      providerRequestId=imported.providerRequestId||providerRequestId;attempts+=Number(imported.attempts||0)
    }else if(classified.document_kind==='supporting_attachment'){
      result=await ignoreSupportingAttachment(queue,classified)
    }else if(classified.document_kind==='non_financial'){
      result=await ignoreNonFinancialDocument(queue,classified)
    }else if(classified.document_kind==='payment_instruction'){
      const extracted=await extractPaymentInstruction(download.data,queue)
      result=isPayrollSupportingAttachment(extracted.value,queue)
        ? await ignoreSupportingAttachment(queue,{
            reason:'Soubor obsahuje výplatní pásky bez účtů příjemců; částky slouží pouze ke kontrole hromadného příkazu.',
            confidence:extracted.value?.confidence || classified.confidence
          })
        : await storePaymentInstruction(queue,extracted)
      usage={input_tokens:Number(usage.input_tokens||0)+Number(extracted.usage?.input_tokens||0),output_tokens:Number(usage.output_tokens||0)+Number(extracted.usage?.output_tokens||0)}
      providerRequestId=extracted.providerRequestId||providerRequestId;attempts+=Number(extracted.attempts||1)
    }else if(classified.document_kind==='card_settlement'){
      const extracted=await extractCardSettlement(download.data,queue)
      result=await storeCardSettlement(queue,extracted)
      usage={input_tokens:Number(usage.input_tokens||0)+Number(extracted.usage?.input_tokens||0),output_tokens:Number(usage.output_tokens||0)+Number(extracted.usage?.output_tokens||0)}
      providerRequestId=extracted.providerRequestId||providerRequestId;attempts+=Number(extracted.attempts||1)
    }else if(classified.document_kind==='invoice'){
      const context=await directoryContext()
      const extracted=await extractDocument(download.data,queue,context)
      result={document_kind:'invoice',...await upsertInvoice(queue,extracted.document,context)}
      if(!result.version_review_required){
        const retried=await admin.rpc('finance_retry_unmatched_bank_v2')
        if(retried.error)throw retried.error
        result.bank_reconciliation=retried.data
      }
      await admin.from('finance_document_intake_queue').update({document_kind:'invoice'}).eq('id',queue.id)
      usage={input_tokens:Number(usage.input_tokens||0)+Number(extracted.usage?.input_tokens||0),output_tokens:Number(usage.output_tokens||0)+Number(extracted.usage?.output_tokens||0)}
      providerRequestId=extracted.providerRequestId||providerRequestId;attempts+=Number(extracted.attempts||1)
    }else result=await resolveUnknownDocument(queue,classified)
    const inputTokens=Number(usage?.input_tokens||0),outputTokens=Number(usage?.output_tokens||0)
    const estimatedCost=(inputTokens/1_000_000*INPUT_COST_PER_MILLION)+(outputTokens/1_000_000*OUTPUT_COST_PER_MILLION)
    await admin.from('finance_ai_runs_v2').update({invoice_id:result.invoice_id||null,status:'completed',provider_request_id:providerRequestId,input_tokens:inputTokens,output_tokens:outputTokens,total_tokens:inputTokens+outputTokens,estimated_cost_usd:estimatedCost||null,latency_ms:Date.now()-startedAt,attempt_count:attempts,completed_at:new Date().toISOString()}).eq('id',runId)
    return json({ok:true,...result,usage:{input_tokens:inputTokens,output_tokens:outputTokens,estimated_cost_usd:estimatedCost||null}})
  } catch (error) {
    const message=error instanceof Error
      ? error.message
      : String((error as any)?.message || (error as any)?.error_description || (error as any)?.details || JSON.stringify(error) || 'Neznámá chyba.')
    const status=Number((error as any)?.status || 500)
    if(queueId)await admin.from('finance_document_intake_queue').update({status:'failed',error_message:message,processed_at:new Date().toISOString()}).eq('id',queueId)
    if(runId)await admin.from('finance_ai_runs_v2').update({status:'failed',error_message:message,latency_ms:Date.now()-startedAt,attempt_count:Number((error as any)?.attempts||1),completed_at:new Date().toISOString()}).eq('id',runId)
    return json({error:message},status)
  }
})
