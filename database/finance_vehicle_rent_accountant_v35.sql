begin;

-- Nájem vozidla je provozní náklad vozového parku, nikoli nájem provozovny.
insert into public.finance_categories_v2(
  category_key,parent_key,label,description,default_action_type,
  requires_operational_target,requires_physical_receipt,sort_order,active
) values (
  'vehicle_rent','fleet','Nájem a leasing vozidel',
  'Měsíční nájem, operativní leasing a obdobné platby za vozidla.',
  'record_cost',false,false,24,true
)
on conflict(category_key) do update set
  parent_key=excluded.parent_key,label=excluded.label,description=excluded.description,
  default_action_type=excluded.default_action_type,
  requires_operational_target=excluded.requires_operational_target,
  requires_physical_receipt=excluded.requires_physical_receipt,
  sort_order=excluded.sort_order,active=true,updated_at=now();

-- U provozního nákladu ukládáme do rozpočtu korunovou hodnotu dokladu.
-- Vazba vzniká až po rozpočtovém záznamu, proto se převod provádí na triggeru vazby.
create or replace function public.finance_sync_invoice_budget_entry_v35(p_invoice_id bigint)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
  update public.budget_expense_entries e set
    amount=round(case when i.document_type='credit_note'
      then -abs(i.net_amount*i.exchange_rate)
      else abs(i.net_amount*i.exchange_rate) end,2),
    note=concat_ws(' · ',nullif(i.operational_summary,''),
      case when i.currency<>'CZK' then
        format('Doklad %s %s · kurz ČNB %s CZK/%s',i.net_amount,i.currency,i.exchange_rate,i.currency)
      end),
    updated_at=now()
  from public.finance_document_links_v2 l
  join public.finance_received_invoices i on i.id=l.invoice_id
  where l.invoice_id=p_invoice_id and l.link_type='budget_entry'
    and l.link_id ~ '^[0-9]+$' and e.id=l.link_id::bigint;
end;
$$;

create or replace function public.finance_sync_budget_link_v35()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if new.link_type='budget_entry' then
    perform public.finance_sync_invoice_budget_entry_v35(new.invoice_id);
  end if;
  return new;
end;
$$;

drop trigger if exists finance_sync_budget_link_v35 on public.finance_document_links_v2;
create trigger finance_sync_budget_link_v35
after insert or update of link_type,link_id on public.finance_document_links_v2
for each row execute function public.finance_sync_budget_link_v35();

create or replace function public.finance_sync_budget_rate_v35()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  perform public.finance_sync_invoice_budget_entry_v35(new.id);
  return new;
end;
$$;

drop trigger if exists finance_sync_budget_rate_v35 on public.finance_received_invoices;
create trigger finance_sync_budget_rate_v35
after update of exchange_rate,net_amount,document_type on public.finance_received_invoices
for each row execute function public.finance_sync_budget_rate_v35();

-- Stav „Pro účetní“ musí být stejný také v hlavním seznamu přijatých faktur.
create or replace function public.finance_recalculate_state_v2(p_invoice_id bigint)
returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare v_state text; v_open integer; v_stock integer; v_ready integer; v_failed integer;
begin
  select count(*) into v_open from public.finance_ai_questions_v2
  where invoice_id=p_invoice_id and status='open' and blocking;
  select
    count(*) filter(where action_type='stock_receipt' and status not in ('completed','skipped','cancelled')),
    count(*) filter(where status in ('ready','proposed')),
    count(*) filter(where status='failed')
  into v_stock,v_ready,v_failed
  from public.finance_ai_actions_v2 where invoice_id=p_invoice_id;

  v_state:=case
    when v_failed>0 then 'needs_review'
    when v_open>0 then 'waiting_answer'
    when v_stock>0 then 'waiting_delivery'
    when v_ready>0 then 'ready_to_execute'
    else 'accountant_ready' end;

  update public.finance_received_invoices
  set processing_state=v_state,
      accountant_queue_at=case when v_state='accountant_ready' then coalesce(accountant_queue_at,now()) else accountant_queue_at end,
      handoff_status=case when v_state='accountant_ready' then 'ready' else handoff_status end,
      accounting_status=case when v_state='accountant_ready' and accounting_status='not_prepared' then 'prepared' else accounting_status end,
      status=case when v_state='accountant_ready' then 'handoff_ready' else status end,
      updated_at=now()
  where id=p_invoice_id;

  if v_state='accountant_ready' then
    insert into public.finance_accountant_queue_v2(invoice_id,operational_summary,checklist)
    select id,operational_summary,jsonb_build_object(
      'questions_closed',true,
      'actions_completed',true,
      'original_attached',exists(select 1 from public.finance_invoice_attachments a where a.invoice_id=p_invoice_id)
    ) from public.finance_received_invoices where id=p_invoice_id
    on conflict(invoice_id) do update set
      status=case when public.finance_accountant_queue_v2.status='returned' then 'ready' else public.finance_accountant_queue_v2.status end,
      operational_summary=excluded.operational_summary,checklist=excluded.checklist,
      ready_at=case when public.finance_accountant_queue_v2.status='returned' then now() else public.finance_accountant_queue_v2.ready_at end,
      updated_at=now();
  end if;
  return v_state;
