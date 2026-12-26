begin;

alter table public.finance_received_invoices
  add column if not exists version_conflicting_invoice_ids bigint[] not null default '{}',
  add column if not exists version_review_refresh_pending boolean not null default false;

create or replace function public.finance_invoice_version_number_v1(p_number text)
returns text language sql immutable set search_path=public,pg_temp as $$
  select nullif(regexp_replace(
    regexp_replace(upper(coalesce(p_number,'')), '[^A-Z0-9]', '', 'g'),
    '^P[O0]1([0-9]{6,})$', '\1'
  ),'');
$$;

create index if not exists finance_invoice_version_number_idx
  on public.finance_received_invoices(public.finance_invoice_version_number_v1(document_number), document_type)
  where status<>'cancelled' and payment_status<>'cancelled' and duplicate_of_invoice_id is null;
create index if not exists finance_invoice_version_conflict_gin
  on public.finance_received_invoices using gin(version_conflicting_invoice_ids)
  where cardinality(version_conflicting_invoice_ids)>0;

create or replace function public.finance_invoice_version_lock_v1(p_number text,p_type text)
returns void language sql set search_path=public,pg_temp as $$
  select pg_advisory_xact_lock(hashtextextended(
    'finance-invoice-version:'||p_type||':'||public.finance_invoice_version_number_v1(p_number),0
  ));
$$;

create or replace function public.finance_flag_invoice_version_v1()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_number text:=public.finance_invoice_version_number_v1(new.document_number);
  v_year integer:=extract(year from new.issue_date);
  v_company text:=nullif(regexp_replace(coalesce(new.supplier_company_id,''),'[^0-9]','','g'),'');
  v_name text:=nullif(public.olvend_contact_norm(new.supplier_name),'');
begin
  if new.document_type not in ('invoice','advance_invoice','credit_note') or v_number is null
     or new.document_number like 'NEURCENO-%' or new.status='cancelled'
     or new.payment_status='cancelled' or new.duplicate_of_invoice_id is not null then
    return new;
  end if;
  if tg_op='UPDATE' and (new.document_number,new.document_type,new.supplier_name,new.supplier_company_id,new.issue_date)
      is not distinct from (old.document_number,old.document_type,old.supplier_name,old.supplier_company_id,old.issue_date) then
    return new;
  end if;

  perform public.finance_invoice_version_lock_v1(new.document_number,new.document_type);
  select coalesce(array_agg(i.id order by i.id),'{}') into new.version_conflicting_invoice_ids
  from public.finance_received_invoices i
  where public.finance_invoice_version_number_v1(i.document_number)=v_number
    and i.document_type=new.document_type and i.id<>new.id
    and (i.source_provider,i.source_external_id) is distinct from (new.source_provider,new.source_external_id)
    and (v_year is null or i.issue_date is null or extract(year from i.issue_date)=v_year)
    and i.status<>'cancelled' and i.payment_status<>'cancelled' and i.duplicate_of_invoice_id is null
    and case when v_company is not null and nullif(regexp_replace(coalesce(i.supplier_company_id,''),'[^0-9]','','g'),'') is not null
      then regexp_replace(i.supplier_company_id,'[^0-9]','','g')=v_company
      else v_name is not null and public.olvend_contact_norm(i.supplier_name)=v_name end;

  if cardinality(new.version_conflicting_invoice_ids)>0 then
    new.processing_state:='needs_review';
    new.handoff_status:='not_ready';
  end if;
  return new;
end;
$$;

drop trigger if exists finance_flag_invoice_version_v1 on public.finance_received_invoices;
create trigger finance_flag_invoice_version_v1
before insert or update of document_number,document_type,supplier_name,supplier_company_id,issue_date
on public.finance_received_invoices
for each row execute function public.finance_flag_invoice_version_v1();

