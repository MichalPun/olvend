begin;

alter table public.finance_accounting_packages
  add column if not exists export_format_version text not null default 'olvend-money-fp-v1',
  add column if not exists money_xml_files text[] not null default '{}'::text[],
  add column if not exists manifest jsonb not null default '{}'::jsonb,
  add column if not exists download_count integer not null default 0;

alter table public.finance_accountant_queue_v2
  add column if not exists last_package_id bigint references public.finance_accounting_packages(id) on delete set null,
  add column if not exists last_packaged_at timestamptz;

create index if not exists finance_accountant_queue_package_idx
  on public.finance_accountant_queue_v2(last_package_id);

drop view if exists public.finance_accountant_workbench_v2;
create view public.finance_accountant_workbench_v2
with (security_invoker=true) as
select
  q.id queue_id,
  q.status queue_status,
  q.ready_at,
  q.taken_at,
  q.return_reason,
  q.completed_at,
  q.last_package_id,
  q.last_packaged_at,
  i.id invoice_id,
  i.internal_number,
  i.supplier_name,
  i.supplier_company_id,
  i.supplier_tax_id,
  i.document_number,
  i.document_type,
  i.issue_date,
  i.taxable_date,
  i.due_date,
  i.currency,
  i.exchange_rate,
  i.net_amount,
  i.vat_amount,
  i.total_amount,
  i.variable_symbol,
  i.constant_symbol,
  i.specific_symbol,
  i.category,
  i.category_key,
  i.cost_center,
  i.operational_summary,
  i.payment_status,
  i.paid_at,
  i.accountant_note,
  a.file_name attachment_name,
  a.storage_bucket attachment_bucket,
  a.storage_path attachment_path,
  a.mime_type attachment_mime_type,
  a.size_bytes attachment_size_bytes,
  a.sha256 attachment_sha256,
  coalesce((select count(*) from public.finance_invoice_lines_v2 l where l.invoice_id=i.id),0) line_count
from public.finance_accountant_queue_v2 q
join public.finance_received_invoices i on i.id=q.invoice_id
left join lateral (
  select x.file_name,x.storage_bucket,x.storage_path,x.mime_type,x.size_bytes,x.sha256
  from public.finance_invoice_attachments x
  where x.invoice_id=i.id and x.kind='original'
  order by x.id
  limit 1
) a on true;

create or replace function public.finance_get_accounting_package_v1(p_package_id bigint)
returns jsonb
language sql
stable
security definer
set search_path=public,pg_temp
as $$
  select case when public.finance_portal_scope_v1() is not null then jsonb_build_object(
    'package',to_jsonb(p),
    'documents',coalesce((select jsonb_agg(jsonb_build_object(
      'id',i.id,
      'internal_number',i.internal_number,
      'supplier_name',i.supplier_name,
      'supplier_company_id',i.supplier_company_id,
      'supplier_tax_id',i.supplier_tax_id,
      'document_number',i.document_number,
      'issue_date',i.issue_date,
      'taxable_date',i.taxable_date,
      'due_date',i.due_date,
      'currency',i.currency,
      'exchange_rate',i.exchange_rate,
      'net_amount',i.net_amount,
      'vat_amount',i.vat_amount,
      'total_amount',i.total_amount,
      'variable_symbol',i.variable_symbol,
      'category',i.category,
      'operational_summary',i.operational_summary,
      'cost_center',i.cost_center,
      'payment_status',i.payment_status,
      'paid_at',i.paid_at,
      'accountant_note',i.accountant_note,
      'attachment',jsonb_build_object('file_name',a.file_name,'sha256',a.sha256,'mime_type',a.mime_type)
    ) order by coalesce(i.taxable_date,i.issue_date),i.internal_number)
    from public.finance_accounting_package_items pi
    join public.finance_received_invoices i on i.id=pi.invoice_id
    left join lateral (
      select x.file_name,x.sha256,x.mime_type
      from public.finance_invoice_attachments x
      where x.invoice_id=i.id and x.kind='original'
      order by x.id limit 1
    ) a on true
    where pi.package_id=p.id), '[]'::jsonb)
  ) else null end
  from public.finance_accounting_packages p
  where p.id=p_package_id and p.status<>'draft';
$$;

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

create or replace function public.finance_accountant_package_downloaded_v2(p_package_id bigint)
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare v_package public.finance_accounting_packages;
begin
  if public.finance_portal_scope_v1() is null then
    raise exception 'Přístup odepřen.' using errcode='42501';
  end if;
  update public.finance_accounting_packages
  set status=case when status='ready' then 'downloaded' else status end,
      first_downloaded_at=coalesce(first_downloaded_at,now()),
      download_count=download_count+1
  where id=p_package_id and status<>'draft'
  returning * into v_package;
  if v_package.id is null then raise exception 'Balíček nebyl nalezen.'; end if;
  return jsonb_build_object(
    'id',v_package.id,'status',v_package.status,'storage_path',v_package.storage_path,
    'file_name',v_package.package_number||'.zip','download_count',v_package.download_count
  );
end;
$$;

grant select on table public.finance_accountant_workbench_v2 to authenticated,service_role;
grant select on table public.finance_accounting_packages,public.finance_accounting_package_items to service_role;

revoke all on function public.finance_finalize_accounting_package_v2(text,date,date,bigint[],text,text,text[],jsonb,uuid) from public,anon,authenticated;
grant execute on function public.finance_finalize_accounting_package_v2(text,date,date,bigint[],text,text,text[],jsonb,uuid) to service_role;
revoke all on function public.finance_accountant_package_downloaded_v2(bigint) from public,anon;
grant execute on function public.finance_accountant_package_downloaded_v2(bigint) to authenticated,service_role;

comment on function public.finance_finalize_accounting_package_v2 is
  'Atomicky uzavře účetní ZIP, zapíše jeho obsah a označí připravené faktury jako převzaté účetní.';
comment on function public.finance_accountant_package_downloaded_v2 is
  'Zapíše audit stažení účetního balíčku a vrátí jeho privátní cestu.';

commit;
