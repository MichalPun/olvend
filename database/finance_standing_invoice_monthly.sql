begin;

create table if not exists public.finance_standing_invoice_rules (
  id bigint generated always as identity primary key,
  name text not null,
  provider text not null,
  payer_account text not null,
  payee_account text not null,
  payee_bank_code text not null,
  variable_symbol text not null,
  supplier_company_id text not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  expected_amount numeric(18,2) not null check (expected_amount > 0),
  starts_on date not null,
  active boolean not null default true,
  unique (provider,payer_account,payee_account,payee_bank_code,variable_symbol,currency)
);

alter table public.finance_standing_invoice_rules enable row level security;
revoke all on public.finance_standing_invoice_rules from public, anon, authenticated;

create or replace function public.finance_standing_invoice_rule_id(p_bank bigint)
returns bigint language sql stable set search_path=public,pg_temp as $$
  select rule.id
  from public.finance_bank_transactions bank
  join public.finance_standing_invoice_rules rule on rule.active and rule.provider=bank.provider
    and rule.payer_account=ltrim(bank.account_id,'0') and rule.payee_account=ltrim(bank.counterparty_account,'0')
    and rule.payee_bank_code=bank.counterparty_bank_code
    and rule.variable_symbol=ltrim(bank.variable_symbol,'0') and rule.currency=bank.currency
  where bank.id=p_bank and bank.amount<0;
$$;

alter table public.finance_payment_matches
  drop constraint if exists finance_payment_matches_match_method_check;
alter table public.finance_payment_matches
  add constraint finance_payment_matches_match_method_check
  check (match_method in ('exact_vs','exact_vs_amount','account_amount','money_date_amount','batch_reference','manual','monthly_invoice'));

create or replace function public.finance_guard_standing_invoice_match()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if new.status='confirmed' and new.match_method not in ('manual','monthly_invoice')
     and public.finance_standing_invoice_rule_id(new.bank_transaction_id) is not null then
    -- This transfer belongs to the monthly rule, even if a generic matcher sees an exact VS.
    return null;
  end if;
  return new;
end;
$$;

drop trigger if exists finance_standing_invoice_match_guard on public.finance_payment_matches;
create trigger finance_standing_invoice_match_guard
before insert or update of status,match_method,bank_transaction_id,invoice_id,liability_id on public.finance_payment_matches
for each row execute function public.finance_guard_standing_invoice_match();

create or replace function public.finance_reconcile_standing_invoice_months(p_import_sha256 text default null)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare
  rule public.finance_standing_invoice_rules%rowtype;
  bank public.finance_bank_transactions%rowtype;
  invoice public.finance_received_invoices%rowtype;
  v_month date;
  v_invoice_id bigint;
  v_matched integer:=0;
begin
  for rule in select * from public.finance_standing_invoice_rules where active order by id for update loop
    for bank in
      select t.* from public.finance_bank_transactions t
      where public.finance_standing_invoice_rule_id(t.id)=rule.id and t.booked_on>=rule.starts_on
        and t.amount=-rule.expected_amount
        and (p_import_sha256 is null or t.raw_payload->>'import_sha256'=p_import_sha256
          or t.raw_payload->>'last_seen_import_sha256'=p_import_sha256)
        and (t.resolution_type is null or t.resolution_type='missing_document')
        and not exists (select 1 from public.finance_payment_matches m where m.bank_transaction_id=t.id and m.status='confirmed')
      order by t.booked_on,t.id for update of t skip locked
    loop
      v_month:=date_trunc('month',bank.booked_on)::date;
      if (select count(*) from public.finance_bank_transactions t
          where t.booked_on>=v_month and t.booked_on<v_month+interval '1 month'
            and public.finance_standing_invoice_rule_id(t.id)=rule.id)<>1 then
        continue;
      end if;
      select case when count(*)=1 then min(i.id) end into v_invoice_id
      from public.finance_received_invoices i
      where i.supplier_company_id=rule.supplier_company_id and i.currency=rule.currency
        and ltrim(i.bank_account,'0')=rule.payee_account and i.bank_code=rule.payee_bank_code
        and i.due_date>=v_month and i.due_date<v_month+interval '1 month'
        and i.issue_date<=i.due_date
        and i.total_amount=rule.expected_amount
        and i.payment_status not in ('cancelled','overpaid');
      if v_invoice_id is null then continue; end if;
      select * into invoice from public.finance_received_invoices where id=v_invoice_id for update;
      if not found or invoice.payment_status in ('cancelled','overpaid')
        or invoice.supplier_company_id is distinct from rule.supplier_company_id
        or invoice.currency is distinct from rule.currency or invoice.total_amount is distinct from rule.expected_amount
        or ltrim(invoice.bank_account,'0') is distinct from rule.payee_account or invoice.bank_code is distinct from rule.payee_bank_code
        or invoice.due_date is null or invoice.due_date<v_month or invoice.due_date>=v_month+interval '1 month'
        or invoice.issue_date is null or invoice.issue_date>invoice.due_date
        or not coalesce(invoice.operational_remaining_amount=rule.expected_amount
          or (invoice.source_provider='money_s3' and invoice.money_remaining_amount=0 and invoice.paid_at::date=bank.booked_on),false)
        or exists (select 1 from public.finance_payment_matches m where m.status='confirmed'
          and (m.bank_transaction_id=bank.id or m.invoice_id=invoice.id)) then
        continue;
      end if;
      insert into public.finance_payment_matches (
        invoice_id,bank_transaction_id,matched_amount,bank_amount,bank_currency,target_amount,target_currency,
        match_method,confidence,status,confirmed_at,note
      ) values (
        invoice.id,bank.id,rule.expected_amount,rule.expected_amount,bank.currency,rule.expected_amount,invoice.currency,
        'monthly_invoice',100,'confirmed',now(),
        rule.name||' · trvalá platba a faktura splatná ve stejném měsíci '||to_char(v_month,'YYYY-MM')
      ) on conflict do nothing;
      if found then
        perform public.finance_refresh_payment_target_v1('invoice',invoice.id);
        update public.finance_bank_transactions set resolution_type=null,resolution_note=null,resolved_at=null,resolved_by=null
        where id=bank.id;
        v_matched:=v_matched+1;
      end if;
    end loop;
  end loop;
  return v_matched;
