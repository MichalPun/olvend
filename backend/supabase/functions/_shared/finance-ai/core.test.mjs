import test from 'node:test'
import assert from 'node:assert/strict'
import { applyRules, documentNumberKeys, matchProduct, matchVehicleRegistration, normalizeExtraction, parseCnbDailyRate, sameDocumentNumber, settlementPaymentState, stateForPlan, unknownDocumentDisposition, validateExtraction } from './core.mjs'

test('normalizes and validates a balanced invoice', () => {
  const doc = normalizeExtraction({
    supplier_name:'Dodavatel',document_number:'FV-1',issue_date:'2026-11-28',due_date:'2026-12-12',
    net_amount:'100,00',vat_amount:21,total_amount:121,category_key:'software',confidence:98,
    lines:[{description:'Licence',quantity:1,net_amount:100,vat_amount:21,total_amount:121,confidence:99}]
  })
  assert.equal(doc.total_amount,121)
  assert.deepEqual(validateExtraction(doc).errors,[])
})

test('detects header total mismatch', () => {
  const doc = normalizeExtraction({supplier_name:'X',document_number:'1',net_amount:100,vat_amount:21,total_amount:150})
  assert.match(validateExtraction(doc).errors.join(' '),/Nesedí součet/)
})

test('marks a final invoice fully settled by an applied advance', () => {
  const doc = normalizeExtraction({
    document_type:'invoice',supplier_name:'Simply Office',document_number:'12611423',net_amount:100,vat_amount:21,total_amount:121,amount_due:0,
    operational_summary:'Záloha je plně započtena. K úhradě zbývá 0,00 Kč. JIŽ UHRAZENO – NEPLAŤTE.',
    lines:[
      {description:'Poplatek',quantity:1,net_amount:100,vat_amount:21,total_amount:121,confidence:100},
      {description:'Uhrazená záloha, č. P152602877',quantity:1,net_amount:-121,vat_amount:0,total_amount:-121,confidence:100}
    ]
  })
  assert.deepEqual(settlementPaymentState(doc),{amount_due:0,fully_settled:true,settled_by_advance:true,advance_references:['P152602877'],line_balance:0})
})

test('keeps an advance invoice open until settlement evidence arrives', () => {
  const doc = normalizeExtraction({document_type:'advance_invoice',total_amount:121,amount_due:121,operational_summary:'K úhradě 121 Kč.'})
  assert.equal(settlementPaymentState(doc).fully_settled,false)
  assert.equal(settlementPaymentState(doc).amount_due,121)
})

test('applies a verified supplier rule', () => {
  const doc = applyRules(normalizeExtraction({supplier_name:'DKV Mobility',document_number:'1',net_amount:100,vat_amount:21,total_amount:121}), [
    {id:7,active:true,priority:1,matcher:{supplier_name_contains:'DKV'},outcome:{category_key:'vehicle_rent',target_kind:'vehicle',target_hint:'1AMH073'}}
  ])
  assert.equal(doc.category_key,'vehicle_rent')
  assert.equal(doc.target_kind,'vehicle')
  assert.equal(doc.target_hint,'1AMH073')
  assert.deepEqual(doc.applied_rule_ids,[7])
})

test('matches a supplier item mapping deterministically', () => {
  const result = matchProduct({supplier_item_code:'ABC',description:'Káva'},[{id:1,supplier_id:3,product_id:8,supplier_item_code:'ABC'}],[{id:8,name:'Káva'}],3)
  assert.equal(result.product.id,8)
  assert.equal(result.confidence,100)
})

test('bank and supplier-line matchers cannot change the invoice category', () => {
  const doc = {supplier_company_id:'25097733',category_key:'consumables',requires_physical_receipt:true}
  const rules = [
    {id:18,scope:'supplier',matcher:{bank_counterparty_name:'a bank payee'},outcome:{category_key:'software'}},
    {id:4,scope:'supplier_line',matcher:{supplier_company_id:'25097733',supplier_item_code:'5.9058'},outcome:{product_id:281}}
  ]
  assert.deepEqual(applyRules(doc,rules),doc)
})

test('picks the vehicle identified on the document and leaves unclear cases for review', () => {
  const kangoo = {id:1,name:'Renault Kangoo',plate:'2TX7928'}
  const doblo = {id:6,name:'Fiat Doblò Cargo',plate:'3BU9736'}
  const vehicles = [kangoo,doblo]
  assert.equal(matchVehicleRegistration({target_hint:'RZ 2TX 7928',vehicle_id:6},vehicles),kangoo)
  assert.equal(matchVehicleRegistration({operational_summary:'Výměna skla vozu RZ 2TX-7928.'},vehicles),kangoo)
  assert.equal(matchVehicleRegistration({target_hint:'Fiat Doblò Cargo'},vehicles),null)
  assert.equal(matchVehicleRegistration({target_hint:'RZ 2TX79280'},vehicles),null)
  assert.equal(matchVehicleRegistration({target_hint:'2TX7928 a 3BU 9736'},vehicles),null)
})

test('prioritizes questions and physical receipt in state', () => {
  assert.equal(stateForPlan({openQuestions:1,actions:[]}), 'waiting_answer')
  assert.equal(stateForPlan({openQuestions:0,actions:[{action_type:'stock_receipt',status:'waiting_delivery'}]}), 'waiting_delivery')
  assert.equal(stateForPlan({openQuestions:0,actions:[]}), 'accountant_ready')
})

test('matches supplier P01 prefixes to the Money document number', () => {
  assert.deepEqual(documentNumberKeys('P01 2222600116'), ['P012222600116','2222600116'])
  assert.equal(sameDocumentNumber('P01 2222600116','2222600116'), true)
  assert.equal(sameDocumentNumber('PO1-2302612387','2302612387'), true)
  assert.equal(sameDocumentNumber('P01 2222600116','2222600117'), false)
})

test('reads an official CNB daily exchange rate including unit multipliers', () => {
  const list = 'Country|Currency|Amount|Code|Rate\nEMU|euro|1|EUR|24.455\nHungary|forint|100|HUF|6.570\n'
  assert.equal(parseCnbDailyRate(list,'EUR'),24.455)
  assert.ok(Math.abs(parseCnbDailyRate(list,'HUF')-0.0657)<1e-12)
  assert.equal(parseCnbDailyRate(list,'CZK'),1)
  assert.equal(parseCnbDailyRate(list,'USD'),null)
})

test('routes obvious email noise away and attaches a known invoice supplement', () => {
  assert.deepEqual(unknownDocumentDisposition({reason:'Obrázek obsahuje pouze firemní podpis s kontakty a logy.',confidence:100,file_name:'image005.png'},[]),{kind:'non_financial'})
  assert.deepEqual(unknownDocumentDisposition({reason:'Dokument je výslovně označen jako příloha k faktuře č. 1102621640.',confidence:99,file_name:'1102621640_1.pdf'},[{id:633,document_number:'1102621640'}]),{kind:'supporting_attachment',invoice_id:633,document_number:'1102621640'})
  assert.deepEqual(unknownDocumentDisposition({reason:'Dokument není jednoznačný.',confidence:99,file_name:'scan.pdf'},[]),{kind:'review'})
})
