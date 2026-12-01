begin;

insert into public.finance_categories_v2(
  category_key,parent_key,label,description,default_action_type,
  requires_operational_target,requires_physical_receipt,sort_order,active
) values (
  'warehouse_rent','premises','Nájem skladových prostor',
  'Režijní nájem skladů bez vazby na obsluhovanou lokalitu.',
  'record_cost',false,false,29,true
)
on conflict(category_key) do update set
  parent_key=excluded.parent_key,label=excluded.label,description=excluded.description,
  default_action_type=excluded.default_action_type,
  requires_operational_target=excluded.requires_operational_target,
  requires_physical_receipt=excluded.requires_physical_receipt,
  sort_order=excluded.sort_order,active=true,updated_at=now();

-- Provedená položka už není blokací: její skutečná úhrada je obsažena
-- v operational_remaining_amount/bank_confirmed_amount.
create or replace view public.finance_payment_candidates_v1 with (security_invoker=true) as
with invoice_orders as (
  select i.invoice_id,sum(i.amount) active_amount
  from public.finance_payment_batch_items i
  join public.finance_payment_batches b on b.id=i.batch_id
  where i.invoice_id is not null
    and i.status not in ('processed','rejected','cancelled') and b.status<>'cancelled'
  group by i.invoice_id
), liability_orders as (
  select i.liability_id,sum(i.amount) active_amount
  from public.finance_payment_batch_items i
  join public.finance_payment_batches b on b.id=i.batch_id
  where i.liability_id is not null and i.source_kind='olvend'
    and i.status not in ('processed','rejected','cancelled') and b.status<>'cancelled'
  group by i.liability_id
)
select 'invoice'::text target_type,i.id target_id,i.internal_number reference,
  i.supplier_name payee_name,coalesce(i.document_number,i.internal_number) description,
  i.due_date,i.currency,abs(i.total_amount) total_amount,
  greatest(coalesce(i.operational_remaining_amount,i.money_remaining_amount,abs(i.total_amount)),0) actual_remaining_amount,
  coalesce(o.active_amount,0) active_ordered_amount,
  greatest(coalesce(i.operational_remaining_amount,i.money_remaining_amount,abs(i.total_amount))-coalesce(o.active_amount,0),0) available_amount,
  coalesce(nullif(i.bank_account,''),p.creditor_account) bank_account,
  coalesce(nullif(i.bank_code,''),p.creditor_bank_code,
    nullif(substring(coalesce(i.bank_account,p.creditor_account) from '/([0-9]{4})$'),'')) bank_code,
  coalesce(nullif(i.variable_symbol,''),p.variable_symbol) variable_symbol,
  coalesce(nullif(i.constant_symbol,''),p.constant_symbol) constant_symbol,
  coalesce(nullif(i.specific_symbol,''),p.specific_symbol) specific_symbol,
  coalesce(nullif(i.payment_message,''),p.message,i.document_number) payment_message,
  i.payment_status,i.accounting_status
from public.finance_received_invoices i
left join invoice_orders o on o.invoice_id=i.id
left join lateral (
  select x.creditor_account,x.creditor_bank_code,x.variable_symbol,x.constant_symbol,x.specific_symbol,x.message
  from public.finance_payment_batch_items x where x.invoice_id=i.id
  order by x.id desc limit 1
) p on true
where i.payment_status not in ('paid','overpaid','cancelled')
union all
select 'liability'::text,l.id,l.internal_number,
  coalesce(l.payee_name,l.description),l.description,l.due_date,l.currency,abs(l.total_amount),
  greatest(l.actual_remaining_amount-l.bank_confirmed_amount,0),
  greatest(l.ordered_amount,0)+coalesce(o.active_amount,0),
  greatest(l.orderable_remaining_amount-coalesce(o.active_amount,0),0),
  coalesce(nullif(l.bank_account,''),p.creditor_account),
  coalesce(nullif(l.bank_code,''),p.creditor_bank_code,
    nullif(substring(coalesce(l.bank_account,p.creditor_account) from '/([0-9]{4})$'),'')),
  coalesce(nullif(l.variable_symbol,''),p.variable_symbol),
  coalesce(nullif(l.constant_symbol,''),p.constant_symbol),
  coalesce(nullif(l.specific_symbol,''),p.specific_symbol),
  coalesce(nullif(l.payment_message,''),p.message,l.description),
  l.payment_status,l.accounting_status
from public.finance_liabilities l
left join liability_orders o on o.liability_id=l.id
left join lateral (
  select x.creditor_account,x.creditor_bank_code,x.variable_symbol,x.constant_symbol,x.specific_symbol,x.message
  from public.finance_payment_batch_items x where x.liability_id=l.id
  order by x.id desc limit 1
) p on true
where l.payment_status not in ('paid','overpaid','cancelled');

comment on view public.finance_payment_candidates_v1 is
  'Částky dostupné k úhradě. Připravené příkazy blokují duplicitu; bankou provedené položky už zbývající částku znovu nesnižují.';

