import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

test('trvalá platba se páruje s jedinou fakturou za stejný měsíc a nepřebírá starý pohyb', async () => {
  const db=new PGlite()
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.finance_bank_transactions(
        id bigint primary key, provider text default 'rb', account_id text default '11', counterparty_account text default '22',
        counterparty_bank_code text default '2700', variable_symbol text default '33', currency text default 'CZK',
        amount numeric default -100, booked_on date, raw_payload jsonb default '{}', imported_at timestamptz default now(),
        resolution_type text, resolution_note text, resolved_at timestamptz, resolved_by uuid
      );
      create table public.finance_received_invoices(
        id bigint primary key, supplier_company_id text default '87654321', currency text default 'CZK', bank_account text default '22',
        bank_code text default '2700', variable_symbol text default '33', due_date date, issue_date date, total_amount numeric default 100,
        payment_status text default 'unpaid', source_provider text default 'email', operational_remaining_amount numeric default 100,
        money_remaining_amount numeric, paid_at date, created_at timestamptz default now()
      );
      create table public.finance_liabilities(
        id bigint primary key, payment_status text, currency text, actual_remaining_amount numeric,
        bank_confirmed_amount numeric, variable_symbol text, bank_account text
      );
      create table public.finance_payment_matches(
        id bigint generated always as identity, bank_transaction_id bigint, invoice_id bigint, liability_id bigint, matched_amount numeric,
        bank_amount numeric, bank_currency text, target_amount numeric, target_currency text, match_method text, status text,
        confidence int, confirmed_at timestamptz, note text
      );
      create unique index on public.finance_payment_matches(invoice_id,bank_transaction_id) where invoice_id is not null;
      create unique index on public.finance_payment_matches(liability_id,bank_transaction_id) where liability_id is not null;
      create table public.finance_bank_imports(import_sha256 text primary key, updated_at timestamptz default now());
      create table public.finance_ai_settings_v2(id boolean primary key,bank_ai_cutover_at timestamptz);
      insert into public.finance_ai_settings_v2 values (true,'2026-01-01');
      create function public.finance_can_manage_v1() returns boolean language sql as $$ select true $$;
      create function public.finance_digits_v1(text,int) returns text language sql as $$ select $1 $$;
      create function public.finance_refresh_payment_target_v1(p_kind text,p_id bigint) returns void language sql as $$
        update public.finance_received_invoices set payment_status='paid',operational_remaining_amount=0 where id=p_id and p_kind='invoice'
      $$;
    `)
    await db.exec(await readFile(new URL('../database/finance_standing_invoice_monthly.sql',import.meta.url), 'utf8'))
    await db.exec(`
      insert into public.finance_standing_invoice_rules
      (name,provider,payer_account,payee_account,payee_bank_code,variable_symbol,supplier_company_id,currency,expected_amount,starts_on)
      values ('Dohoda A','rb','11','22','2700','33','87654321','CZK',100,'2027-01-01');
      insert into public.finance_received_invoices (id,due_date,issue_date) values
        (1,'2027-01-15','2027-01-01'), (3,'2027-03-15','2027-03-01'), (4,'2027-03-15','2027-03-01'),
        (5,'2027-04-15','2027-04-01'), (6,'2027-05-15','2027-05-01'), (7,'2027-06-15','2027-06-01');
      insert into public.finance_bank_transactions (id,booked_on,raw_payload) values
        (90,'2026-05-15','{}'), (10,'2027-01-15','{"import_sha256":"jan"}'), (20,'2027-02-15','{}'),
        (30,'2027-03-15','{}'), (60,'2027-05-15','{}'), (61,'2027-05-17','{}');
      insert into public.finance_bank_transactions (id,booked_on,amount) values (50,'2027-04-15',-110);
      insert into public.finance_payment_matches (bank_transaction_id,invoice_id,matched_amount,match_method,status)
        values (90,1,100,'exact_vs_amount','confirmed'), (50,5,100,'exact_vs','confirmed'), (20,1,100,'account_amount','confirmed');
    `)
    const matches=async()=>(await db.query('select bank_transaction_id,invoice_id,match_method from public.finance_payment_matches order by bank_transaction_id')).rows
    assert.deepEqual(await matches(),[])
    await db.exec("insert into public.finance_bank_imports(import_sha256) values ('jan')")
    assert.deepEqual(await matches(),[{bank_transaction_id:10,invoice_id:1,match_method:'monthly_invoice'}])
    await db.exec("insert into public.finance_received_invoices (id,due_date,issue_date) values (2,'2027-02-15','2027-02-01')")
    const retry=await db.query('select public.finance_retry_unmatched_bank_v2() as result')
    assert.equal(retry.rows[0].result.invoice_matches,1)
    assert.deepEqual((await matches()).map(row=>[row.bank_transaction_id,row.invoice_id]),[[10,1],[20,2]])
    const repeated=await db.query('select public.finance_retry_unmatched_bank_v2() as result')
    assert.equal(repeated.rows[0].result.invoice_matches,0)
    assert.equal((await db.query("select has_function_privilege('authenticated','public.finance_reconcile_standing_invoice_months(text)','execute') as allowed")).rows[0].allowed,false)
  } finally { await db.close() }
})
