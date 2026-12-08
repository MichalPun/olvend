begin;

do $$
declare
  v_expense_id bigint;
begin
  -- FP260614: konečný doklad Simply Office je plně uhrazen zálohou.
  update public.finance_ai_questions_v2
  set answer = jsonb_build_object('value','other'),
      status = 'answered',
      answered_at = now(),
      answered_by = null
  where id = 73 and invoice_id = 664 and status = 'open';

  if not exists(
    select 1 from public.finance_document_links_v2
    where invoice_id = 664 and link_type = 'budget_entry'
  ) then
    insert into public.budget_expense_entries(
      expense_date,category_key,description,amount,vat_mode,source,note,created_by
    )
    select coalesce(i.taxable_date,i.issue_date,current_date),'other',
      i.supplier_name||' · '||i.document_number,i.net_amount,
      'without_vat','import',
      'Konečný doklad plně uhrazený zálohou P152602877; nevstupuje znovu do plateb.',null
    from public.finance_received_invoices i where i.id=664
    returning id into v_expense_id;

    insert into public.finance_document_links_v2(
      invoice_id,link_type,link_id,label,source,confirmed_at,confirmed_by
    ) values(664,'budget_entry',v_expense_id::text,'Provozní náklad','system',now(),null)
    on conflict do nothing;
  end if;

  update public.finance_ai_actions_v2
  set status='completed',
      result=jsonb_build_object('budget_expense_id',coalesce(v_expense_id,
        (select link_id::bigint from public.finance_document_links_v2 where invoice_id=664 and link_type='budget_entry' order by id desc limit 1))),
      executed_at=coalesce(executed_at,now()),executed_by=null,error_message=null,updated_at=now()
  where id=57 and invoice_id=664 and status<>'completed';

  perform public.finance_recalculate_state_v2(664);

  -- FP260616: servis podle RZ 3BU 9736 patří k vozidlu id 6.
  update public.finance_ai_questions_v2
  set answer=jsonb_build_object('value',6,'label','Fiat Doblò Cargo · 3BU9736'),
      status='answered',answered_at=now(),answered_by=null
  where id=72 and invoice_id=666 and status='open';

  update public.finance_ai_actions_v2
  set payload=jsonb_set(jsonb_set(payload,'{vehicle_id}','6'::jsonb,true),'{vehicle_label}',to_jsonb('Fiat Doblò Cargo · 3BU9736'::text),true),
      status='ready',updated_at=now()
  where id=55 and invoice_id=666 and status<>'completed';

  v_expense_id:=null;
  if not exists(
    select 1 from public.finance_document_links_v2
    where invoice_id=666 and link_type='vehicle' and link_id='6'
  ) then
    insert into public.vehicle_expenses(vehicle_id,expense_date,category,amount,vendor,note)
    select 6,coalesce(i.taxable_date,i.issue_date,current_date),'repair',i.total_amount,i.supplier_name,
      i.internal_number||' · '||coalesce(i.operational_summary,'')
    from public.finance_received_invoices i where i.id=666
    returning id into v_expense_id;

    insert into public.finance_document_links_v2(
      invoice_id,link_type,link_id,label,source,confirmed_at,confirmed_by,metadata
    ) values(666,'vehicle','6','Fiat Doblò Cargo · 3BU9736','system',now(),null,
      jsonb_build_object('vehicle_expense_id',v_expense_id))
    on conflict do nothing;
  end if;

  update public.finance_ai_actions_v2
  set status='completed',result=jsonb_build_object('vehicle_expense_id',v_expense_id),
      executed_at=coalesce(executed_at,now()),executed_by=null,error_message=null,updated_at=now()
  where id=55 and invoice_id=666 and status<>'completed';

  perform public.finance_recalculate_state_v2(666);

  -- FP260617: eStravenka je obecný finanční poplatek, ne náklad lokality.
  update public.finance_ai_actions_v2
  set payload=(payload-'location_id'-'location_label')||jsonb_build_object('target_kind','general','category_key','bank_fees'),
      updated_at=now()
  where id=56 and invoice_id=667 and status<>'completed';

  v_expense_id:=null;
  if not exists(
    select 1 from public.finance_document_links_v2
    where invoice_id=667 and link_type='budget_entry'
  ) then
    insert into public.budget_expense_entries(
      expense_date,category_key,description,amount,vat_mode,source,note,created_by
    )
    select coalesce(i.taxable_date,i.issue_date,current_date),'bank_fees',
      i.supplier_name||' · '||i.document_number,i.net_amount,
      'without_vat','import',i.operational_summary,null
    from public.finance_received_invoices i where i.id=667
    returning id into v_expense_id;

    insert into public.finance_document_links_v2(
      invoice_id,link_type,link_id,label,source,confirmed_at,confirmed_by
    ) values(667,'budget_entry',v_expense_id::text,'Finanční poplatek eStravenka','system',now(),null)
    on conflict do nothing;
  end if;

  update public.finance_ai_actions_v2
  set status='completed',result=jsonb_build_object('budget_expense_id',coalesce(v_expense_id,
        (select link_id::bigint from public.finance_document_links_v2 where invoice_id=667 and link_type='budget_entry' order by id desc limit 1))),
      executed_at=coalesce(executed_at,now()),executed_by=null,error_message=null,updated_at=now()
  where id=56 and invoice_id=667 and status<>'completed';

  perform public.finance_recalculate_state_v2(667);

  insert into public.finance_invoice_events(invoice_id,event_type,note,metadata,actor_user_id)
  select v.invoice_id,v.event_type,v.note,v.metadata,null
  from (values
    (664,'operational_action_completed','Doklad uzavřen jako neskladový náklad uhrazený zálohou.',jsonb_build_object('source','finance_cleanup_20261208')),
    (666,'operational_action_completed','Servis přiřazen k vozidlu Fiat Doblò Cargo 3BU 9736.',jsonb_build_object('vehicle_id',6,'source','finance_cleanup_20261208')),
    (667,'operational_action_completed','Poplatek eStravenka zařazen jako obecný finanční náklad bez lokality.',jsonb_build_object('source','finance_cleanup_20261208'))
  ) as v(invoice_id,event_type,note,metadata)
  where not exists (
    select 1 from public.finance_invoice_events e
    where e.invoice_id=v.invoice_id and e.event_type=v.event_type
      and e.metadata->>'source'='finance_cleanup_20261208'
  );
