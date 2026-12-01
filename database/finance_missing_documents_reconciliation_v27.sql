begin;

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
      insert into public.finance_payment_matches(invoice_id,bank_transaction_id,matched_amount,match_method,confidence,status,confirmed_at)
      values(v_invoice_id,v_tx.id,abs(v_tx.amount),
        case when coalesce(regexp_replace(v_tx.variable_symbol,'^0+',''),'')<>''
          and exists(select 1 from public.finance_received_invoices i where i.id=v_invoice_id
            and regexp_replace(coalesce(i.variable_symbol,''),'^0+','')=regexp_replace(coalesce(v_tx.variable_symbol,''),'^0+',''))
          then 'exact_vs_amount' else 'account_amount' end,100,'confirmed',now())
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
      insert into public.finance_payment_matches(liability_id,bank_transaction_id,matched_amount,match_method,confidence,status,confirmed_at)
      values(v_liability_id,v_tx.id,abs(v_tx.amount),
        case when coalesce(regexp_replace(v_tx.variable_symbol,'^0+',''),'')<>''
          and exists(select 1 from public.finance_liabilities l where l.id=v_liability_id
            and regexp_replace(coalesce(l.variable_symbol,''),'^0+','')=regexp_replace(coalesce(v_tx.variable_symbol,''),'^0+',''))
          then 'exact_vs_amount' else 'account_amount' end,100,'confirmed',now())
      on conflict(liability_id,bank_transaction_id) where liability_id is not null do nothing;
      perform public.finance_refresh_payment_target_v1('liability',v_liability_id);
      update public.finance_bank_transactions set resolution_type=null,resolution_note=null,resolved_at=null,resolved_by=null where id=v_tx.id;
      v_liability_matches:=v_liability_matches+1;
    end if;
  end loop;
  return jsonb_build_object('invoice_matches',v_invoice_matches,'liability_matches',v_liability_matches);
end;
$$;

create or replace view public.finance_bank_transaction_overview_v2
with (security_invoker=true) as
select v.*,t.resolution_type,t.resolution_note,t.resolved_at,t.resolved_by,
  case
    when v.match_state in ('matched','income') then v.match_state
    when t.resolution_type='missing_document' then 'waiting_document'
    when t.resolution_type is not null then 'resolved'
    else v.match_state
  end as workflow_state,
  case t.resolution_type
    when 'own_transfer' then 'Vlastní převod'
    when 'bank_fee' then 'Bankovní poplatek'
    when 'card_settlement' then 'Souhrnná karetní platba'
    when 'cash_operation' then 'Hotovostní operace'
    when 'missing_document' then 'Chybí faktura nebo doklad'
    when 'other' then 'Jiné ruční vyřešení'
    else null end as resolution_label,
  greatest(current_date-v.booked_on,0) as age_days,
  case when t.imported_at>=coalesce((select s.bank_ai_cutover_at from public.finance_ai_settings_v2 s where s.id=true),'infinity'::timestamptz)
    then 'current' else 'history' end as work_queue_scope,
  (
    v.amount<0 and v.match_state in ('review','partial_review')
    and coalesce(t.resolution_type,'missing_document')='missing_document'
    and lower(concat_ws(' ',v.counterparty_name,v.message)) !~ '(bankovn[ií] poplatek|poplatek za vedeni|vlastni prevod|převod mezi vlastními)'
  ) as missing_document_candidate
from public.finance_bank_transaction_overview_v1 v
join public.finance_bank_transactions t on t.id=v.id;

revoke all on function public.finance_retry_unmatched_bank_v2() from public,anon;
grant execute on function public.finance_retry_unmatched_bank_v2() to authenticated,service_role;
grant select on public.finance_bank_transaction_overview_v2 to authenticated;
comment on function public.finance_retry_unmatched_bank_v2() is
  'Po příchodu opožděné faktury nebo závazku znovu zkusí bezpečné jednoznačné spárování; u historického výpisu pouze pro novou ne-Money fakturu s přesnou částkou, měnou a VS.';

notify pgrst,'reload schema';
commit;
