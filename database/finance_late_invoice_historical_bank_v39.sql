begin;

-- Nová faktura může dorazit až po tom, co byl její pohyb na výpisu označen
-- jako historický. Historické doklady z Money zůstávají nedotčené; povolíme
-- pouze zcela jednoznačnou shodu nové e-mailové/API faktury podle měny,
-- přesné částky a přesného variabilního symbolu.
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
  for v_tx in
    select t.* from public.finance_bank_transactions t
    where t.amount<0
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

-- Oprava konkrétní jednoznačné shody BRIMEX: částka, měna, účet i VS souhlasí.
insert into public.finance_payment_matches(
  invoice_id,bank_transaction_id,matched_amount,bank_amount,bank_currency,target_amount,target_currency,
  match_method,confidence,status,confirmed_at,note
)
select i.id,t.id,abs(t.amount),abs(t.amount),t.currency,abs(i.total_amount),i.currency,
  'exact_vs_amount',100,'confirmed',now(),
  'Dopárováno po pozdějším přijetí faktury; přesná shoda částky 23 328 Kč, VS 202601100 a účtu.'
from public.finance_received_invoices i
join public.finance_bank_transactions t
  on t.id=1652 and t.amount=-23328 and t.currency='CZK' and t.variable_symbol='202601100'
where i.id=624 and i.internal_number='FP260589' and i.total_amount=23328 and i.currency='CZK'
on conflict(invoice_id,bank_transaction_id) where invoice_id is not null do update set
  matched_amount=excluded.matched_amount,bank_amount=excluded.bank_amount,bank_currency=excluded.bank_currency,
  target_amount=excluded.target_amount,target_currency=excluded.target_currency,
  match_method='exact_vs_amount',confidence=100,status='confirmed',confirmed_at=now(),note=excluded.note;

select public.finance_refresh_payment_target_v1('invoice',624);

insert into public.finance_invoice_events(invoice_id,event_type,note,metadata)
select 624,'bank_payment_reconciled','Platba 23 328 Kč z 19. 11. 2026 byla spárována podle přesné částky, VS a účtu.',
  jsonb_build_object('bank_transaction_id',1652,'migration','finance_late_invoice_historical_bank_v39')
where not exists(
  select 1 from public.finance_invoice_events
  where invoice_id=624 and event_type='bank_payment_reconciled'
    and metadata->>'migration'='finance_late_invoice_historical_bank_v39'
);

-- FP260379 je pouze částečně uhrazená: 4 793 Kč bylo zaplaceno se správným
-- VS, dalších 20 000 Kč na stejném účtu patří podle VS faktuře FP260371.
-- Starý neexportovaný řádek příkazu na 4 792,46 Kč ale zůstal aktivní a
-- blokoval správné zadání zbývajících 20 000 Kč. Označíme jej jako provedený
-- skutečnou bankovní platbou; ostatních položek příkazu HP-2026-0004 se nedotýkáme.
update public.finance_payment_batch_items bi
set status='processed'
from public.finance_payment_batches b
where bi.id=29 and bi.batch_id=4 and bi.invoice_id=90
  and bi.amount=4792.46 and bi.status='prepared'
  and b.id=bi.batch_id and b.batch_number='HP-2026-0004'
  and b.exported_at is null and b.uploaded_at is null and b.authorized_at is null
  and exists(
    select 1 from public.finance_payment_matches m
    join public.finance_bank_transactions t on t.id=m.bank_transaction_id
    where m.invoice_id=90 and m.status='confirmed' and t.id=1663
      and t.amount=-4793 and t.currency='CZK' and t.variable_symbol='26075849'
  );

select public.finance_refresh_payment_target_v1('invoice',90);

insert into public.finance_invoice_events(invoice_id,event_type,note,metadata)
select 90,'stale_payment_order_reconciled',
  'Neexportovaná položka příkazu 4 792,46 Kč byla uzavřena skutečnou platbou 4 793 Kč. Faktura zůstává částečně uhrazená; zbývá 20 000 Kč.',
  jsonb_build_object('bank_transaction_id',1663,'batch_id',4,'batch_item_id',29,'migration','finance_late_invoice_historical_bank_v39')
where not exists(
  select 1 from public.finance_invoice_events
  where invoice_id=90 and event_type='stale_payment_order_reconciled'
    and metadata->>'migration'='finance_late_invoice_historical_bank_v39'
);

comment on function public.finance_retry_unmatched_bank_v2() is
  'Po příchodu opožděné faktury nebo závazku znovu zkusí bezpečné jednoznačné spárování; u historického výpisu pouze pro novou ne-Money fakturu s přesnou částkou, měnou a VS.';

notify pgrst,'reload schema';
commit;
