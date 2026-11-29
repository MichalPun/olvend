import assert from 'node:assert/strict'
import {deterministicDocumentKind,normalizeInstruction,parseGpc} from './intake-routing.mjs'

assert.equal(deterministicDocumentKind({file_name:'Vypis_6544188002_EUR_2026_011.gpc'}),'bank_statement')
assert.equal(deterministicDocumentKind({file_name:'ISDOC-123.isdoc'}),'invoice')
assert.equal(deterministicDocumentKind({file_name:'728650001_20261129_CZK.pdf'}),'card_settlement')
assert.equal(deterministicDocumentKind({file_name:'podklady.pdf',subject:'Mzdy a odvody za listopad'}),'payment_instruction')
assert.equal(deterministicDocumentKind({file_name:'scan.pdf',subject:'Doklad'}),null)

const normalized=normalizeInstruction({
  instruction_type:'payroll',title:'Mzdy listopad',currency:'CZK',confidence:99,is_historical:false,warnings:[],
  items:[{liability_type:'wage_net',payee_name:'Jan Novák',employee_name:'Jan Novák',bank_account:'123 456 789',bank_code:'0100',iban:null,
    variable_symbol:'00123',constant_symbol:null,specific_symbol:null,payment_message:'Mzda 11/2026',due_date:'2026-11-30',amount:32000,currency:'CZK',confidence:99,warnings:[]}]
},{subject:'Mzdy listopad'})
assert.equal(normalized.status,'ready')
assert.equal(normalized.total_amount,32000)
assert.equal(normalized.items[0].bank_account,'123456789')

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

console.log('finance intake routing tests passed')
