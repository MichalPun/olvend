begin;

-- Jedna faktura může být ve stejné dávce nejprve částečně provedena a poté
-- znovu přidána se zbytkem. Unikátní je pouze dosud aktivní položka.
alter table public.finance_payment_batch_items
  drop constraint if exists finance_payment_batch_items_batch_id_invoice_id_key;
drop index if exists public.finance_payment_batch_items_invoice_uidx;
drop index if exists public.finance_payment_batch_items_liability_uidx;
create unique index if not exists finance_payment_batch_items_active_invoice_uidx
  on public.finance_payment_batch_items(batch_id,invoice_id)
  where invoice_id is not null and status not in ('processed','rejected','cancelled');
create unique index if not exists finance_payment_batch_items_active_liability_uidx
  on public.finance_payment_batch_items(batch_id,liability_id)
  where liability_id is not null and status not in ('processed','rejected','cancelled');

create or replace function public.finance_get_payment_batch_export_v1(p_batch_id bigint)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  select case when public.finance_can_manage_v1() then jsonb_build_object(
    'batch',to_jsonb(b),
    'items',coalesce((select jsonb_agg(to_jsonb(i) order by i.requested_execution_date,i.id)
      from public.finance_payment_batch_items i
      where i.batch_id=b.id and i.status not in ('processed','rejected','cancelled')),'[]'::jsonb)
  ) else null end
  from public.finance_payment_batches b where b.id=p_batch_id;
$$;

create or replace function public.finance_update_payment_batch_v3(
  p_batch_id bigint,
  p_items jsonb,
  p_title text default null
)
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_item jsonb; v_batch public.finance_payment_batches%rowtype; v_type text; v_id bigint;
  v_amount numeric(18,2); v_available numeric(18,2); v_account text; v_bank text;
  v_vs text; v_ks text; v_ss text; v_date date; v_name text; v_message text;
  v_count integer:=0; v_total numeric(18,2):=0; v_old record;
  v_invoice_ids bigint[]:='{}'::bigint[]; v_liability_ids bigint[]:='{}'::bigint[];
begin
  if not public.finance_can_manage_v1() then raise exception 'Přístup odepřen.' using errcode='42501'; end if;
  select * into v_batch from public.finance_payment_batches where id=p_batch_id for update;
  if not found then raise exception 'Platební příkaz nebyl nalezen.'; end if;
  if v_batch.status not in ('draft','ready') then
    raise exception 'Příkaz ve stavu % už nelze měnit. Nejprve musí být připravený, ne odeslaný do banky.',v_batch.status;
  end if;
  if exists(select 1 from public.finance_payment_batch_items where batch_id=p_batch_id and status in ('uploaded','authorized')) then
    raise exception 'Příkaz obsahuje platbu, která už byla nahrána nebo autorizována bankou.';
  end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>500 then
    raise exception 'Vyberte 1 až 500 plateb.';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) x group by x->>'target_type',x->>'target_id' having count(*)>1) then
    raise exception 'Stejná faktura nebo závazek nesmí být v příkazu dvakrát.';
  end if;

  for v_old in select distinct invoice_id,liability_id from public.finance_payment_batch_items where batch_id=p_batch_id loop
    if v_old.invoice_id is not null then v_invoice_ids:=array_append(v_invoice_ids,v_old.invoice_id); end if;
    if v_old.liability_id is not null then v_liability_ids:=array_append(v_liability_ids,v_old.liability_id); end if;
  end loop;
  delete from public.finance_payment_batch_items where batch_id=p_batch_id and status='prepared';
  foreach v_id in array v_invoice_ids loop perform public.finance_refresh_payment_target_v1('invoice',v_id); end loop;
  foreach v_id in array v_liability_ids loop perform public.finance_refresh_payment_target_v1('liability',v_id); end loop;

  for v_item in select value from jsonb_array_elements(p_items) loop
    v_type:=v_item->>'target_type'; v_id:=(v_item->>'target_id')::bigint;
    v_amount:=round((v_item->>'amount')::numeric,2);
    v_account:=regexp_replace(split_part(coalesce(v_item->>'bank_account',''), '/', 1),'\s','','g');
    v_bank:=public.finance_digits_v1(coalesce(v_item->>'bank_code',split_part(coalesce(v_item->>'bank_account',''), '/', 2)),4);
    v_vs:=public.finance_digits_v1(v_item->>'variable_symbol',10);
    v_ks:=public.finance_digits_v1(v_item->>'constant_symbol',4);
    v_ss:=public.finance_digits_v1(v_item->>'specific_symbol',10);
    v_date:=coalesce(nullif(v_item->>'execution_date','')::date,current_date);
    v_name:=left(coalesce(nullif(trim(v_item->>'payee_name'),''),'Příjemce'),140);
    v_message:=left(coalesce(nullif(trim(v_item->>'message'),''),v_name),140);
    if v_amount<=0 then raise exception 'Částka musí být vyšší než nula.'; end if;
    if v_date<current_date then raise exception 'Datum splatnosti nesmí být v minulosti.'; end if;
    if v_account !~ '^[0-9]{2,10}(-[0-9]{2,10})?$' and v_account !~ '^[0-9]{1,6}-[0-9]{2,10}$' then raise exception 'Neplatné číslo účtu příjemce u položky %.',v_name; end if;
    if v_bank !~ '^[0-9]{4}$' then raise exception 'Chybí čtyřmístný kód banky u položky %.',v_name; end if;
    if v_type='invoice' then
      perform 1 from public.finance_received_invoices where id=v_id for update;
      select available_amount into v_available from public.finance_payment_candidates_v1 where target_type='invoice' and target_id=v_id;
      if v_available is null or v_amount>v_available+.01 then raise exception 'Částka překračuje zbývající částku faktury %.',v_id; end if;
      insert into public.finance_payment_batch_items(batch_id,invoice_id,amount,creditor_account,creditor_name,creditor_bank_code,variable_symbol,constant_symbol,specific_symbol,message,status,source_kind,requested_execution_date)
      values(p_batch_id,v_id,v_amount,v_account,v_name,v_bank,v_vs,v_ks,v_ss,v_message,'prepared','olvend',v_date);
      update public.finance_received_invoices set status='in_payment_batch',payment_status='ordered',updated_at=now() where id=v_id;
    elsif v_type='liability' then
      perform 1 from public.finance_liabilities where id=v_id for update;
      select available_amount into v_available from public.finance_payment_candidates_v1 where target_type='liability' and target_id=v_id;
      if v_available is null or v_amount>v_available+.01 then raise exception 'Částka překračuje zbývající částku závazku %.',v_id; end if;
      insert into public.finance_payment_batch_items(batch_id,liability_id,amount,creditor_account,creditor_name,creditor_bank_code,variable_symbol,constant_symbol,specific_symbol,message,status,source_kind,requested_execution_date)
      values(p_batch_id,v_id,v_amount,v_account,v_name,v_bank,v_vs,v_ks,v_ss,v_message,'prepared','olvend',v_date);
      update public.finance_liabilities set payment_status='ordered',updated_at=now() where id=v_id;
    else raise exception 'Neznámý typ placené položky.'; end if;
    v_count:=v_count+1; v_total:=v_total+v_amount;
  end loop;
  update public.finance_payment_batches set
    title=coalesce(nullif(trim(p_title),''),title,'Platby '||to_char(current_date,'DD.MM.YYYY')),
    payment_count=v_count,total_amount=v_total,
    requested_execution_date=(select min(requested_execution_date) from public.finance_payment_batch_items where batch_id=p_batch_id and status='prepared'),
    status='ready',exported_at=null,export_format=null,export_file_name=null,export_sha256=null,
    revision=coalesce(revision,1)+1,updated_at=now(),updated_by=auth.uid()
  where id=p_batch_id returning * into v_batch;
  return jsonb_build_object('id',v_batch.id,'batch_number',v_batch.batch_number,'payment_count',v_count,'total_amount',v_total,'status',v_batch.status,'revision',v_batch.revision);