end;
$$;

-- DKV souhrn připojíme k faktuře FP260615, ale nevytvoříme z něj další doklad.
update public.finance_document_intake_queue
set status='ignored',invoice_id=665,processed_at=coalesce(processed_at,now()),error_message=null
where id=151 and status='needs_review';

-- Účetní XML balíček je vlastní export OLVENDU, nikoli přijatý doklad.
update public.finance_document_intake_queue
set status='ignored',processed_at=coalesce(processed_at,now()),error_message=null
where id=144 and status='needs_review';

-- DKV je jedna faktura pro více karet a vozidel. Účetní předání nesmí blokovat
-- chybná otázka požadující jediné vozidlo pro celý doklad.
update public.finance_ai_questions_v2
set status='superseded',
    answer=jsonb_build_object('value','multi_vehicle_invoice','reason','DKV doklad obsahuje více palivových karet.'),
    answered_at=now(),answered_by=null
where id=71 and invoice_id=665 and status='open';

update public.finance_ai_actions_v2
set status='cancelled',
    result=jsonb_build_object('reason','multi_vehicle_invoice','note','Rozdělení podle jednotlivých DKV karet se řeší odděleně a neblokuje účetní doklad.'),
    updated_at=now()
where id=54 and invoice_id=665 and status<>'completed';

select public.finance_recalculate_state_v2(665);

insert into public.finance_invoice_events(invoice_id,event_type,note,metadata,actor_user_id)
select 665,'operational_action_deferred',
  'DKV faktura obsahuje devět karet a více vozidel; chybná vazba na jedno vozidlo byla zrušena a doklad byl předán účetní po položkách.',
  jsonb_build_object('source','finance_cleanup_20261208','line_count',24),null
where not exists (
  select 1 from public.finance_invoice_events e
  where e.invoice_id=665 and e.event_type='operational_action_deferred'
    and e.metadata->>'source'='finance_cleanup_20261208'
);

commit;