end;
$$;

do $$
declare v_action_id bigint; v_result jsonb;
begin
  -- Ověřené pravidlo pro pravidelný nájem vozidla 1AMH073.
  update public.finance_ai_rules_v2 set
    name='UniCredit Fleet – nájem vozidla 1AMH073',scope='supplier',priority=5,
    matcher='{"supplier_company_id":"62582836"}'::jsonb,
    outcome='{"category_key":"vehicle_rent","target_kind":"vehicle","target_hint":"1AMH073","requires_physical_receipt":false}'::jsonb,
    auto_execute=true,active=true,verified_at=now(),updated_at=now()
  where matcher->>'supplier_company_id'='62582836';
  if not found then
    insert into public.finance_ai_rules_v2(name,scope,priority,matcher,outcome,auto_execute,active,verified_at)
    values('UniCredit Fleet – nájem vozidla 1AMH073','supplier',5,
      '{"supplier_company_id":"62582836"}'::jsonb,
      '{"category_key":"vehicle_rent","target_kind":"vehicle","target_hint":"1AMH073","requires_physical_receipt":false}'::jsonb,
      true,true,now());
  end if;

  -- Supabase: oficiální kurz ČNB k 27. 11. 2026 a dokončení připravené akce.
  update public.finance_received_invoices set
    exchange_rate=22.31200000,category='Software a předplatné',category_key='software',
    cost_center='Software · Supabase',updated_at=now()
  where id=631 and supplier_name='Supabase Pte. Ltd.';
  update public.finance_ai_actions_v2 set requires_confirmation=false,updated_at=now()
  where id=28 and invoice_id=631 and action_type='record_cost' and status='ready';
  select id into v_action_id from public.finance_ai_actions_v2
  where invoice_id=631 and action_type='record_cost' and status in ('ready','proposed','failed') order by id limit 1;
  if v_action_id is not null then
    v_result:=public.finance_execute_action_v2(v_action_id,true,'Automaticky zařazeno jako softwarové předplatné; kurz ČNB 27. 11. 2026.');
    if coalesce((v_result->>'ok')::boolean,false) is not true then raise exception 'Supabase: %',v_result->>'error'; end if;
  end if;

  -- OpenAI: doplnění vytěžení, oficiálního kurzu ČNB a provozní akce.
  update public.finance_received_invoices set
    exchange_rate=24.45500000,category='Software a předplatné',category_key='software',
    cost_center='Software · OpenAI',
    operational_summary='ChatGPT Pro 100 za období 26. 11.–26. 12. 2026, 85,83 EUR. Služba z EU v režimu reverse charge.',
    updated_at=now()
  where id=632 and supplier_name='OpenAI Ireland Limited';
  insert into public.finance_ai_actions_v2(
    invoice_id,action_type,status,title,description,payload,requires_confirmation,idempotency_key
  ) values (
    632,'record_cost','ready','Zapsat provozní náklad',
    'Zařadí předplatné OpenAI do živého finančního přehledu OLVENDU.',
    '{"category_key":"software","target_kind":"general","target_hint":"Software · OpenAI","location_id":null}'::jsonb,
    false,'record_cost:632:document'
  ) on conflict(idempotency_key) do update set
    status=case when finance_ai_actions_v2.status='completed' then finance_ai_actions_v2.status else 'ready' end,
    payload=excluded.payload,requires_confirmation=false,error_message=null,updated_at=now();
  select id into v_action_id from public.finance_ai_actions_v2
  where invoice_id=632 and action_type='record_cost' and status in ('ready','proposed','failed') order by id limit 1;
  if v_action_id is not null then
    v_result:=public.finance_execute_action_v2(v_action_id,false,'Automaticky zařazeno jako softwarové předplatné; kurz ČNB 26. 11. 2026.');
    if coalesce((v_result->>'ok')::boolean,false) is not true then raise exception 'OpenAI: %',v_result->>'error'; end if;
  end if;

  -- UniCredit Fleet: lokalita se nevyžaduje, náklad patří vozidlu 1AMH073.
  update public.finance_received_invoices set
    category='Nájem a leasing vozidel',category_key='vehicle_rent',
    cost_center='Vozový park · 1AMH073',
    operational_summary='Měsíční nájem vozidla 1AMH073 za prosinec 2026 podle smlouvy o nájmu dopravního prostředku.',
    updated_at=now()
  where id=633 and supplier_company_id='62582836';
  update public.finance_ai_questions_v2 set
    status='superseded',blocking=false,
    answer='{"target_kind":"vehicle","target_hint":"1AMH073","reason":"Pravidelný nájem vozidla podle historie dodavatele; lokalita není relevantní."}'::jsonb,
    answered_at=now()
  where invoice_id=633 and status='open' and question_key='location_target';
  update public.finance_ai_actions_v2 set
    status='ready',requires_confirmation=false,error_message=null,
    title='Zapsat nájem vozidla',
    description='Zařadí pravidelný nájem vozidla 1AMH073 do nákladů vozového parku.',
    payload='{"category_key":"vehicle_rent","target_kind":"vehicle","target_hint":"1AMH073","location_id":null,"location_label":null}'::jsonb,
    updated_at=now()
  where invoice_id=633 and action_type='record_cost' and status<>'completed';
  if not exists(
    select 1 from public.finance_document_links_v2
    where invoice_id=633 and link_type='other' and link_id='vehicle-registration:1AMH073'
  ) then
    insert into public.finance_document_links_v2(invoice_id,link_type,link_id,label,confidence,source,confirmed_at,metadata)
    values(633,'other','vehicle-registration:1AMH073','Vozidlo 1AMH073',100,'rule',now(),
      '{"target_kind":"vehicle","registration":"1AMH073"}'::jsonb);
  end if;
  select id into v_action_id from public.finance_ai_actions_v2
  where invoice_id=633 and action_type='record_cost' and status in ('ready','proposed','failed') order by id limit 1;
  if v_action_id is not null then
    v_result:=public.finance_execute_action_v2(v_action_id,false,'Automaticky zařazeno jako nájem vozidla 1AMH073; bez vazby na provozovnu.');
    if coalesce((v_result->>'ok')::boolean,false) is not true then raise exception 'UniCredit Fleet: %',v_result->>'error'; end if;
  end if;

  perform public.finance_recalculate_state_v2(631);
  perform public.finance_recalculate_state_v2(632);
  perform public.finance_recalculate_state_v2(633);

  insert into public.finance_invoice_events(invoice_id,event_type,note,metadata)
  values
    (631,'system_repair','Doklad Supabase dokončen a předán účetní.',jsonb_build_object('migration','finance_vehicle_rent_accountant_v35','cnb_rate',22.312)),
    (632,'system_repair','Doklad OpenAI dokončen a předán účetní.',jsonb_build_object('migration','finance_vehicle_rent_accountant_v35','cnb_rate',24.455)),
    (633,'system_repair','Nájem vozidla přeřazen z lokality na vozový park 1AMH073 a předán účetní.',jsonb_build_object('migration','finance_vehicle_rent_accountant_v35','vehicle_registration','1AMH073'));
end;
$$;

commit;