end;
$$;

create or replace function public.finance_cancel_payment_batch_v4(p_batch_id bigint,p_reason text default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_batch public.finance_payment_batches%rowtype; v_target record;
begin
  if not public.finance_can_manage_v1() then raise exception 'Přístup odepřen.' using errcode='42501'; end if;
  select * into v_batch from public.finance_payment_batches where id=p_batch_id for update;
  if not found then raise exception 'Platební příkaz nebyl nalezen.'; end if;
  if v_batch.status not in ('draft','ready') then raise exception 'Příkaz ve stavu % nelze uvolnit.',v_batch.status; end if;
  if exists(select 1 from public.finance_payment_batch_items where batch_id=p_batch_id and status in ('uploaded','authorized')) then
    raise exception 'Příkaz obsahuje platbu, která už byla nahrána nebo autorizována bankou.';
  end if;
  for v_target in select distinct invoice_id,liability_id from public.finance_payment_batch_items where batch_id=p_batch_id and status='prepared' loop
    update public.finance_payment_batch_items set status='cancelled' where batch_id=p_batch_id and status='prepared';
    if v_target.invoice_id is not null then perform public.finance_refresh_payment_target_v1('invoice',v_target.invoice_id);
    elsif v_target.liability_id is not null then perform public.finance_refresh_payment_target_v1('liability',v_target.liability_id); end if;
  end loop;
  update public.finance_payment_batches set
    status=case when exists(select 1 from public.finance_payment_batch_items i where i.batch_id=p_batch_id and i.status='processed') then 'processed' else 'cancelled' end,
    title=concat_ws(' · ',title,'Nevyřízený zbytek zrušen: '||coalesce(nullif(trim(p_reason),''),'příkaz nebyl odeslán do banky')),
    updated_at=now(),updated_by=auth.uid()
  where id=p_batch_id returning * into v_batch;
  return jsonb_build_object('ok',true,'id',v_batch.id,'batch_number',v_batch.batch_number,'status',v_batch.status);
end;
$$;

revoke all on function public.finance_update_payment_batch_v3(bigint,jsonb,text) from public,anon;
grant execute on function public.finance_update_payment_batch_v3(bigint,jsonb,text) to authenticated;
revoke all on function public.finance_cancel_payment_batch_v4(bigint,text) from public,anon;
grant execute on function public.finance_cancel_payment_batch_v4(bigint,text) to authenticated;
revoke all on function public.finance_get_payment_batch_export_v1(bigint) from public,anon;
grant execute on function public.finance_get_payment_batch_export_v1(bigint) to authenticated;

notify pgrst,'reload schema';
commit;
