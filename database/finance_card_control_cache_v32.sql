begin;

alter table public.finance_card_settlement_terminals_v1
  add column if not exists reported_card_amount numeric(18,2),
  add column if not exists control_refreshed_at timestamptz;

create or replace function public.finance_refresh_card_control_v2(p_settlement_id bigint default null)
returns jsonb language plpgsql security definer
set search_path=public,pg_temp
set statement_timeout='90s' as $$
declare
  v_terminal record;
  v_machine_id bigint;
  v_reported numeric(18,2);
  v_refreshed integer:=0;
  v_unmapped integer:=0;
begin
  if session_user not in ('postgres','supabase_admin') and not public.finance_can_manage_v1() then
    raise exception 'Přístup odepřen.' using errcode='42501';
  end if;

  for v_terminal in
    select st.id,st.terminal_id,s.id settlement_id,
      coalesce((s.transaction_to at time zone 'Europe/Prague')::date,s.period_to,s.settlement_date-1) control_date
    from public.finance_card_settlement_terminals_v1 st
    join public.finance_card_settlements_v1 s on s.id=st.settlement_id
    where (p_settlement_id is not null and s.id=p_settlement_id)
       or (p_settlement_id is null and s.settlement_date>=current_date-14)
    order by s.id,st.id
  loop
    select case when count(distinct link.machine_id)=1 then min(link.machine_id) end
      into v_machine_id
    from public.machine_external_links link
    where link.external_machine_id=v_terminal.terminal_id;

    if v_machine_id is null then
      update public.finance_card_settlement_terminals_v1
      set reported_card_amount=null,control_refreshed_at=now()
      where id=v_terminal.id;
      v_unmapped:=v_unmapped+1;
      continue;
    end if;

    select coalesce(sum(e.cashless_amount_czk),0)::numeric(18,2)
      into v_reported
    from public.telemetry_sales_events e
    where e.machine_id=v_machine_id
      and e.source_event_at>=v_terminal.control_date::timestamp at time zone 'Europe/Prague'
      and e.source_event_at<(v_terminal.control_date+1)::timestamp at time zone 'Europe/Prague'
      and not (
        lower(coalesce(e.provider,''))='vendsoft'
        and exists(
          select 1
          from public.telemetry_sales_events direct
          where direct.machine_id=v_machine_id
            and lower(coalesce(direct.provider,''))='ima'
            and direct.source_event_at between e.source_event_at-interval '20 minutes' and e.source_event_at+interval '20 minutes'
            and coalesce(direct.selection_code,'')=coalesce(e.selection_code,'')
            and coalesce(direct.product_sku,'')=coalesce(e.product_sku,'')
            and coalesce(direct.quantity,0)=coalesce(e.quantity,0)
            and abs(coalesce(direct.total_amount_czk,0)-coalesce(e.total_amount_czk,0))<=.01
        )
      );

    update public.finance_card_settlement_terminals_v1
    set reported_card_amount=v_reported,control_refreshed_at=now()
    where id=v_terminal.id;
    v_refreshed:=v_refreshed+1;
  end loop;

  return jsonb_build_object('settlement_id',p_settlement_id,'refreshed_terminals',v_refreshed,'unmapped_terminals',v_unmapped);
end;
$$;

create or replace view public.finance_card_terminal_control_v1 with (security_invoker=true) as
select st.id,st.settlement_id,s.settlement_date,s.period_from,s.period_to,st.terminal_id,l.machine_id,m.evidence_number,m.name machine_name,
  st.transaction_count,st.gross_amount provider_card_amount,st.fee_amount,st.net_amount,
  st.reported_card_amount,
  (case when st.reported_card_amount is null then null else st.reported_card_amount-st.gross_amount end)::numeric(18,2) variance,
  case
    when l.machine_id is null then 'unmapped'
    when st.control_refreshed_at is null then 'pending'
    when abs(st.reported_card_amount-st.gross_amount)<=greatest(5,st.gross_amount*.02) then 'ok'
    when abs(st.reported_card_amount-st.gross_amount)<=greatest(20,st.gross_amount*.05) then 'warning'
    else 'critical' end as control_state,
  s.transaction_from,s.transaction_to,
  coalesce((s.transaction_to at time zone 'Europe/Prague')::date,s.period_to,s.settlement_date-1) control_date,
  st.control_refreshed_at
