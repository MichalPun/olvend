begin;

-- Money S3 je pro historické přijaté faktury autoritativní účetní zdroj.
-- Neúplný bankovní výpis proto nesmí znovu otevřít doklad, který má v Money
-- nulový zůstatek. U korunových dokladů tolerujeme nejvýše 1 Kč, protože jde
-- o běžný rozdíl mezi rekapitulací/zaokrouhlením faktury a skutečnou platbou.
create or replace function public.finance_default_operational_remaining_v1()
returns trigger
language plpgsql
set search_path=public,pg_temp
as $$
declare
  v_money_settled boolean;
begin
  v_money_settled :=
    new.source_provider='money_s3'
    and new.money_remaining_amount is not null
    and new.money_remaining_amount>=0
    and (
      new.money_remaining_amount=0
      or (new.currency='CZK' and new.money_remaining_amount<=1)
    );

  if v_money_settled and new.payment_status<>'cancelled' then
    new.payment_status:='paid';
    new.operational_remaining_amount:=0;
    new.status:='settled';
    new.payment_evidence:=case
      when coalesce(new.bank_confirmed_amount,0)>0 then 'mixed'
      else 'money_s3'
    end;
  elsif new.operational_remaining_amount is null then
    new.operational_remaining_amount:=case
      when new.payment_status in ('paid','cancelled') then 0
      when new.money_remaining_amount is not null then greatest(new.money_remaining_amount,0)
      else greatest(abs(new.total_amount)-coalesce(new.bank_confirmed_amount,0),0)
    end;
  end if;

  return new;
end;
$$;

drop trigger if exists finance_received_invoices_default_remaining on public.finance_received_invoices;
create trigger finance_received_invoices_default_remaining
before insert or update of total_amount,payment_status,money_remaining_amount,
  bank_confirmed_amount,operational_remaining_amount
on public.finance_received_invoices
for each row execute function public.finance_default_operational_remaining_v1();

insert into public.finance_invoice_events(invoice_id,event_type,from_status,to_status,note,metadata)
select
  i.id,
  'historical_payment_rounding_closed',
  i.payment_status,
  'paid',
  case
    when i.money_remaining_amount=0
      then 'Historický doklad uzavřen podle autoritativního nulového zůstatku v Money S3.'
    else 'Historický doklad uzavřen jako korunový zaokrouhlovací rozdíl do 1 Kč.'
  end,
  jsonb_build_object(
    'migration','finance_historical_payment_rounding_v44',
    'previous_operational_remaining_amount',i.operational_remaining_amount,
    'money_remaining_amount',i.money_remaining_amount,
    'bank_confirmed_amount',i.bank_confirmed_amount,
    'rounding_tolerance_czk',1
  )
from public.finance_received_invoices i
where i.source_provider='money_s3'
  and i.payment_status not in ('paid','cancelled')
  and i.money_remaining_amount is not null
  and i.money_remaining_amount>=0
  and (
    i.money_remaining_amount=0
    or (i.currency='CZK' and i.money_remaining_amount<=1)
  )
  and not exists (
    select 1
    from public.finance_invoice_events e
    where e.invoice_id=i.id
      and e.event_type='historical_payment_rounding_closed'
      and e.metadata->>'migration'='finance_historical_payment_rounding_v44'
  );

-- Explicitní dotek hlídaných sloupců spustí trigger a sjednotí stará data.
update public.finance_received_invoices i
set operational_remaining_amount=i.operational_remaining_amount,
    updated_at=now()
where i.source_provider='money_s3'
  and i.payment_status not in ('paid','cancelled')
  and i.money_remaining_amount is not null
  and i.money_remaining_amount>=0
  and (
    i.money_remaining_amount=0
    or (i.currency='CZK' and i.money_remaining_amount<=1)
  );

comment on function public.finance_default_operational_remaining_v1() is
  'Dopočítává provozní zůstatek a chrání historicky uhrazené doklady z Money S3 před opětovným otevřením neúplným bankovním výpisem; CZK zaokrouhlení toleruje do 1 Kč.';

notify pgrst,'reload schema';
commit;
