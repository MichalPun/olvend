begin;

-- Keep a confirmed settlement separate from bank evidence and source balances.
create or replace function public.finance_preserve_liability_bank_settlement_v1()
returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
  if new.payment_status='cancelled' then
    return new;
  end if;

  if new.source_provider='money_s3'
    and (new.source_payload->'operator_payment_confirmation') @> jsonb_build_object(
      'total_amount',new.total_amount,'due_date',new.due_date,'currency',new.currency
    )
  then
    new.payment_status:='paid';
    new.actual_remaining_amount:=0;
    new.orderable_remaining_amount:=0;
    new.ordered_amount:=0;
  elsif coalesce(new.bank_confirmed_amount,0)>0 then
    new.payment_status:=case
      when new.bank_confirmed_amount>=new.actual_remaining_amount-.01 then 'paid'
      else 'partially_paid'
    end;
  end if;
  return new;
end;
$$;

do $$
declare
  v_row public.finance_liabilities;
  v_ref text;
begin
  foreach v_ref in array array['ZA26110','ZA26111','ZA26112'] loop
    select * into strict v_row from public.finance_liabilities
    where internal_number=v_ref and source_provider='money_s3'
      and payee_name='LUMO PLUS s.r.o.' and variable_symbol='20260823'
      and description ilike '%FP260191%' and currency='CZK' and total_amount=10615
      and due_date between date '2026-09-30' and date '2026-11-30'
    for update;

    if v_row.payment_status in ('paid','overpaid') then
      continue;
    end if;
    if v_row.payment_status<>'unpaid' or v_row.actual_remaining_amount<>10615
      or v_row.bank_confirmed_amount<>0 or v_row.ordered_amount<>0 or exists (
        select 1 from public.finance_payment_batch_items bi
        join public.finance_payment_batches b on b.id=bi.batch_id
        where bi.liability_id=v_row.id and b.status<>'cancelled'
          and bi.status not in ('processed','rejected','cancelled')
      )
    then
      raise exception 'Změněný stav závazku %',v_ref;
    end if;

    update public.finance_liabilities
    set payment_status='paid',updated_at=now(),
      source_payload=source_payload || jsonb_build_object('operator_payment_confirmation',
        jsonb_build_object('total_amount',v_row.total_amount,'due_date',v_row.due_date,'currency',v_row.currency,
          'original_balance',v_row.actual_remaining_amount,'confirmed_at',now(),'confirmed_by','Michal Punčochář',
          'note','Potvrzení úhrady splátky od provozovatele 22. 12. 2026; přiřazení bankovních pohybů beze změny.'))
    where id=v_row.id;
  end loop;

  if exists (
    select 1 from public.finance_expected_obligations_v2 o
    join public.finance_recurring_commitments_v2 c on c.id=o.commitment_id
    join public.finance_liabilities generated on generated.id=o.liability_id
    join public.finance_liabilities original on original.internal_number='ZA26244'
    where o.id=16 and o.status='confirmed'
      and generated.internal_number='PZ-26-000016' and generated.source_provider='recurring_commitment'
      and original.source_provider='money_s3' and original.description='Splátka Opel Vivaro 36/48'
      and original.due_date=date '2026-12-08' and original.due_date=generated.due_date
      and original.total_amount=12768.79 and original.total_amount=generated.total_amount
      and original.currency=generated.currency and original.bank_account=generated.bank_account
      and position(original.variable_symbol in c.note)>0
      and not exists (
        select 1 from public.finance_payment_batch_items bi
        join public.finance_payment_batches b on b.id=bi.batch_id
        where bi.liability_id=generated.id and b.status<>'cancelled'
          and bi.status not in ('processed','rejected','cancelled')
      )
  ) then
    perform public.finance_skip_expected_obligation_v3(16,
      'Duplicitní prosincová splátka Opel Vivaro podle kalendáře SPK_1141704072; závazek je evidovaný pod ZA26244.');
  elsif not exists (
    select 1 from public.finance_expected_obligations_v2 o
    join public.finance_liabilities l on l.id=o.liability_id
    where o.id=16 and o.status='skipped' and l.internal_number='PZ-26-000016'
      and l.payment_status='cancelled' and o.note like '%ZA26244%'
  ) then
    raise exception 'Změněný stav duplicitní prosincové splátky Opel Vivaro';
  end if;
end;
$$;

commit;
