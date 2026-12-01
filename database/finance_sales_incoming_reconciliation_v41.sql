begin;

alter table public.sales_documents
  add column if not exists variable_symbol text,
  add column if not exists due_date date,
  add column if not exists bank_confirmed_amount numeric(18,2) not null default 0,
  add column if not exists bank_last_payment_at date,
  add column if not exists paid_at timestamptz;

alter table public.sales_documents drop constraint if exists sales_documents_status_check;
alter table public.sales_documents
  add constraint sales_documents_status_check
  check(status in ('draft','issued','partially_paid','cancelled','paid'));

create or replace function public.finance_sales_document_meta_v1(p_note text)
returns jsonb
language plpgsql
immutable
set search_path=public,pg_temp
as $$
declare
  v_encoded text;
begin
  v_encoded:=(regexp_match(coalesce(p_note,''),'\[meta:([^]]+)\]'))[1];
  if v_encoded is null then return '{}'::jsonb; end if;
  return convert_from(decode(regexp_replace(v_encoded,'\s','','g'),'base64'),'UTF8')::jsonb;
exception when others then
  return '{}'::jsonb;
end;
$$;

update public.sales_documents d set
  variable_symbol=coalesce(nullif(d.variable_symbol,''),nullif(public.finance_sales_document_meta_v1(d.note)->>'variableSymbol','')),
  due_date=coalesce(d.due_date,nullif(public.finance_sales_document_meta_v1(d.note)->>'dueDate','')::date)
where coalesce(d.variable_symbol,'')=''
   or d.due_date is null;

create or replace function public.finance_sync_sales_document_payment_fields_v1()
returns trigger
language plpgsql
set search_path=public,pg_temp
as $$
declare v_meta jsonb;
begin
  v_meta:=public.finance_sales_document_meta_v1(new.note);
  new.variable_symbol:=coalesce(nullif(new.variable_symbol,''),nullif(v_meta->>'variableSymbol',''));
  new.due_date:=coalesce(new.due_date,nullif(v_meta->>'dueDate','')::date);
  return new;
exception when others then
  return new;
end;
$$;

drop trigger if exists finance_sync_sales_document_payment_fields_v1 on public.sales_documents;
create trigger finance_sync_sales_document_payment_fields_v1
before insert or update of note,variable_symbol,due_date on public.sales_documents
for each row execute function public.finance_sync_sales_document_payment_fields_v1();

alter table public.finance_payment_matches
  add column if not exists sales_document_id bigint references public.sales_documents(id) on delete restrict;

alter table public.finance_payment_matches drop constraint if exists finance_payment_matches_target_check;
alter table public.finance_payment_matches
  add constraint finance_payment_matches_target_check
  check(num_nonnulls(invoice_id,liability_id,sales_document_id)=1);

create unique index if not exists finance_payment_matches_sales_document_uidx
  on public.finance_payment_matches(sales_document_id,bank_transaction_id)
  where sales_document_id is not null;

create or replace function public.finance_refresh_sales_document_payment_v1(p_sales_document_id bigint)
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_paid numeric(18,2);
  v_last date;
  v_row public.sales_documents%rowtype;
begin
  select coalesce(sum(coalesce(m.target_amount,m.matched_amount)),0),max(t.booked_on)
    into v_paid,v_last
  from public.finance_payment_matches m
  join public.finance_bank_transactions t on t.id=m.bank_transaction_id
  where m.sales_document_id=p_sales_document_id and m.status='confirmed';

  update public.sales_documents d set
    bank_confirmed_amount=v_paid,
    bank_last_payment_at=v_last,
    status=case
      when d.status in ('cancelled','draft') then d.status
      when v_paid>=abs(coalesce(d.total_amount,0))-.01 then 'paid'
      when v_paid>.01 then 'partially_paid'
      else 'issued' end,
    paid_at=case when v_paid>=abs(coalesce(d.total_amount,0))-.01 then coalesce(d.paid_at,v_last::timestamptz) else null end,
    updated_at=now()
  where d.id=p_sales_document_id
  returning * into v_row;

  if not found then raise exception 'Vystavený doklad nebyl nalezen.'; end if;
  return jsonb_build_object(
    'sales_document_id',v_row.id,
    'status',v_row.status,
    'bank_confirmed_amount',v_row.bank_confirmed_amount,
    'remaining_amount',greatest(abs(coalesce(v_row.total_amount,0))-v_row.bank_confirmed_amount,0)
  );
end;
$$;

create or replace function public.finance_reconcile_incoming_sales_v1(p_import_sha256 text default null)
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_tx record;
  v_sales_document_id bigint;
  v_candidate_count integer;
  v_remaining numeric(18,2);
  v_inserted integer;
  v_matches integer:=0;
