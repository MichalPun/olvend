import assert from 'node:assert/strict'
import {decodeXmlText,deterministicDocumentKind,inferDueDate,isPayrollSupportingAttachment,normalizeDocumentDate,normalizeInstruction,normalizePdfBankStatement,parseGpc} from './intake-routing.mjs'

assert.equal(deterministicDocumentKind({file_name:'Vypis_6544188002_EUR_2026_011.gpc'}),'bank_statement')
assert.equal(deterministicDocumentKind({file_name:'Vypis_D_6544188002_CZK_2026_049.pdf',subject:'Výpis z účtu'}),'bank_statement')
assert.equal(deterministicDocumentKind({file_name:'ISDOC-123.isdoc'}),'invoice')
assert.equal(deterministicDocumentKind({file_name:'728650001_20261129_CZK.pdf'}),'card_settlement')
assert.equal(deterministicDocumentKind({file_name:'001990216084.pdf',subject:'FW: [Global Payments] Faktury_dobropisy'}),'invoice')
assert.equal(deterministicDocumentKind({file_name:'podklady.pdf',subject:'Mzdy a odvody za listopad'}),'payment_instruction')
assert.equal(deterministicDocumentKind({file_name:'vy-platni-li-stky-112026.pdf',subject:'Mzdy 112026'}),'supporting_attachment')
assert.equal(deterministicDocumentKind({file_name:'Výplatní pásky listopad.pdf',subject:'Mzdy 112026'}),'supporting_attachment')
assert.equal(deterministicDocumentKind({file_name:'Nacene-ni-vy-me-ny-brzd-Kangoo.pdf',subject:'Nabídka brzdy Kangoo'}),'non_financial')
assert.equal(deterministicDocumentKind({file_name:'quotation-418.pdf',subject:'Price quote'}),'non_financial')
assert.equal(deterministicDocumentKind({file_name:'faktura-418.pdf',subject:'Faktura podle cenové nabídky'}),null)
assert.equal(deterministicDocumentKind({file_name:'scan.pdf',subject:'Doklad'}),null)

const cp1250=new Uint8Array([60,63,120,109,108,32,118,101,114,115,105,111,110,61,34,49,46,48,34,32,101,110,99,111,100,105,110,103,61,34,119,105,110,100,111,119,115,45,49,50,53,48,34,63,62,60,78,97,109,101,62,74,73,80,32,118,253,99,104,111,100,111,232,101,115,107,225,60,47,78,97,109,101,62])
assert.match(decodeXmlText(cp1250),/JIP východočeská/)
assert.deepEqual(inferDueDate('2026-12-03',null,[
  {issue_date:'2026-11-25',due_date:'2026-12-05'},
  {issue_date:'2026-11-03',due_date:'2026-11-13'},
  {issue_date:'2026-10-20',due_date:'2026-10-30'},
  {issue_date:'2026-11-16',due_date:'2026-11-16'}
]),{date:'2026-12-13',days:10,source:'supplier_history'})

const normalized=normalizeInstruction({
  instruction_type:'payroll',title:'Mzdy listopad',currency:'CZK',confidence:99,is_historical:false,warnings:[],
  items:[{liability_type:'wage_net',payee_name:'Jan Novák',employee_name:'Jan Novák',bank_account:'123 456 789',bank_code:'0100',iban:null,
    variable_symbol:'00123',constant_symbol:null,specific_symbol:null,payment_message:'Mzda 11/2026',due_date:'2026-11-30',amount:32000,currency:'CZK',confidence:99,warnings:[]}]
},{subject:'Mzdy listopad'})
assert.equal(normalized.status,'ready')
assert.equal(normalized.total_amount,32000)
assert.equal(normalized.items[0].bank_account,'123456789')

