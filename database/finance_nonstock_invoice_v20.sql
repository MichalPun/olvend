begin;

create or replace function public.finance_mark_invoice_nonstock_v2(
  p_invoice_id bigint,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_invoice public.finance_received_invoices;
  v_action_id bigint;
  v_action_status text;
  v_state text;
  v_execution jsonb;
begin
  if not public.finance_operational_manage_v2() then
    raise exception 'Přístup odepřen.' using errcode='42501';
  end if;

  select * into v_invoice
  from public.finance_received_invoices
  where id=p_invoice_id
  for update;
  if v_invoice.id is null then raise exception 'Faktura neexistuje.'; end if;

  if v_invoice.purchase_order_id is not null
     or v_invoice.stock_receipt_status in ('ordered','received')
     or exists(
       select 1 from public.stock_movements_v13
       where reference_type='finance_invoice_receipt'
         and split_part(reference_id,':',1)=p_invoice_id::text
     ) then
    raise exception 'Doklad už má připravený nebo provedený skladový příjem. Neskladové zpracování by mohlo skrýt existující zásobu.';
  end if;

  update public.finance_ai_questions_v2
  set status='superseded',answer=jsonb_build_object('value','nonstock'),answered_at=now(),answered_by=auth.uid()
  where invoice_id=p_invoice_id and status='open'
    and (question_key like 'line_product_%' or question_key='receipt_warehouse');

  update public.finance_ai_actions_v2
  set status='cancelled',result=jsonb_build_object('reason','nonstock_processing'),updated_at=now()
  where invoice_id=p_invoice_id and action_type='stock_receipt'
    and status not in ('completed','cancelled','skipped');

  update public.finance_received_invoices
  set requires_physical_receipt=false,stock_receipt_status='not_applicable',updated_at=now()
  where id=p_invoice_id;

  select id,status into v_action_id,v_action_status
  from public.finance_ai_actions_v2
  where invoice_id=p_invoice_id and idempotency_key='record_cost:'||p_invoice_id||':nonstock'
  limit 1;

  if v_action_id is null then
    insert into public.finance_ai_actions_v2(
      invoice_id,action_type,status,title,description,requires_confirmation,idempotency_key,payload
    ) values(
      p_invoice_id,'record_cost','ready','Zapsat neskladový provozní náklad',
      'Doklad byl vědomě vyřízen bez pohybu zásob.',true,
      'record_cost:'||p_invoice_id||':nonstock',
      jsonb_build_object('category_key',coalesce(v_invoice.category_key,'other'),'target_kind','general','nonstock',true)
    ) returning id,status into v_action_id,v_action_status;
  end if;

  if v_action_status<>'completed' and not exists(
    select 1 from public.finance_ai_questions_v2
    where invoice_id=p_invoice_id and status='open' and blocking
  ) then
    v_execution:=public.finance_execute_action_v2(
      v_action_id,true,coalesce(p_note,'Doklad byl potvrzen jako neskladový provozní náklad.')
    );
    if coalesce((v_execution->>'ok')::boolean,false)=false then
      raise exception '%',coalesce(v_execution->>'error','Neskladový náklad se nepodařilo zapsat.');
    end if;
    v_state:=v_execution->>'state';
  else
    v_state:=public.finance_recalculate_state_v2(p_invoice_id);
  end if;

  insert into public.finance_invoice_events(invoice_id,event_type,note,metadata,actor_user_id)
  values(
    p_invoice_id,'marked_nonstock',
    coalesce(p_note,'Doklad byl vyřízen bez příjmu na sklad.'),
    jsonb_build_object('cancelled_stock_receipt',true,'record_cost_action_id',v_action_id),auth.uid()
  );

  return jsonb_build_object('ok',true,'invoice_id',p_invoice_id,'state',v_state,'action_id',v_action_id);
end;
$$;

revoke all on function public.finance_mark_invoice_nonstock_v2(bigint,text) from public,anon;
grant execute on function public.finance_mark_invoice_nonstock_v2(bigint,text) to authenticated,service_role;

comment on function public.finance_mark_invoice_nonstock_v2(bigint,text) is
  'Bezpečně zruší neprovedený skladový příjem, uzavře skladové otázky a zapíše doklad jako neskladový provozní náklad.';

notify pgrst,'reload schema';
commit;