create or replace function public.finance_cancel_payment_batch_v4(
  p_batch_id bigint,
  p_reason text default null
)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_batch public.finance_payment_batches%rowtype; v_target record;
begin
  if not public.finance_can_manage_v1() then raise exception 'Přístup odepřen.' using errcode='42501'; end if;
  select * into v_batch from public.finance_payment_batches where id=p_batch_id for update;
  if not found then raise exception 'Platební příkaz nebyl nalezen.'; end if;
  if v_batch.status not in ('draft','ready') then
    raise exception 'Příkaz ve stavu % nelze uvolnit. Lze zrušit jen koncept nebo příkaz připravený pro RB.',v_batch.status;
  end if;
  if exists(
    select 1 from public.finance_payment_batch_items
    where batch_id=p_batch_id and status in ('uploaded','authorized')
  ) then
    raise exception 'Příkaz obsahuje platbu, která už byla nahrána nebo autorizována bankou.';
  end if;

  for v_target in
    select distinct invoice_id,liability_id from public.finance_payment_batch_items
    where batch_id=p_batch_id and status='prepared'
  loop
    update public.finance_payment_batch_items set status='cancelled'
    where batch_id=p_batch_id and status='prepared';
    if v_target.invoice_id is not null then
      perform public.finance_refresh_payment_target_v1('invoice',v_target.invoice_id);
    elsif v_target.liability_id is not null then
      perform public.finance_refresh_payment_target_v1('liability',v_target.liability_id);
    end if;
  end loop;

  update public.finance_payment_batches set
    status=case when exists(select 1 from public.finance_payment_batch_items i where i.batch_id=p_batch_id and i.status='processed') then 'processed' else 'cancelled' end,
    title=concat_ws(' · ',title,'Nevyřízený zbytek zrušen: '||coalesce(nullif(trim(p_reason),''),'příkaz nebyl odeslán do banky')),
    updated_at=now(),updated_by=auth.uid()
  where id=p_batch_id returning * into v_batch;
  return jsonb_build_object('ok',true,'id',v_batch.id,'batch_number',v_batch.batch_number,'status',v_batch.status);
end;
$$;

revoke all on function public.finance_cancel_payment_batch_v4(bigint,text) from public,anon;
grant execute on function public.finance_cancel_payment_batch_v4(bigint,text) to authenticated;

comment on function public.finance_cancel_payment_batch_v4(bigint,text) is
  'Zruší pouze neodeslané připravené položky a bezpečně je uvolní; již bankou provedené položky zachová v auditu.';

do $$
declare v_action_id bigint; v_result jsonb;
begin
  -- Pravidlo se u Cezavy použije pouze tehdy, když AI již rozpoznala nájem;
  -- faktury za energie proto zůstanou v kategorii Energie.
  update public.finance_ai_rules_v2 set
    name='Cezava – nájem skladových prostor Blučina',scope='supplier',priority=5,
    matcher='{"supplier_company_id":"63471396","category_key":"rent"}'::jsonb,
    outcome='{"category_key":"warehouse_rent","target_kind":"general","target_hint":"Sklady · Blučina","requires_physical_receipt":false}'::jsonb,
    auto_execute=true,active=true,verified_at=now(),updated_at=now()
  where matcher->>'supplier_company_id'='63471396' and matcher->>'category_key'='rent';
  if not found then
    insert into public.finance_ai_rules_v2(name,scope,priority,matcher,outcome,auto_execute,active,verified_at)
    values('Cezava – nájem skladových prostor Blučina','supplier',5,
      '{"supplier_company_id":"63471396","category_key":"rent"}'::jsonb,
      '{"category_key":"warehouse_rent","target_kind":"general","target_hint":"Sklady · Blučina","requires_physical_receipt":false}'::jsonb,
      true,true,now());
  end if;

  update public.finance_received_invoices set
    category='Nájem skladových prostor',category_key='warehouse_rent',
    cost_center='Sklady · Blučina',
    operational_summary='Nájem skladových prostor v Blučině a související služby za prosinec 2026.',
    updated_at=now()
  where id=634 and supplier_company_id='63471396';
  update public.finance_ai_questions_v2 set
    status='superseded',blocking=false,
    answer='{"target_kind":"general","target_hint":"Sklady · Blučina","reason":"Režijní nájem skladů bez vazby na obsluhovanou lokalitu."}'::jsonb,
    answered_at=now()
  where invoice_id=634 and status='open' and question_key='location_target';
  update public.finance_ai_actions_v2 set
    status='ready',requires_confirmation=false,error_message=null,
    title='Zapsat nájem skladových prostor',
    description='Zařadí režijní nájem skladů v Blučině bez vazby na obsluhovanou lokalitu.',
    payload='{"category_key":"warehouse_rent","target_kind":"general","target_hint":"Sklady · Blučina","location_id":null,"location_label":null}'::jsonb,
    updated_at=now()
  where invoice_id=634 and action_type='record_cost' and status<>'completed';
  select id into v_action_id from public.finance_ai_actions_v2
  where invoice_id=634 and action_type='record_cost' and status in ('ready','proposed','failed') order by id limit 1;
  if v_action_id is not null then
    v_result:=public.finance_execute_action_v2(v_action_id,false,'Automaticky zařazeno jako režijní nájem skladů v Blučině; bez vazby na lokalitu.');
    if coalesce((v_result->>'ok')::boolean,false) is not true then raise exception 'Cezava: %',v_result->>'error'; end if;
  end if;
  perform public.finance_recalculate_state_v2(634);
  insert into public.finance_invoice_events(invoice_id,event_type,note,metadata)
  values(634,'system_repair','Nájem Cezava zařazen jako režijní nájem skladů a předán účetní.',
    jsonb_build_object('migration','finance_payment_release_warehouse_rent_v36','cost_center','Sklady · Blučina'));

  -- Starý příkaz HP-2026-0007 obsahuje již bankou potvrzenou položku 14 654 Kč.
  -- Uzavře se jako provedený a faktura FP260305 se přepočte jen podle banky.
  update public.finance_payment_batches b set status='processed',updated_at=now()
  where b.id=7 and b.status<>'cancelled'
    and exists(select 1 from public.finance_payment_batch_items i where i.batch_id=b.id)
    and not exists(select 1 from public.finance_payment_batch_items i
      where i.batch_id=b.id and i.status not in ('processed','rejected','cancelled'));
  perform public.finance_refresh_payment_target_v1('invoice',406);
end;
$$;

notify pgrst,'reload schema';
commit;