create or replace function public.finance_invoice_version_blocked_v1(p_invoice_id bigint,p_include_refresh boolean default true)
returns boolean language sql stable set search_path=public,pg_temp as $$
  select exists (
    select 1 from public.finance_received_invoices i
    where i.id=p_invoice_id and (cardinality(i.version_conflicting_invoice_ids)>0 or (p_include_refresh and i.version_review_refresh_pending))
  ) or exists (
    select 1 from public.finance_received_invoices i
    where cardinality(i.version_conflicting_invoice_ids)>0
      and i.version_conflicting_invoice_ids @> array[p_invoice_id]
      and i.status<>'cancelled' and i.payment_status<>'cancelled'
  );
$$;

create or replace function public.finance_list_invoice_version_reviews_v1()
returns table(invoice_id bigint, conflicting_invoice_ids bigint[], refresh_queue_id bigint)
language sql stable security definer set search_path=public,pg_temp as $$
  select id,version_conflicting_invoice_ids,
    case when version_review_refresh_pending then source_queue_id end
  from public.finance_received_invoices
  where public.finance_can_manage_v1() and status<>'cancelled'
    and (cardinality(version_conflicting_invoice_ids)>0 or version_review_refresh_pending);
$$;

create or replace function public.finance_block_conflicting_invoice_action_v1()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if new.status='executing' and old.status is distinct from new.status
      and public.finance_invoice_version_blocked_v1(new.invoice_id,false) then
    raise exception 'Nejdřív rozhodněte, která verze faktury platí.';
  end if;
  return new;
end;
$$;

drop trigger if exists finance_block_conflicting_invoice_action_v1 on public.finance_ai_actions_v2;
create trigger finance_block_conflicting_invoice_action_v1
before update of status on public.finance_ai_actions_v2
for each row execute function public.finance_block_conflicting_invoice_action_v1();

create or replace function public.finance_block_conflicting_payment_item_v1()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_number text;
  v_type text;
begin
  if new.invoice_id is null or new.status in ('processed','rejected','cancelled') then return new; end if;
  select document_number,document_type into v_number,v_type from public.finance_received_invoices where id=new.invoice_id;
  perform public.finance_invoice_version_lock_v1(v_number,v_type);
  if public.finance_invoice_version_blocked_v1(new.invoice_id) then
    raise exception 'Fakturu s nevyřešenou verzí nelze vložit do platebního příkazu.';
  end if;
  return new;
end;
$$;

drop trigger if exists finance_block_conflicting_payment_item_v1 on public.finance_payment_batch_items;
create trigger finance_block_conflicting_payment_item_v1
before insert or update of invoice_id,amount on public.finance_payment_batch_items
for each row execute function public.finance_block_conflicting_payment_item_v1();

create or replace function public.finance_assert_payment_batch_invoice_versions_v1(p_batch_id bigint)
returns void language plpgsql set search_path=public,pg_temp as $$
declare
  v_invoice record;
begin
  for v_invoice in
    select i.id,i.document_number,i.document_type
    from public.finance_payment_batch_items item
    join public.finance_received_invoices i on i.id=item.invoice_id
    where item.batch_id=p_batch_id and item.status not in ('processed','rejected','cancelled')
    order by i.document_type,public.finance_invoice_version_number_v1(i.document_number),i.id
  loop
    perform public.finance_invoice_version_lock_v1(v_invoice.document_number,v_invoice.document_type);
    if public.finance_invoice_version_blocked_v1(v_invoice.id) then
      raise exception 'Platební příkaz obsahuje fakturu s nevyřešenou verzí. Odeberte ji z příkazu nebo nejdřív potvrďte platnou verzi.';
    end if;
  end loop;
end;
$$;

create or replace function public.finance_get_payment_batch_export_v1(p_batch_id bigint)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not public.finance_can_manage_v1() then return null; end if;
  perform public.finance_assert_payment_batch_invoice_versions_v1(p_batch_id);
  return (
    select jsonb_build_object('batch',to_jsonb(b),
      'items',coalesce((select jsonb_agg(to_jsonb(i) order by i.requested_execution_date,i.id)
        from public.finance_payment_batch_items i
        where i.batch_id=b.id and i.status not in ('processed','rejected','cancelled')),'[]'::jsonb))
    from public.finance_payment_batches b where b.id=p_batch_id
  );