begin
  if auth.uid() is not null and not public.finance_can_manage_v1() then
    raise exception 'Přístup odepřen.' using errcode='42501';
  end if;
  if p_import_sha256 is not null and p_import_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'Neplatný SHA-256 otisk.';
  end if;

  for v_tx in
    select t.*
    from public.finance_bank_transactions t
    where t.amount>0
      and (p_import_sha256 is null or t.raw_payload->>'import_sha256'=p_import_sha256)
      and coalesce(regexp_replace(t.variable_symbol,'^0+',''),'')<>''
      and not exists(
        select 1 from public.finance_payment_matches m
        where m.bank_transaction_id=t.id and m.status='confirmed'
      )
    order by t.booked_on,t.id
  loop
    select count(*),min(x.id),min(x.remaining_amount)
      into v_candidate_count,v_sales_document_id,v_remaining
    from (
      select d.id,greatest(abs(coalesce(d.total_amount,0))-coalesce(d.bank_confirmed_amount,0),0) remaining_amount
      from public.sales_documents d
      where d.document_type in ('invoice','advance_invoice')
        and d.status in ('issued','partially_paid')
        and upper(coalesce(d.currency,'CZK'))=upper(coalesce(v_tx.currency,'CZK'))
        and coalesce(regexp_replace(d.variable_symbol,'^0+',''),'')=
            coalesce(regexp_replace(v_tx.variable_symbol,'^0+',''),'')
        and greatest(abs(coalesce(d.total_amount,0))-coalesce(d.bank_confirmed_amount,0),0)>.01
        and v_tx.amount<=greatest(abs(coalesce(d.total_amount,0))-coalesce(d.bank_confirmed_amount,0),0)+.01
    ) x;

    if v_candidate_count=1 then
      insert into public.finance_payment_matches(
        sales_document_id,bank_transaction_id,matched_amount,bank_amount,bank_currency,
        target_amount,target_currency,match_method,confidence,status,confirmed_at,note
      ) values(
        v_sales_document_id,v_tx.id,v_tx.amount,v_tx.amount,upper(v_tx.currency),
        v_tx.amount,upper(v_tx.currency),'exact_vs',100,'confirmed',now(),
        'Automaticky: příchozí platba má jednoznačný variabilní symbol vystavené faktury.'
      ) on conflict do nothing;
      get diagnostics v_inserted=row_count;
      if v_inserted=1 then
        perform public.finance_refresh_sales_document_payment_v1(v_sales_document_id);
        v_matches:=v_matches+1;
      end if;
    end if;
  end loop;

  return jsonb_build_object('sales_invoice_matches',v_matches,'import_sha256',p_import_sha256);
end;
$$;

create or replace view public.finance_bank_transaction_overview_v1
with (security_invoker=true) as
select
  t.id,t.provider,t.account_id,t.external_id,t.booked_on,t.value_on,t.amount,t.currency,
  t.counterparty_name,t.counterparty_account,t.variable_symbol,t.message,t.raw_payload,t.imported_at,
  t.statement_number,t.booking_code,t.counterparty_bank_code,t.source_file_name,t.source_file_sha256,t.source_sequence,
  coalesce(x.bank_matched_amount,0)::numeric(18,2) as matched_amount,
  case when t.amount<0 then greatest(abs(t.amount)-coalesce(x.bank_matched_amount,0),0) else 0 end::numeric(18,2) as remaining_to_match,
  case
    when t.amount>=0 then 'income'
    when coalesce(x.bank_matched_amount,0)<.01 then 'review'
    when coalesce(x.bank_matched_amount,0)<abs(t.amount)-.01 then 'partial_review'
    else 'matched'
  end as match_state,
  case
    when t.amount>=0 or coalesce(x.bank_matched_amount,0)>=abs(t.amount)-.01 then null
    when coalesce(x.bank_matched_amount,0)>.01 then 'Část platby zatím není přiřazena k dokladu.'
    when lower(concat_ws(' ',t.counterparty_name,t.message)) ~ '(card|karta|platba kartou|webnode|elevenlabs|profikutil)'
      then 'Karetní platba bez jednoznačně přiřazeného dokladu.'
    when coalesce(t.variable_symbol,'')='' then 'Chybí variabilní symbol a nebyla nalezena jednoznačná vazba.'
    else 'Nebyl nalezen jediný doklad se shodným VS, účtem a částkou.'
  end as review_reason,
  coalesce(x.targets,'[]'::jsonb) as matched_targets
from public.finance_bank_transactions t
left join lateral(
  select
    sum(coalesce(m.bank_amount,m.matched_amount)) as bank_matched_amount,
    jsonb_agg(jsonb_build_object(
      'match_id',m.id,
      'kind',case when m.invoice_id is not null then 'invoice' when m.liability_id is not null then 'liability' else 'sales_invoice' end,
      'target_id',coalesce(m.invoice_id,m.liability_id,m.sales_document_id),
      'number',coalesce(i.internal_number,l.internal_number,(regexp_match(coalesce(s.note,''),'\[rada:([^]]+)\]'))[1]),
      'name',coalesce(i.supplier_name,l.payee_name,l.description,s.customer_name),
      'amount',coalesce(m.target_amount,m.matched_amount),
      'currency',coalesce(m.target_currency,i.currency,l.currency,s.currency,t.currency),
      'bank_amount',coalesce(m.bank_amount,m.matched_amount),
      'bank_currency',coalesce(m.bank_currency,t.currency),
      'method',m.match_method,
      'note',m.note
    ) order by m.id) as targets
  from public.finance_payment_matches m
  left join public.finance_received_invoices i on i.id=m.invoice_id
  left join public.finance_liabilities l on l.id=m.liability_id
  left join public.sales_documents s on s.id=m.sales_document_id
  where m.bank_transaction_id=t.id and m.status='confirmed'
) x on true;

select public.finance_reconcile_incoming_sales_v1(null);

revoke all on function public.finance_sales_document_meta_v1(text) from public,anon;
revoke all on function public.finance_refresh_sales_document_payment_v1(bigint) from public,anon,authenticated;
revoke all on function public.finance_reconcile_incoming_sales_v1(text) from public,anon;
grant execute on function public.finance_sales_document_meta_v1(text) to authenticated,service_role;
grant execute on function public.finance_refresh_sales_document_payment_v1(bigint) to service_role;
grant execute on function public.finance_reconcile_incoming_sales_v1(text) to authenticated,service_role;
grant select on public.finance_bank_transaction_overview_v1 to authenticated;

comment on function public.finance_reconcile_incoming_sales_v1(text) is
  'Přiřadí jednoznačné příchozí bankovní platby podle VS a měny k vystaveným fakturám, včetně částečných úhrad.';

notify pgrst,'reload schema';
commit;
