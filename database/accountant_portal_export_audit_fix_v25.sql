begin;

create or replace function public.finance_finalize_accounting_package_v2(
  p_package_number text,
  p_period_start date,
  p_period_end date,
  p_invoice_ids bigint[],
  p_storage_path text,
  p_sha256 text,
  p_money_xml_files text[],
  p_manifest jsonb,
  p_created_by uuid default null
) returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_package public.finance_accounting_packages;
  v_expected integer;
  v_ready integer;
  v_net numeric(18,2);
  v_vat numeric(18,2);
  v_gross numeric(18,2);
begin
  if coalesce(auth.role(),'') <> 'service_role' then
    raise exception 'Přístup odepřen.' using errcode='42501';
  end if;
  if coalesce(array_length(p_invoice_ids,1),0)=0 then
    raise exception 'Balíček neobsahuje žádné faktury.';
  end if;
  if nullif(trim(p_package_number),'') is null or nullif(trim(p_storage_path),'') is null then
    raise exception 'Chybí číslo nebo cesta balíčku.';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end < p_period_start then
    raise exception 'Neplatné období balíčku.';
  end if;
  if p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Neplatný kontrolní součet balíčku.';
  end if;

  select count(distinct u.invoice_id) into v_expected
  from unnest(p_invoice_ids) as u(invoice_id);

  perform 1
  from public.finance_accountant_queue_v2 q
  where q.invoice_id=any(p_invoice_ids)
  for update;

  select count(*),coalesce(sum(i.net_amount*i.exchange_rate),0),coalesce(sum(i.vat_amount*i.exchange_rate),0),coalesce(sum(i.total_amount*i.exchange_rate),0)
  into v_ready,v_net,v_vat,v_gross
  from public.finance_accountant_queue_v2 q
  join public.finance_received_invoices i on i.id=q.invoice_id
  where q.invoice_id=any(p_invoice_ids) and q.status='ready';

  if v_ready<>v_expected then
    raise exception 'Některý doklad už není připravený nebo byl mezitím převzat.';
  end if;

  insert into public.finance_accounting_packages(
    package_number,period_start,period_end,status,document_count,
    net_total,vat_total,gross_total,storage_path,sha256,created_by,
    export_format_version,money_xml_files,manifest
  ) values(
    trim(p_package_number),p_period_start,p_period_end,'ready',v_expected,
    round(v_net,2),round(v_vat,2),round(v_gross,2),trim(p_storage_path),p_sha256,p_created_by,
    'olvend-money-fp-v1',coalesce(p_money_xml_files,'{}'::text[]),coalesce(p_manifest,'{}'::jsonb)
  ) returning * into v_package;

  insert into public.finance_accounting_package_items(package_id,invoice_id,status)
  select v_package.id,u.invoice_id,'included'
  from unnest(p_invoice_ids) as u(invoice_id)
  on conflict(package_id,invoice_id) do nothing;

  update public.finance_accountant_queue_v2
  set status='taken',taken_at=coalesce(taken_at,now()),taken_by=coalesce(taken_by,p_created_by),
      last_package_id=v_package.id,last_packaged_at=now(),updated_at=now()
  where invoice_id=any(p_invoice_ids) and status='ready';

  update public.finance_received_invoices
  set processing_state='accountant_taken',accountant_taken_at=coalesce(accountant_taken_at,now()),
      accountant_taken_by=coalesce(accountant_taken_by,p_created_by),handoff_status='packaged',updated_at=now()
  where id=any(p_invoice_ids) and processing_state='accountant_ready';

  insert into public.finance_invoice_events(invoice_id,event_type,note,metadata,actor_user_id)
  select u.invoice_id,'accountant_package_created',
    'Doklad byl zařazen do účetního balíčku '||v_package.package_number||'.',
    jsonb_build_object('package_id',v_package.id,'package_number',v_package.package_number),
    p_created_by
  from unnest(p_invoice_ids) as u(invoice_id);

  return jsonb_build_object(
    'id',v_package.id,
    'package_number',v_package.package_number,
    'document_count',v_package.document_count,
    'net_total',v_package.net_total,
    'vat_total',v_package.vat_total,
    'gross_total',v_package.gross_total,
    'status',v_package.status,
    'storage_path',v_package.storage_path
  );
end;
$$;

revoke all on function public.finance_finalize_accounting_package_v2(text,date,date,bigint[],text,text,text[],jsonb,uuid) from public,anon,authenticated;
grant execute on function public.finance_finalize_accounting_package_v2(text,date,date,bigint[],text,text,text[],jsonb,uuid) to service_role;

comment on function public.finance_finalize_accounting_package_v2 is
  'Atomicky uzavře účetní ZIP, zapíše jeho obsah a označí připravené faktury jako převzaté účetní.';

commit;
