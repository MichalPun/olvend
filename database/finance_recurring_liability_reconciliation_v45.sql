begin;

-- Pokud automatický import nejprve najde již účetně uhrazenou Money fakturu,
-- ale pro stejnou platbu existuje právě jedna aktivní položka příkazu k
-- pravidelnému závazku, patří bankovní důkaz závazku, nikoli původní faktuře.
create or replace function public.finance_redirect_invoice_match_to_ordered_liability_v1()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_tx public.finance_bank_transactions%rowtype;
  v_count integer;
  v_liability_id bigint;
begin
  if new.invoice_id is null
     or new.status<>'confirmed'
     or new.match_method not in ('exact_vs','exact_vs_amount','account_amount') then
    return new;
  end if;

  if not exists (
    select 1
    from public.finance_received_invoices i
    where i.id=new.invoice_id
      and i.source_provider='money_s3'
      and coalesce(i.money_remaining_amount,0)=0
  ) then
    return new;
  end if;

  select * into v_tx
  from public.finance_bank_transactions
  where id=new.bank_transaction_id;

  if not found or v_tx.amount>=0 then return new; end if;

  select count(*),min(bi.liability_id)
    into v_count,v_liability_id
  from public.finance_payment_batch_items bi
  join public.finance_payment_batches b on b.id=bi.batch_id
  join public.finance_liabilities l on l.id=bi.liability_id
  where bi.liability_id is not null
    and bi.status not in ('processed','rejected','cancelled')
    and b.status<>'cancelled'
    and l.payment_status not in ('paid','overpaid','cancelled')
    and abs(bi.amount-abs(v_tx.amount))<.01
    and b.created_at::date<=v_tx.booked_on+7
    and (
      (
        coalesce(regexp_replace(bi.variable_symbol,'^0+',''),'')<>''
        and regexp_replace(coalesce(bi.variable_symbol,''),'^0+','')=
            regexp_replace(coalesce(v_tx.variable_symbol,''),'^0+','')
      )
      or (
        regexp_replace(coalesce(bi.creditor_account,''),'[^0-9]','','g')<>''
        and regexp_replace(coalesce(bi.creditor_account,''),'[^0-9]','','g')=
            regexp_replace(coalesce(v_tx.counterparty_account,''),'[^0-9]','','g')
        and coalesce(bi.creditor_bank_code,'')=coalesce(v_tx.counterparty_bank_code,'')
      )
    );

  if v_count=1 then
    new.liability_id:=v_liability_id;
    new.invoice_id:=null;
    new.match_method:='batch_reference';
    new.confidence:=100;
    new.note:=concat_ws(' · ',nullif(new.note,''),
      'Automaticky přesměrováno z účetně uhrazené rámcové faktury na jediný odpovídající závazek v platebním příkazu.');
  end if;

  return new;
end;
$$;

drop trigger if exists finance_payment_matches_redirect_ordered_liability on public.finance_payment_matches;
create trigger finance_payment_matches_redirect_ordered_liability
before insert or update of invoice_id,liability_id,bank_transaction_id,matched_amount,status
on public.finance_payment_matches
for each row execute function public.finance_redirect_invoice_match_to_ordered_liability_v1();

-- Opakované závazky mají často stejný účet, VS i částku. Pokud je bankovní
-- pohyb dosud volný, přiřadíme ho nejstaršímu splatnému závazku. U platby bez
-- VS požadujeme právě jediného kandidáta; tím se zabrání záměně mezd či půjček.
create or replace function public.finance_reconcile_recurring_liabilities_v1(
  p_import_sha256 text default null
)
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_tx record;
  v_liability_id bigint;
  v_match_method text;
  v_candidate_count integer;
  v_matched integer:=0;