const czechDate=normalizeInstruction({
  instruction_type:'payroll',title:'Mzdy listopad',currency:'CZK',confidence:99,is_historical:false,warnings:[],
  items:[{liability_type:'wage_net',payee_name:'Zdravotní pojišťovna ministerstva vnitra České rep',employee_name:null,bank_account:'2115106031',bank_code:'0710',iban:null,
    variable_symbol:'0457996800',constant_symbol:null,specific_symbol:null,payment_message:null,due_date:'20.12.2026',amount:4859,currency:'CZK',confidence:99,warnings:['Název příjemce je v podkladu zkrácen na „České rep“.']}]
},{subject:'Mzdy 112026'})
assert.equal(czechDate.items[0].due_date,'2026-12-20')
assert.equal(czechDate.status,'ready')
assert.equal(normalizeDocumentDate('31.02.2026'),null)

assert.equal(isPayrollSupportingAttachment({
  title:'Mzdy za listopad',warnings:['Podklad obsahuje výplatní pásky, nikoli platební příkaz.'],
  items:[{employee_name:'Jan Novák',amount:32000,bank_account:null,iban:null}]
},{file_name:'scan.pdf',subject:'Mzdy 112026'}),true)
assert.equal(isPayrollSupportingAttachment({
  title:'Hromadný příkaz k úhradě',warnings:[],
  items:[{employee_name:'Jan Novák',amount:32000,bank_account:'123456789',iban:null}]
},{file_name:'prikaz.pdf',subject:'Mzdy 112026'}),false)

const historical=normalizeInstruction({...normalized,is_historical:false,confidence:100,items:normalized.items},{subject:'TEST – již uhrazeno, nezadávat znovu'})
assert.equal(historical.status,'historical')
assert.equal(historical.is_historical,true)

const header=Array(130).fill(' ');header.splice(0,3,...'074');header.splice(3,16,...'0000006544188002');header.splice(105,3,...'011');header.splice(108,6,...'291126')
const movement=Array(130).fill(' ');movement.splice(0,3,...'075');movement.splice(19,16,...'0000000123456789');movement.splice(48,12,...'000000150000');movement.splice(60,1,'1');movement.splice(61,10,...'0000123456');movement.splice(73,4,...'0100');movement.splice(91,6,...'291126');movement.splice(97,20,...'TEST DODAVATEL      ');movement.splice(122,6,...'291126')
const continuation=`078Platba za sluzby`
const parsed=await parseGpc(new TextEncoder().encode(`${header.join('')}\n${movement.join('')}\n${continuation}\n`),'Vypis_6544188002_EUR_2026_011.gpc')
assert.equal(parsed.rows.length,1)
assert.equal(parsed.rows[0].amount,-1500)
assert.equal(parsed.rows[0].currency,'EUR')
assert.equal(parsed.rows[0].variable_symbol,'123456')
assert.equal(parsed.rows[0].booked_on,'2026-11-29')
assert.equal(parsed.rows[0].message,'Platba za sluzby')

const pdfParsed=await normalizePdfBankStatement({
  statement_number:'049',account_id:'6544188002',currency:'CZK',opening_balance:1000,closing_balance:850,transaction_count:2,confidence:100,warnings:[],
  transactions:[
    {booked_on:'2026-12-01',value_on:'2026-12-01',amount:-200,currency:'CZK',counterparty_name:'Dodavatel',counterparty_account:'123456789',counterparty_bank_code:'0100',variable_symbol:'00123',message:'Faktura',booking_code:'1',confidence:100},
    {booked_on:'2026-12-02',value_on:null,amount:50,currency:'CZK',counterparty_name:'Odběratel',counterparty_account:'987654321',counterparty_bank_code:'0300',variable_symbol:null,message:'Úhrada',booking_code:'2',confidence:100}
  ]
},{file_name:'Vypis_D_6544188002_CZK_2026_049.pdf'},new TextEncoder().encode('test-pdf'))
assert.equal(pdfParsed.rows.length,2)
assert.equal(pdfParsed.rows[0].amount,-200)
assert.equal(pdfParsed.rows[0].variable_symbol,'123')
assert.equal(pdfParsed.balance_difference,0)

console.log('finance intake routing tests passed')