end;
$$;

create or replace function public.finance_standing_invoice_after_bank_import()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  perform public.finance_reconcile_standing_invoice_months(new.import_sha256);
  return new;
end;
$$;

drop trigger if exists finance_bank_import_standing_invoices on public.finance_bank_imports;
create trigger finance_bank_import_standing_invoices
after insert or update of updated_at on public.finance_bank_imports
for each row execute function public.finance_standing_invoice_after_bank_import();

revoke all on function public.finance_standing_invoice_rule_id(bigint),
  public.finance_guard_standing_invoice_match(), public.finance_reconcile_standing_invoice_months(text),
  public.finance_standing_invoice_after_bank_import() from public, anon, authenticated, service_role;

create or replace function public.finance_retry_unmatched_bank_v2()
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_tx record;
  v_invoice_id bigint;
  v_liability_id bigint;
  v_count integer;
  v_historical_exception boolean;
  v_invoice_matches integer:=0;
  v_liability_matches integer:=0;
begin
  if not public.finance_can_manage_v1() then raise exception 'Přístup odepřen.' using errcode='42501'; end if;
  v_invoice_matches:=public.finance_reconcile_standing_invoice_months();
  for v_tx in
    select t.* from public.finance_bank_transactions t
    where t.amount<0
      and public.finance_standing_invoice_rule_id(t.id) is null
      and not exists(select 1 from public.finance_payment_matches m where m.bank_transaction_id=t.id and m.status='confirmed')
      and (
        t.imported_at>=coalesce((select bank_ai_cutover_at from public.finance_ai_settings_v2 where id=true),'infinity'::timestamptz)
        or exists(
          select 1 from public.finance_received_invoices i
          where i.source_provider<>'money_s3'
            and i.created_at>=coalesce((select bank_ai_cutover_at from public.finance_ai_settings_v2 where id=true),'infinity'::timestamptz)
            and i.payment_status not in ('paid','overpaid','cancelled')
            and upper(i.currency)=upper(t.currency)
            and abs(abs(i.total_amount)-abs(t.amount))<.02
            and coalesce(regexp_replace(i.variable_symbol,'^0+',''),'')<>''
            and regexp_replace(coalesce(i.variable_symbol,''),'^0+','')=regexp_replace(coalesce(t.variable_symbol,''),'^0+','')
        )
      )
    order by t.booked_on,t.id
  loop
    v_invoice_id:=null;v_liability_id:=null;
    v_historical_exception:=v_tx.imported_at<coalesce(
      (select bank_ai_cutover_at from public.finance_ai_settings_v2 where id=true),
      'infinity'::timestamptz
    );
    select count(*),min(i.id) into v_count,v_invoice_id
    from public.finance_received_invoices i
    where i.payment_status not in ('paid','overpaid','cancelled')
      and upper(i.currency)=upper(v_tx.currency)
      and abs(abs(i.total_amount)-abs(v_tx.amount))<.02
      and (
        (coalesce(regexp_replace(i.variable_symbol,'^0+',''),'')<>''
          and regexp_replace(coalesce(i.variable_symbol,''),'^0+','')=regexp_replace(coalesce(v_tx.variable_symbol,''),'^0+',''))
        or
        (coalesce(public.finance_digits_v1(i.bank_account,30),'')<>''
          and right(public.finance_digits_v1(i.bank_account,30),10)=right(public.finance_digits_v1(v_tx.counterparty_account,30),10))
      );
    if v_count=1 then
      insert into public.finance_payment_matches(invoice_id,bank_transaction_id,matched_amount,match_method,confidence,status,confirmed_at,note)
      values(v_invoice_id,v_tx.id,abs(v_tx.amount),
        case when coalesce(regexp_replace(v_tx.variable_symbol,'^0+',''),'')<>''
          and exists(select 1 from public.finance_received_invoices i where i.id=v_invoice_id
            and regexp_replace(coalesce(i.variable_symbol,''),'^0+','')=regexp_replace(coalesce(v_tx.variable_symbol,''),'^0+',''))
          then 'exact_vs_amount' else 'account_amount' end,100,'confirmed',now(),
        'Automaticky spárováno po pozdějším přijetí dokladu; přesná měna, částka a reference.')
      on conflict(invoice_id,bank_transaction_id) where invoice_id is not null do nothing;
      perform public.finance_refresh_payment_target_v1('invoice',v_invoice_id);
      update public.finance_bank_transactions set resolution_type=null,resolution_note=null,resolved_at=null,resolved_by=null where id=v_tx.id;
      v_invoice_matches:=v_invoice_matches+1;
      continue;
    end if;

    -- Historický pohyb jsme znovu otevřeli jen kvůli přesné nové faktuře.
    -- Pokud faktura nebyla jednoznačná, nesmí se pohyb omylem přiřadit závazku.
    if v_historical_exception then continue; end if;

    select count(*),min(l.id) into v_count,v_liability_id
    from public.finance_liabilities l
    where l.payment_status not in ('paid','overpaid','cancelled')
      and upper(l.currency)=upper(v_tx.currency)
      and abs(greatest(l.actual_remaining_amount-l.bank_confirmed_amount,0)-abs(v_tx.amount))<.02
      and (
        (coalesce(regexp_replace(l.variable_symbol,'^0+',''),'')<>''
          and regexp_replace(coalesce(l.variable_symbol,''),'^0+','')=regexp_replace(coalesce(v_tx.variable_symbol,''),'^0+',''))
        or
        (coalesce(public.finance_digits_v1(l.bank_account,30),'')<>''
          and right(public.finance_digits_v1(l.bank_account,30),10)=right(public.finance_digits_v1(v_tx.counterparty_account,30),10))
      );
    if v_count=1 then
      insert into public.finance_payment_matches(liability_id,bank_transaction_id,matched_amount,match_method,confidence,status,confirmed_at,note)
      values(v_liability_id,v_tx.id,abs(v_tx.amount),
        case when coalesce(regexp_replace(v_tx.variable_symbol,'^0+',''),'')<>''
          and exists(select 1 from public.finance_liabilities l where l.id=v_liability_id
            and regexp_replace(coalesce(l.variable_symbol,''),'^0+','')=regexp_replace(coalesce(v_tx.variable_symbol,''),'^0+',''))
          then 'exact_vs_amount' else 'account_amount' end,100,'confirmed',now(),
        'Automaticky spárováno po pozdějším přijetí podkladu.')
      on conflict(liability_id,bank_transaction_id) where liability_id is not null do nothing;
      perform public.finance_refresh_payment_target_v1('liability',v_liability_id);
      update public.finance_bank_transactions set resolution_type=null,resolution_note=null,resolved_at=null,resolved_by=null where id=v_tx.id;
      v_liability_matches:=v_liability_matches+1;
    end if;
  end loop;
  return jsonb_build_object('invoice_matches',v_invoice_matches,'liability_matches',v_liability_matches);
end;
$$;

create or replace function public.finance_auto_match_paid_money_v3()
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare v record; v_count integer:=0;
begin
  if not (session_user in ('postgres','service_role') or public.finance_can_manage_v1()) then
    raise exception 'Přístup odepřen.' using errcode='42501';
  end if;
  for v in
    select c.bank_transaction_id,min(c.invoice_id) invoice_id
    from public.finance_paid_invoice_reconciliation_candidates_v3 c
    where c.direct_reference and public.finance_standing_invoice_rule_id(c.bank_transaction_id) is null
    group by c.bank_transaction_id
    having count(*)=1
  loop
    perform public.finance_match_paid_money_invoice_v3(v.bank_transaction_id,v.invoice_id,null,'Automaticky: jednoznačné číslo dokladu ve zprávě banky.');
    v_count:=v_count+1;
  end loop;
  return jsonb_build_object('matched',v_count);
end;
$$;

commit;