begin
  for v_tx in
    select t.*
    from public.finance_bank_transactions t
    where t.amount<0
      and (p_import_sha256 is null or t.raw_payload->>'import_sha256'=p_import_sha256)
      and not exists (
        select 1 from public.finance_payment_matches m
        where m.bank_transaction_id=t.id and m.status='confirmed'
      )
    order by t.booked_on,t.id
  loop
    v_liability_id:=null;
    v_match_method:=null;
    v_candidate_count:=0;

    with candidates as (
      select
        l.id,
        l.due_date,
        case
          when regexp_replace(coalesce(l.bank_account,''),'[^0-9]','','g')<>''
           and regexp_replace(coalesce(l.bank_account,''),'[^0-9]','','g')=
               regexp_replace(coalesce(v_tx.counterparty_account,''),'[^0-9]','','g')
           and coalesce(l.bank_code,'')=coalesce(v_tx.counterparty_bank_code,'')
           and coalesce(regexp_replace(l.variable_symbol,'^0+',''),'')<>''
           and regexp_replace(coalesce(l.variable_symbol,''),'^0+','')=
               regexp_replace(coalesce(v_tx.variable_symbol,''),'^0+','')
          then true else false
        end as full_reference,
        case
          when coalesce(regexp_replace(l.variable_symbol,'^0+',''),'')<>''
            then 'exact_vs_amount'
          else 'account_amount'
        end as match_method
      from public.finance_liabilities l
      where l.payment_status not in ('paid','overpaid','cancelled')
        and coalesce(l.due_date,l.issue_date,l.accounting_date)<=v_tx.booked_on+7
        and coalesce(l.due_date,l.issue_date,l.accounting_date)>=v_tx.booked_on-365
        and abs(
          greatest(
            l.actual_remaining_amount-coalesce((
              select sum(m.matched_amount)
              from public.finance_payment_matches m
              where m.liability_id=l.id and m.status='confirmed'
            ),0),0
          )-abs(v_tx.amount)
        )<.01
        and regexp_replace(coalesce(l.bank_account,''),'[^0-9]','','g')<>''
        and regexp_replace(coalesce(l.bank_account,''),'[^0-9]','','g')=
            regexp_replace(coalesce(v_tx.counterparty_account,''),'[^0-9]','','g')
        and coalesce(l.bank_code,'')=coalesce(v_tx.counterparty_bank_code,'')
        and (
          coalesce(regexp_replace(l.variable_symbol,'^0+',''),'')=''
          or regexp_replace(coalesce(l.variable_symbol,''),'^0+','')=
             regexp_replace(coalesce(v_tx.variable_symbol,''),'^0+','')
        )
    ), counted as (
      select c.*,count(*) over() candidate_count
      from candidates c
    )
    select id,match_method,candidate_count
      into v_liability_id,v_match_method,v_candidate_count
    from counted
    where full_reference or candidate_count=1
    order by due_date,id
    limit 1;

    if v_liability_id is not null then
      insert into public.finance_payment_matches(
        liability_id,bank_transaction_id,matched_amount,match_method,confidence,status,
        confirmed_at,note,bank_amount,bank_currency,target_amount,target_currency
      )
      select
        v_liability_id,v_tx.id,abs(v_tx.amount),v_match_method,
        case when v_match_method='exact_vs_amount' then 100 else 97 end,
        'confirmed',now(),
        'Automaticky spárováno s nejstarším splatným opakovaným závazkem při celkové revizi závazků.',
        abs(v_tx.amount),upper(v_tx.currency),abs(v_tx.amount),upper(l.currency)
      from public.finance_liabilities l where l.id=v_liability_id
      on conflict(liability_id,bank_transaction_id) where liability_id is not null do update set
        matched_amount=excluded.matched_amount,
        match_method=excluded.match_method,
        confidence=excluded.confidence,
        status='confirmed',
        confirmed_at=coalesce(public.finance_payment_matches.confirmed_at,now()),
        note=excluded.note;

      perform public.finance_refresh_payment_target_v1('liability',v_liability_id);
      update public.finance_payment_batch_items bi
      set status='processed'
      where bi.liability_id=v_liability_id
        and bi.status not in ('processed','rejected','cancelled')
        and abs(bi.amount-abs(v_tx.amount))<.01;
      update public.finance_bank_transactions
      set resolution_type=null,resolution_note=null,resolved_at=null,resolved_by=null
      where id=v_tx.id;
      v_matched:=v_matched+1;
    end if;
  end loop;

  update public.finance_payment_batches b
  set status='processed'
  where b.status not in ('processed','cancelled')
    and exists(select 1 from public.finance_payment_batch_items bi where bi.batch_id=b.id)
    and not exists(
      select 1 from public.finance_payment_batch_items bi
      where bi.batch_id=b.id and bi.status not in ('processed','rejected','cancelled')
    );

  return jsonb_build_object('matched',v_matched,'import_sha256',p_import_sha256);
end;
$$;

revoke all on function public.finance_reconcile_recurring_liabilities_v1(text) from public,anon;
grant execute on function public.finance_reconcile_recurring_liabilities_v1(text) to authenticated,service_role;

