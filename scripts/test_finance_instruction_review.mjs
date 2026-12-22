import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

test('finance review saves the reviewed rows and creates liabilities atomically with restricted access', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create function public.security_active_employee() returns boolean language sql as
        $$ select current_setting('fixture.actor') <> 'inactive' $$;
      create function public.finance_can_manage_v1() returns boolean language sql as
        $$ select current_setting('fixture.actor') <> 'operator' $$;
      create table public.finance_payment_instructions_v3 (
        id bigint primary key, status text, is_historical boolean not null default false, total_amount numeric(18,2)
      );
      create table public.finance_payment_instruction_items_v3 (
        id bigint primary key, instruction_id bigint references public.finance_payment_instructions_v3,
        liability_type text, payee_name text, bank_account text, bank_code text, iban text, variable_symbol text,
        due_date date, amount numeric(18,2), updated_at timestamptz not null default now(), liability_id bigint
      );
      create function public.finance_materialize_payment_instruction_v1(p_id bigint, p_history boolean, p_note text)
      returns jsonb language plpgsql as $$
      begin
        if p_history then raise exception 'unexpected history'; end if;
        if p_note = 'test rollback' then raise exception 'test downstream failure'; end if;
        update public.finance_payment_instruction_items_v3 set liability_id = id + 100 where instruction_id=p_id;
        update public.finance_payment_instructions_v3 set status='accepted' where id=p_id;
        return jsonb_build_object('status','accepted','payment_order_created',false);
      end;
      $$;
      insert into public.finance_payment_instructions_v3 values (1,'needs_review',false,32),(2,'historical',true,25);
      insert into public.finance_payment_instruction_items_v3 (id,instruction_id,payee_name,amount,updated_at)
      values (10,1,'První příjemce',12,'2026-12-22 12:00Z'),(11,1,'Druhý příjemce',20,'2026-12-22 12:00Z'),
        (20,2,'Historický příjemce',25,'2026-12-22 12:00Z');
    `)
    await db.exec(await readFile(new URL('../database/finance_review_payment_instruction.sql',import.meta.url), 'utf8'))
    const item = (id, amount) => ({ id, amount, last_seen_at:'2026-12-22T12:00:00Z', liability_type:'vat',
      payee_name:'Finanční úřad', bank_account:'123456789', bank_code:'0710', due_date:'2026-12-28' })
    const call = (id, items, note = '') => db.query(
      'select public.finance_review_payment_instruction($1,$2,$3) as review', [id, JSON.stringify(items), note]
    )
    const patched = [item(10,15),item(11,20)]
    const ownership = (await db.query(`select
      has_table_privilege('authenticated','public.finance_payment_instruction_items_v3','update') as direct_write,
      has_function_privilege('anon','public.finance_review_payment_instruction(bigint,jsonb,text)','execute') as anon_execute`)).rows[0]
    assert.deepEqual(ownership,{direct_write:false,anon_execute:false})
    await db.exec("set role authenticated; set fixture.actor = 'operator';")
    await assert.rejects(call(1,patched), /Přístup odepřen/)
    await db.exec("set fixture.actor = 'inactive';")
    await assert.rejects(call(1,patched), /Přístup odepřen/)
    await db.exec("set fixture.actor = 'finance';")
    await assert.rejects(call(2,[item(20,25)]), /již není ke kontrole/)
    await assert.rejects(call(1,[item(10,15),item(20,25)]), /mezitím změnily/)
    await assert.rejects(call(1,[item(10,15),item(10,20)]), /mezitím změnily/)
    await assert.rejects(call(1,[item(10,15),{...item(11,20),last_seen_at:'2026-12-22T13:00:00Z'}]), /mezitím změnily/)
    await assert.rejects(call(1,patched,'test rollback'), /test downstream failure/)
    await db.exec('reset role;')
    assert.deepEqual((await db.query('select amount, liability_id from public.finance_payment_instruction_items_v3 where id=10')).rows,[{amount:'12.00',liability_id:null}])
    await db.exec('set role authenticated;')
    assert.deepEqual((await call(1,patched)).rows[0].review,{status:'accepted',payment_order_created:false})
    assert.equal((await call(1,patched)).rows[0].review.status,'already_accepted')
    await db.exec('reset role;')
    assert.deepEqual((await db.query('select status,total_amount from public.finance_payment_instructions_v3 where id=1')).rows,[{status:'accepted',total_amount:'35.00'}])
  } finally {
    await db.close()
  }
})