end;
$$;

create or replace function public.finance_check_recorded_batch_export_v1()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if new.exported_at is not null then
    perform public.finance_assert_payment_batch_invoice_versions_v1(new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists finance_check_recorded_batch_export_v1 on public.finance_payment_batches;
create trigger finance_check_recorded_batch_export_v1
before update of exported_at on public.finance_payment_batches
for each row execute function public.finance_check_recorded_batch_export_v1();

create or replace view public.finance_payment_candidates_v1 with (security_invoker=true) as
with invoice_orders as (
  select i.invoice_id,sum(i.amount) active_amount,count(*) active_count
  from public.finance_payment_batch_items i
  join public.finance_payment_batches b on b.id=i.batch_id
  where i.invoice_id is not null
    and i.status not in ('processed','rejected','cancelled') and b.status<>'cancelled'
  group by i.invoice_id
), liability_orders as (
  select i.liability_id,sum(i.amount) active_amount,count(*) active_count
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
  greatest(coalesce(i.operational_remaining_amount,i.money_remaining_amount,abs(i.total_amount)),0) available_amount,
  coalesce(nullif(i.bank_account,''),p.creditor_account) bank_account,
  coalesce(nullif(i.bank_code,''),p.creditor_bank_code,
    nullif(substring(coalesce(i.bank_account,p.creditor_account) from '/([0-9]{4})$'),'')) bank_code,
  coalesce(nullif(i.variable_symbol,''),p.variable_symbol) variable_symbol,
  coalesce(nullif(i.constant_symbol,''),p.constant_symbol) constant_symbol,
  coalesce(nullif(i.specific_symbol,''),p.specific_symbol) specific_symbol,
  coalesce(nullif(i.payment_message,''),p.message,i.document_number) payment_message,
  i.payment_status,i.accounting_status,coalesce(o.active_count,0)::bigint active_order_count
from public.finance_received_invoices i
left join invoice_orders o on o.invoice_id=i.id
left join lateral (
  select x.creditor_account,x.creditor_bank_code,x.variable_symbol,x.constant_symbol,x.specific_symbol,x.message
  from public.finance_payment_batch_items x where x.invoice_id=i.id
  order by x.id desc limit 1
) p on true
where i.payment_status not in ('paid','overpaid','cancelled')
  and not public.finance_invoice_version_blocked_v1(i.id)
  and i.duplicate_of_invoice_id is null
union all
select 'liability'::text,l.id,l.internal_number,
  coalesce(l.payee_name,l.description),l.description,l.due_date,l.currency,abs(l.total_amount),
  greatest(l.actual_remaining_amount-l.bank_confirmed_amount,0),
  greatest(l.ordered_amount,0)+coalesce(o.active_amount,0),
  greatest(l.actual_remaining_amount-l.bank_confirmed_amount,0),
  coalesce(nullif(l.bank_account,''),p.creditor_account),
  coalesce(nullif(l.bank_code,''),p.creditor_bank_code,
    nullif(substring(coalesce(l.bank_account,p.creditor_account) from '/([0-9]{4})$'),'')),
  coalesce(nullif(l.variable_symbol,''),p.variable_symbol),
  coalesce(nullif(l.constant_symbol,''),p.constant_symbol),
  coalesce(nullif(l.specific_symbol,''),p.specific_symbol),
  coalesce(nullif(l.payment_message,''),p.message,l.description),
  l.payment_status,l.accounting_status,coalesce(o.active_count,0)::bigint
from public.finance_liabilities l
left join liability_orders o on o.liability_id=l.id
left join lateral (
  select x.creditor_account,x.creditor_bank_code,x.variable_symbol,x.constant_symbol,x.specific_symbol,x.message
  from public.finance_payment_batch_items x where x.liability_id=l.id
  order by x.id desc limit 1
) p on true
where l.payment_status not in ('paid','overpaid','cancelled');

create or replace function public.finance_resolve_invoice_version_v1(
  p_review_invoice_id bigint,
  p_keep_invoice_id bigint,
  p_reason text
)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_review public.finance_received_invoices%rowtype;
  v_keep public.finance_received_invoices%rowtype;
  v_other public.finance_received_invoices%rowtype;
  v_ids bigint[];
  v_losers bigint[];
  v_reprocess bigint;
  v_reason text:=nullif(btrim(p_reason),'');
  v_reversals bigint[];
begin
  if not public.finance_can_manage_v1() then raise exception 'Přístup odepřen.' using errcode='42501'; end if;
  if v_reason is null then raise exception 'Uveďte, podle čeho jste ověřili platnou verzi.'; end if;
  select * into v_review from public.finance_received_invoices where id=p_review_invoice_id;
  if not found then raise exception 'Faktura nebyla nalezena.'; end if;
  perform public.finance_invoice_version_lock_v1(v_review.document_number,v_review.document_type);
  select * into v_review from public.finance_received_invoices where id=p_review_invoice_id for update;
  if cardinality(v_review.version_conflicting_invoice_ids)=0 or v_review.status='cancelled' then
    raise exception 'Tento doklad už nemá otevřený rozpor verzí.';
  end if;
  v_ids:=array_append(v_review.version_conflicting_invoice_ids,v_review.id);
  if p_keep_invoice_id is null or not p_keep_invoice_id=any(v_ids) then
    raise exception 'Vyberte jednu z porovnávaných verzí.';
  end if;
  if exists(select 1 from public.finance_received_invoices
      where not id=any(v_ids) and status<>'cancelled' and version_conflicting_invoice_ids && v_ids) then
    raise exception 'Byla doručena další verze. Otevřete poslední doklad, který obsahuje všechny verze.';
  end if;
  select * into v_keep from public.finance_received_invoices
  where id=p_keep_invoice_id and status<>'cancelled' and payment_status<>'cancelled' for update;
  if not found then raise exception 'Zvolená verze již byla vyřazena.'; end if;
  if cardinality(v_keep.version_conflicting_invoice_ids)>0 then
    v_reprocess:=v_keep.source_queue_id;
    if v_reprocess is null then raise exception 'Zvolený doklad je z ručního importu. Ověřte ho ve zdrojové evidenci.'; end if;
  end if;

  select coalesce(array_agg(id order by id),'{}') into v_losers from public.finance_received_invoices
  where id=any(v_ids) and id<>v_keep.id and status<>'cancelled';
  for v_other in select * from public.finance_received_invoices where id=any(v_losers) order by id for update loop
    if v_other.payment_status<>'unpaid' or v_other.bank_confirmed_amount<>0 or v_other.money_guid is not null
      or v_other.accounting_status not in ('not_prepared','prepared') or v_other.accountant_taken_at is not null
      or v_other.purchase_order_id is not null or v_other.stock_receipt_status='received'
      or exists(select 1 from public.finance_payment_matches where invoice_id=v_other.id and status='confirmed')
      or exists(select 1 from public.finance_payment_batch_items x join public.finance_payment_batches b on b.id=x.batch_id
         where x.invoice_id=v_other.id and x.status not in ('cancelled','rejected') and b.status<>'cancelled')
      or exists(select 1 from public.finance_accounting_package_items where invoice_id=v_other.id)
      or exists(select 1 from public.finance_ai_actions_v2 where invoice_id=v_other.id and
        (status='executing' or (status='completed' and action_type<>'record_cost')))
    then
      raise exception 'Verze % už má úhradu, příjem, provedenou provozní akci, platební příkaz nebo účetní předání. Nejdřív prověřte existující záznamy.',v_other.internal_number;
    end if;

    with reversals as (
      insert into public.budget_expense_entries(expense_date,category_key,description,amount,vat_mode,source,note,created_by)
      select e.expense_date,e.category_key,'Vyrovnání nahrazené verze '||v_other.internal_number,-e.amount,e.vat_mode,'import',
        'Původní náklad '||e.id||'. Platná verze '||v_keep.internal_number||'.',null
      from public.budget_expense_entries e
      where exists(select 1 from public.finance_document_links_v2 d
        join public.finance_ai_actions_v2 a on a.invoice_id=d.invoice_id and a.action_type='record_cost'
          and a.status='completed' and a.result->>'budget_expense_id'=d.link_id
        where d.invoice_id=v_other.id and d.link_type='budget_entry' and d.link_id=e.id::text)
      returning id
    )
    select coalesce(array_agg(id),'{}') into v_reversals from reversals;

    update public.finance_received_invoices set
      duplicate_of_invoice_id=v_keep.id,processing_state='cancelled',status='cancelled',payment_status='cancelled',
      accounting_status='not_prepared',handoff_status='not_ready',operational_remaining_amount=0,
      version_conflicting_invoice_ids='{}',version_review_refresh_pending=false,updated_at=now()
    where id=v_other.id;
    update public.finance_accountant_queue_v2 set status='cancelled',updated_at=now()
    where invoice_id=v_other.id and status in ('ready','returned');
    update public.finance_ai_actions_v2 set status='cancelled',updated_at=now()
    where invoice_id=v_other.id and status not in ('completed','cancelled');
    update public.finance_document_intake_queue set status='ignored',error_message=null,processed_at=now()
    where id=v_other.source_queue_id and invoice_id=v_other.id and status='needs_review';
    insert into public.finance_invoice_events(invoice_id,event_type,from_status,to_status,note,metadata,actor_user_id)
    values(v_other.id,'invoice_version_superseded',v_other.status,'cancelled',v_reason,
      jsonb_build_object('valid_invoice_id',v_keep.id,'budget_reversal_ids',v_reversals),auth.uid());
  end loop;

  update public.finance_received_invoices set version_conflicting_invoice_ids='{}',
    version_review_refresh_pending=v_reprocess is not null or v_keep.version_review_refresh_pending,
    processing_state=case when v_reprocess is not null then 'extracting' else processing_state end,updated_at=now()
  where id=v_keep.id;
  if v_reprocess is not null then
    update public.finance_document_intake_queue set status='queued',processed_at=null,error_message=null where id=v_reprocess;
  end if;
  insert into public.finance_invoice_events(invoice_id,event_type,note,metadata,actor_user_id)
  values(v_keep.id,'invoice_version_confirmed',v_reason,jsonb_build_object('archived_invoice_ids',v_losers),auth.uid());

  return jsonb_build_object('invoice_id',v_keep.id,'internal_number',v_keep.internal_number,'queue_id',v_reprocess);
end;
$$;

revoke all on function public.finance_invoice_version_lock_v1(text,text) from public,anon;
revoke all on function public.finance_flag_invoice_version_v1() from public,anon;
revoke all on function public.finance_block_conflicting_invoice_action_v1() from public,anon;
revoke all on function public.finance_block_conflicting_payment_item_v1() from public,anon;
revoke all on function public.finance_assert_payment_batch_invoice_versions_v1(bigint) from public,anon;
revoke all on function public.finance_check_recorded_batch_export_v1() from public,anon;
revoke all on function public.finance_invoice_version_blocked_v1(bigint,boolean) from public,anon;
grant execute on function public.finance_invoice_version_blocked_v1(bigint,boolean) to authenticated,service_role;
revoke all on function public.finance_resolve_invoice_version_v1(bigint,bigint,text) from public,anon;
grant execute on function public.finance_resolve_invoice_version_v1(bigint,bigint,text) to authenticated;
revoke all on function public.finance_list_invoice_version_reviews_v1() from public,anon;
grant execute on function public.finance_list_invoice_version_reviews_v1() to authenticated;

notify pgrst,'reload schema';
commit;