create or replace function public.finance_reconcile_recurring_liabilities_after_import_v1()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $$
begin
  perform public.finance_reconcile_recurring_liabilities_v1(new.import_sha256);
  return new;
end;
$$;

drop trigger if exists finance_bank_import_reconcile_recurring_liabilities on public.finance_bank_imports;
create trigger finance_bank_import_reconcile_recurring_liabilities
after insert or update of updated_at on public.finance_bank_imports
for each row execute function public.finance_reconcile_recurring_liabilities_after_import_v1();

-- Money znovu nesmí otevřít závazek, který již potvrzuje banka.
create or replace function public.finance_preserve_liability_bank_settlement_v1()
returns trigger
language plpgsql
set search_path=public,pg_temp
as $$
begin
  if new.payment_status<>'cancelled' and coalesce(new.bank_confirmed_amount,0)>0 then
    new.payment_status:=case
      when new.bank_confirmed_amount>=new.actual_remaining_amount-.01 then 'paid'
      else 'partially_paid'
    end;
  end if;
  return new;
end;
$$;

drop trigger if exists finance_liabilities_preserve_bank_settlement on public.finance_liabilities;
create trigger finance_liabilities_preserve_bank_settlement
before insert or update of actual_remaining_amount,bank_confirmed_amount,payment_status
on public.finance_liabilities
for each row execute function public.finance_preserve_liability_bank_settlement_v1();

-- LUMO: platba 25. 11. byla kvůli společnému VS omylem připojena k rámcové
-- faktuře FP260191. Aktivní příkaz jednoznačně dokládá závazek ZA26109.
do $$
declare
  v_invoice_id bigint;
  v_liability_id bigint;
begin
  select id into v_invoice_id
  from public.finance_received_invoices
  where internal_number='FP260191';

  select id into v_liability_id
  from public.finance_liabilities
  where internal_number='ZA26109';

  update public.finance_payment_matches m
  set invoice_id=null,
      liability_id=v_liability_id,
      match_method='batch_reference',
      confidence=100,
      target_amount=m.matched_amount,
      target_currency='CZK',
      note='Opraveno při celkové revizi: platba 25. 11. 2026 patří splátce LUMO ZA26109, nikoli rámcové faktuře FP260191.'
  where m.bank_transaction_id=1820
    and m.invoice_id=v_invoice_id
    and not exists(
      select 1 from public.finance_payment_matches x
      where x.bank_transaction_id=m.bank_transaction_id
        and x.liability_id=v_liability_id
        and x.id<>m.id
    );

  if v_invoice_id is not null then
    perform public.finance_refresh_payment_target_v1('invoice',v_invoice_id);
  end if;
  if v_liability_id is not null then
    perform public.finance_refresh_payment_target_v1('liability',v_liability_id);
    update public.finance_payment_batch_items
    set status='processed'
    where liability_id=v_liability_id
      and status not in ('processed','rejected','cancelled')
      and abs(amount-10615)<.01;
  end if;
end;
$$;

-- Zpětná revize všech historických výpisů. Funkce opraví jen přísné shody
-- účtu, banky, částky a (je-li uveden) VS; sporné případy ponechá otevřené.
do $$
declare
  v_import record;
begin
  for v_import in
    select t.raw_payload->>'import_sha256' import_sha256,min(t.booked_on) first_booked_on
    from public.finance_bank_transactions t
    where coalesce(t.raw_payload->>'import_sha256','') ~ '^[0-9a-f]{64}$'
    group by t.raw_payload->>'import_sha256'
    order by min(t.booked_on),t.raw_payload->>'import_sha256'
  loop
    perform public.finance_reconcile_recurring_liabilities_v1(v_import.import_sha256);
  end loop;
end;
$$;

update public.finance_payment_batches b
set status='processed'
where b.status not in ('processed','cancelled')
  and exists(select 1 from public.finance_payment_batch_items bi where bi.batch_id=b.id)
  and not exists(
    select 1 from public.finance_payment_batch_items bi
    where bi.batch_id=b.id and bi.status not in ('processed','rejected','cancelled')
  );

comment on function public.finance_reconcile_recurring_liabilities_v1(text) is
  'Bezpečně páruje volné odchozí bankovní pohyby s nejstarším splatným opakovaným závazkem podle účtu, banky, částky a VS.';

notify pgrst,'reload schema';
commit;
