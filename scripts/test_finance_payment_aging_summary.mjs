import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { agingCount, agingTotal } from '../finance-aging-core.mjs'

test('přehled odděluje zůstatky, příkazy, měny a financování strojů', async () => {
  const db=new PGlite()
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create function public.security_active_employee() returns boolean language sql as
        $$ select current_setting('fixture.role') <> 'inactive' $$;
      create function public.finance_can_manage_v1() returns boolean language sql as
        $$ select current_setting('fixture.role') = 'finance' $$;
      create table public.finance_bank_transactions(booked_on date,amount numeric);
      insert into public.finance_bank_transactions values
        ((now() at time zone 'Europe/Prague')::date-2,-123), ((now() at time zone 'Europe/Prague')::date,300);
      create table public.finance_liabilities(id bigint,description text,historical_only boolean);
      insert into public.finance_liabilities values (2,'Splátka automaty',false),(3,'Splátka vozidla',false),(7,'Splátka stroje',true);
      create table public.finance_payment_candidates_v1(
        target_type text,target_id bigint,reference text,payee_name text,due_date date,currency text,
        actual_remaining_amount numeric,active_ordered_amount numeric
      );
      insert into public.finance_payment_candidates_v1 values
        ('invoice',1,'FP1','Dodavatel',(now() at time zone 'Europe/Prague')::date-1,'CZK',150,50),
        ('liability',2,'ZA2','Výrobce',(now() at time zone 'Europe/Prague')::date-10,'CZK',200,300),
        ('liability',3,'ZA3','Leasing',(now() at time zone 'Europe/Prague')::date-1,'CZK',50,0),
        ('invoice',4,'FP4','Dodavatel',(now() at time zone 'Europe/Prague')::date,'CZK',400,0),
        ('invoice',5,'FP5','Dodavatel',(now() at time zone 'Europe/Prague')::date-1,'EUR',10,0),
        ('invoice',6,'FP6','Dodavatel',(now() at time zone 'Europe/Prague')::date-1,'CZK',0,0),
        ('liability',7,'ZA7','Historie',(now() at time zone 'Europe/Prague')::date-1,'CZK',999,0);
      grant select on public.finance_bank_transactions,public.finance_liabilities,public.finance_payment_candidates_v1 to authenticated;
    `)
    await db.exec(await readFile(new URL('../database/finance_payment_aging_summary.sql',import.meta.url),'utf8'))
    await db.exec("set role authenticated; set fixture.role='finance'")
    const read=async()=> (await db.query('select public.finance_payment_aging_summary() as summary')).rows[0].summary
    const {totals,machine_items,as_of,last_bank_date}=await read()
    const currencies=totals.filter(item=>item.scope==='all')
    const czk=currencies.find(row=>row.currency==='CZK')
    assert.deepEqual(czk,{scope:'all',currency:'CZK',open_count:4,open_amount:800,overdue_count:3,overdue_amount:400,
      overdue_in_order:250,overdue_without_order:150,due_soon_count:1,due_soon_amount:400})
    assert.equal(agingCount(currencies,'overdue_count'),4)
    assert.equal(agingTotal(currencies,'overdue_amount',(value,currency)=>value+' '+currency),'400 CZK + 10 EUR')
    assert.deepEqual(machine_items.map(({reference,amount,in_order})=>({reference,amount,in_order})),[{reference:'ZA2',amount:200,in_order:200}])
    assert.equal(new Date(as_of)-new Date(last_bank_date),2*86400000)
    await db.exec("set fixture.role='operator'")
    assert.equal(await read(),null)
    await db.exec("set fixture.role='inactive'")
    assert.equal(await read(),null)
    await db.exec('set role anon')
    await assert.rejects(read(),/permission denied/)
  } finally { await db.close() }
})