from public.finance_card_settlement_terminals_v1 st
join public.finance_card_settlements_v1 s on s.id=st.settlement_id
left join lateral(
  select case when count(distinct link.machine_id)=1 then min(link.machine_id) end machine_id
  from public.machine_external_links link where link.external_machine_id=st.terminal_id
) l on true
left join public.machines m on m.id=l.machine_id;

create or replace view public.finance_card_settlement_overview_v1 with (security_invoker=true) as
select s.id,s.queue_id,s.provider,s.merchant_id,s.settlement_date,s.period_from,s.period_to,s.payout_reference,s.bank_account_last4,s.currency,
  s.transaction_count,s.gross_amount,s.fee_amount,s.dcc_income,s.chargeback_amount,s.net_amount,s.status,s.bank_transaction_id,s.fee_liability_id,
  s.confidence,s.warnings,s.source_payload,s.created_at,s.updated_at,
  coalesce(t.terminal_count,0) terminal_count,b.booked_on bank_booked_on,b.amount bank_amount,
  coalesce(t.reported_card_amount,0)::numeric(18,2) reported_card_amount,
  (coalesce(t.reported_card_amount,0)-s.gross_amount)::numeric(18,2) card_variance,
  coalesce(t.unmapped_terminal_count,0) unmapped_terminal_count,
  coalesce(t.warning_terminal_count,0) warning_terminal_count,
  case
    when coalesce(t.unmapped_terminal_count,0)>0 then 'unmapped'
    when coalesce(t.pending_terminal_count,0)>0 then 'pending'
    when coalesce(t.warning_terminal_count,0)>0 then 'warning'
    when abs(coalesce(t.reported_card_amount,0)-s.gross_amount)<=greatest(5,s.gross_amount*.02) then 'ok'
    when abs(coalesce(t.reported_card_amount,0)-s.gross_amount)<=greatest(20,s.gross_amount*.05) then 'warning'
    else 'critical' end as control_state,
  s.transaction_from,s.transaction_to,
  coalesce((s.transaction_to at time zone 'Europe/Prague')::date,s.period_to,s.settlement_date-1) control_date,
  coalesce(t.pending_terminal_count,0) pending_terminal_count,
  t.control_refreshed_at
from public.finance_card_settlements_v1 s
left join lateral(
  select count(*) terminal_count,coalesce(sum(reported_card_amount),0) reported_card_amount,
    count(*) filter(where machine_id is null) unmapped_terminal_count,
    count(*) filter(where machine_id is not null and control_state in ('warning','critical')) warning_terminal_count,
    count(*) filter(where control_state='pending') pending_terminal_count,
    max(control_refreshed_at) control_refreshed_at
  from public.finance_card_terminal_control_v1 terminal
  where terminal.settlement_id=s.id
) t on true
left join public.finance_bank_transactions b on b.id=s.bank_transaction_id;

revoke all on function public.finance_refresh_card_control_v2(bigint) from public,anon;
grant execute on function public.finance_refresh_card_control_v2(bigint) to authenticated,service_role;

do $$
begin
  if exists(select 1 from pg_extension where extname='pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname='finance-card-control-refresh-v2';
    perform cron.schedule('finance-card-control-refresh-v2','50 2 * * *',$job$select public.finance_refresh_card_control_v2(null);$job$);
  end if;
end;
$$;

select public.finance_refresh_card_control_v2(null);

comment on function public.finance_refresh_card_control_v2(bigint) is 'Jednorázově spočítá kontrolní karetní tržbu a uloží výsledek; stránky Financí už neprocházejí telemetrii při každém otevření.';
comment on column public.finance_card_settlement_terminals_v1.reported_card_amount is 'Karetní tržba z telemetrie uložená při importu nebo noční obnově.';

notify pgrst,'reload schema';
commit;
