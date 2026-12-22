import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { PGlite } from '@electric-sql/pglite'

test('párování zobrazí oba druhy dokladů ve stejné měně a vyžádá skutečný výběr', async () => {
  const script=await readFile(new URL('../liabilities.js',import.meta.url),'utf8')
  const excerpt=script.slice(script.indexOf('const bankTargetLabels='),script.indexOf('function closeBankMatch'))
  const elements=Object.fromEntries(['bankTargetKind','bankTargetSearch','bankTargetSelect','bankMatchSave','bankMatchAmount','bankTargetHint','bankTargetCount'].map(id=>[id,{value:'',options:[{},{}]}]))
  elements.bankTargetKind.value='all'
  const invoiceTargets=[
    {id:12,currency:'CZK',internal_number:null,document_number:'Dodavatel 2026',supplier_name:'Faktura',operational_remaining_amount:5000},
    {id:13,currency:'USD',internal_number:'Eleven Labs',operational_remaining_amount:6}
  ]
  const liabilities=Array.from({length:251},(_,index)=>({
    id:index+12,currency:'CZK',payee_name:'Příjemce',description:`Splátka ${index}`,bank_unconfirmed_amount:93367
  }))
  const api=runInNewContext(excerpt+'\n;({renderTargetOptions, selectedTarget, updateTargetHint})',{
    invoiceTargets,liabilities,activeBankRow:{amount:-5000,remaining_to_match:5000,currency:'CZK'},
    money:(amount,currency)=>amount+' '+currency,integer:String,escapeHtml:String,candidateScore:()=>0,
    $:id=>elements[id],targetRemaining:(row,kind)=>kind==='invoice'?row.operational_remaining_amount:row.bank_unconfirmed_amount
  })
  api.renderTargetOptions()
  assert.match(elements.bankTargetCount.textContent,/252 z 252/)
  assert.match(elements.bankTargetSelect.innerHTML,/invoice:12/)
  assert.match(elements.bankTargetSelect.innerHTML,/liability:12/)
  assert.doesNotMatch(elements.bankTargetSelect.innerHTML,/Eleven|USD|null/)
  assert.equal(elements.bankTargetSelect.value,'')
  assert.equal(elements.bankMatchSave.disabled,true)
  elements.bankTargetSearch.value='splatka 250'
  api.renderTargetOptions()
  assert.match(elements.bankTargetCount.textContent,/1 z 252/)
  elements.bankTargetSelect.value='liability:262'
  api.updateTargetHint(true)
  assert.equal(api.selectedTarget().kind,'liability')
  assert.equal(elements.bankMatchAmount.value,'5000.00')
  elements.bankTargetSearch.value='11x'
  api.renderTargetOptions()
  assert.equal(elements.bankMatchSave.disabled,true)
})

test('ruční párování respektuje měnu a již přiřazenou částku v měně banky', async () => {
  const db=new PGlite()
  try {
    await db.exec(`
      create schema auth;
      create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
      create function public.finance_can_manage_v1() returns boolean language sql as $$ select true $$;
      create function public.finance_refresh_payment_target_v1(text,bigint) returns void language plpgsql as $$ begin end; $$;
      create table public.finance_bank_transactions(id bigint primary key,amount numeric,currency text);
      create table public.finance_received_invoices(id bigint primary key,operational_remaining_amount numeric,total_amount numeric,bank_confirmed_amount numeric,currency text);
      create table public.finance_liabilities(id bigint primary key,actual_remaining_amount numeric,bank_confirmed_amount numeric,currency text);
      create table public.finance_payment_matches(
        id bigint generated always as identity,invoice_id bigint,liability_id bigint,bank_transaction_id bigint,
        matched_amount numeric,bank_amount numeric,match_method text,confidence int,status text,confirmed_at timestamptz,confirmed_by uuid,note text
      );
      insert into public.finance_bank_transactions values (1,-5000,'CZK');
      insert into public.finance_received_invoices values (12,6,6,0,'USD'), (15,1000,1000,0,'CZK');
      insert into public.finance_liabilities values (12,6000,0,'CZK'), (13,200,0,'EUR');
      insert into public.finance_payment_matches(invoice_id,bank_transaction_id,matched_amount,bank_amount,status)
        values (14,1,25,1000,'confirmed');
    `)
    await db.exec(await readFile(new URL('../database/finance_manual_match_same_currency.sql',import.meta.url),'utf8'))
    const call=(kind,id,amount)=>db.query('select public.finance_manual_match_bank_transaction_v1(1,$1,$2,$3) as result',[kind,id,amount])
    await assert.rejects(call('invoice',12,6),/stejnou měnu/)
    await assert.rejects(call('liability',13,10),/stejnou měnu/)
    await assert.rejects(call('liability',12,4001),/4000.00 CZK/)
    const result=(await call('liability',12,3000)).rows[0].result
    assert.deepEqual(result,{bank_transaction_id:1,target_kind:'liability',target_id:12,matched_amount:3000,remaining_amount:1000})
    const invoice=(await call('invoice',15,1000)).rows[0].result
    assert.equal(invoice.remaining_amount,0)
  } finally { await db.close() }
})
