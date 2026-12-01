begin;

-- Platební příkaz je pouze pracovní/exportní podklad. Skutečný stav úhrady
-- mění až potvrzený pohyb z banky (nebo jiný důkaz úhrady). Existující
-- příkazy se proto zobrazují jen jako upozornění a nesnižují dostupnou částku.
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

comment on view public.finance_payment_candidates_v1 is
  'Otevřené faktury a závazky. Příkazy jsou pouze informační upozornění a nikdy nesnižují částku dostupnou pro nový příkaz.';

create or replace function public.finance_refresh_payment_target_v1(
  p_target_kind text,
  p_target_id bigint
)
returns void
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_amount numeric(18,2):=0;
  v_last_paid date;
begin
  select coalesce(sum(m.matched_amount),0),max(t.booked_on)
    into v_amount,v_last_paid
  from public.finance_payment_matches m
  join public.finance_bank_transactions t on t.id=m.bank_transaction_id
  where m.status='confirmed'
    and ((p_target_kind='invoice' and m.invoice_id=p_target_id)
      or (p_target_kind='liability' and m.liability_id=p_target_id));

  if p_target_kind='invoice' then
    update public.finance_received_invoices i set
      bank_confirmed_amount=v_amount,
      bank_last_payment_at=v_last_paid,
      payment_evidence=case
        when v_amount>.01 and i.source_provider='money_s3' then 'mixed'
        when v_amount>.01 then 'bank'
        when i.source_provider='money_s3' then 'money_s3'
        else 'unknown'
      end,
      payment_status=case
        when abs(i.total_amount)<.01 then 'cancelled'
        when v_amount>=abs(i.total_amount)-.01 then 'paid'
        when v_amount>.01 then 'partially_paid'
        when coalesce(i.money_remaining_amount,abs(i.total_amount))<abs(i.total_amount)-.01 then 'partially_paid'
        else 'unpaid'
      end,
      operational_remaining_amount=greatest(abs(i.total_amount)-v_amount,0),
      paid_at=case when v_amount>=abs(i.total_amount)-.01 then v_last_paid else null end,
      status=case
        when abs(i.total_amount)<.01 then 'cancelled'
        when v_amount>=abs(i.total_amount)-.01 then 'settled'
        when i.status in ('in_payment_batch','settled') then 'ready_for_payment'
        else i.status
      end,
      updated_at=now()
    where i.id=p_target_id;
    if not found then raise exception 'Faktura nebyla nalezena.'; end if;
  elsif p_target_kind='liability' then
    update public.finance_liabilities l set
      bank_confirmed_amount=v_amount,
      bank_last_payment_at=v_last_paid,
      payment_status=case
        when abs(l.total_amount)<.01 then 'cancelled'
        when v_amount>=abs(l.actual_remaining_amount)-.01 then 'paid'
        when v_amount>.01 then 'partially_paid'
        when l.actual_remaining_amount<abs(l.total_amount)-.01 then 'partially_paid'
        else 'unpaid'
      end,
      updated_at=now()
    where l.id=p_target_id;
    if not found then raise exception 'Závazek nebyl nalezen.'; end if;
  else
    raise exception 'Neplatný typ cíle.';
  end if;
end;
$$;

create or replace function public.finance_create_payment_batch_v2(
  p_items jsonb,
  p_debtor_account text default '6544188002/5500',
  p_title text default null
)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_item jsonb; v_batch public.finance_payment_batches; v_number text;
  v_type text; v_id bigint; v_amount numeric(18,2); v_available numeric(18,2);
  v_account text; v_bank text; v_vs text; v_ks text; v_ss text; v_date date;
  v_name text; v_message text; v_count integer:=0; v_total numeric(18,2):=0;
  v_duplicate_warnings integer:=0; v_existing_count bigint;
begin
  if not public.finance_can_manage_v1() then raise exception 'Přístup odepřen.' using errcode='42501'; end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>500 then
    raise exception 'Vyberte 1 až 500 plateb.';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) x group by x->>'target_type',x->>'target_id' having count(*)>1) then
    raise exception 'Stejná faktura nebo závazek smí být v jednom příkazu jen jednou.';
  end if;
  if p_debtor_account<>'6544188002/5500' then raise exception 'Účet plátce musí být 6544188002/5500.'; end if;

  perform pg_advisory_xact_lock(hashtext('finance-payment-batch-'||to_char(current_date,'YYYY')));
  select 'HP-'||to_char(current_date,'YYYY')||'-'||lpad((count(*)+1)::text,4,'0') into v_number
  from public.finance_payment_batches where created_at>=date_trunc('year',now());
  insert into public.finance_payment_batches(batch_number,title,debtor_account,currency,requested_execution_date,status,bank_provider,created_by)
  values(v_number,coalesce(nullif(trim(p_title),''),'Platby '||to_char(current_date,'DD.MM.YYYY')),p_debtor_account,'CZK',current_date,'draft','raiffeisenbank',auth.uid())
  returning * into v_batch;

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
    if v_account !~ '^[0-9]{2,10}(-[0-9]{2,10})?$' and v_account !~ '^[0-9]{1,6}-[0-9]{2,10}$' then
      raise exception 'Neplatné číslo účtu příjemce u položky %.',v_name;
    end if;
    if v_bank !~ '^[0-9]{4}$' then raise exception 'Chybí čtyřmístný kód banky u položky %.',v_name; end if;

    select available_amount,active_order_count into v_available,v_existing_count
    from public.finance_payment_candidates_v1 where target_type=v_type and target_id=v_id;
    if v_available is null then raise exception 'Doklad % už není otevřený k úhradě.',v_id; end if;
    if v_amount>v_available+.01 then raise exception 'Částka překračuje skutečný zůstatek dokladu %.',v_id; end if;
    if coalesce(v_existing_count,0)>0 then v_duplicate_warnings:=v_duplicate_warnings+1; end if;

    if v_type='invoice' then
      insert into public.finance_payment_batch_items(batch_id,invoice_id,amount,creditor_account,creditor_name,creditor_bank_code,
        variable_symbol,constant_symbol,specific_symbol,message,status,source_kind,requested_execution_date)
      values(v_batch.id,v_id,v_amount,v_account,v_name,v_bank,v_vs,v_ks,v_ss,v_message,'prepared','olvend',v_date);
    elsif v_type='liability' then
      insert into public.finance_payment_batch_items(batch_id,liability_id,amount,creditor_account,creditor_name,creditor_bank_code,
        variable_symbol,constant_symbol,specific_symbol,message,status,source_kind,requested_execution_date)
      values(v_batch.id,v_id,v_amount,v_account,v_name,v_bank,v_vs,v_ks,v_ss,v_message,'prepared','olvend',v_date);
    else raise exception 'Neznámý typ placené položky.'; end if;
    v_count:=v_count+1; v_total:=v_total+v_amount;
  end loop;

  update public.finance_payment_batches set payment_count=v_count,total_amount=v_total,
    requested_execution_date=(select min(requested_execution_date) from public.finance_payment_batch_items where batch_id=v_batch.id),
    status='ready' where id=v_batch.id;
  return jsonb_build_object('id',v_batch.id,'batch_number',v_number,'payment_count',v_count,
    'total_amount',v_total,'status','ready','duplicate_warning_count',v_duplicate_warnings);
end;
$$;

create or replace function public.finance_update_payment_batch_v3(
  p_batch_id bigint,
  p_items jsonb,
  p_title text default null
)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_item jsonb; v_batch public.finance_payment_batches%rowtype; v_type text; v_id bigint;
  v_amount numeric(18,2); v_available numeric(18,2); v_account text; v_bank text;
  v_vs text; v_ks text; v_ss text; v_date date; v_name text; v_message text;
  v_count integer:=0; v_total numeric(18,2):=0; v_duplicate_warnings integer:=0; v_existing_count bigint;
begin
  if not public.finance_can_manage_v1() then raise exception 'Přístup odepřen.' using errcode='42501'; end if;
  select * into v_batch from public.finance_payment_batches where id=p_batch_id for update;
  if not found then raise exception 'Platební příkaz nebyl nalezen.'; end if;
  if v_batch.status not in ('draft','ready') then raise exception 'Příkaz ve stavu % už nelze měnit.',v_batch.status; end if;
  if exists(select 1 from public.finance_payment_batch_items where batch_id=p_batch_id and status in ('uploaded','authorized')) then
    raise exception 'Příkaz obsahuje platbu, která už byla nahrána nebo autorizována bankou.';
  end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>500 then
    raise exception 'Vyberte 1 až 500 plateb.';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) x group by x->>'target_type',x->>'target_id' having count(*)>1) then
    raise exception 'Stejná faktura nebo závazek smí být v jednom příkazu jen jednou.';
  end if;

  delete from public.finance_payment_batch_items where batch_id=p_batch_id and status='prepared';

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
    if v_account !~ '^[0-9]{2,10}(-[0-9]{2,10})?$' and v_account !~ '^[0-9]{1,6}-[0-9]{2,10}$' then
      raise exception 'Neplatné číslo účtu příjemce u položky %.',v_name;
    end if;
    if v_bank !~ '^[0-9]{4}$' then raise exception 'Chybí čtyřmístný kód banky u položky %.',v_name; end if;

    select available_amount,active_order_count into v_available,v_existing_count
    from public.finance_payment_candidates_v1 where target_type=v_type and target_id=v_id;
    if v_available is null then raise exception 'Doklad % už není otevřený k úhradě.',v_id; end if;
    if v_amount>v_available+.01 then raise exception 'Částka překračuje skutečný zůstatek dokladu %.',v_id; end if;
    if coalesce(v_existing_count,0)>0 then v_duplicate_warnings:=v_duplicate_warnings+1; end if;

    if v_type='invoice' then
      insert into public.finance_payment_batch_items(batch_id,invoice_id,amount,creditor_account,creditor_name,creditor_bank_code,
        variable_symbol,constant_symbol,specific_symbol,message,status,source_kind,requested_execution_date)
      values(p_batch_id,v_id,v_amount,v_account,v_name,v_bank,v_vs,v_ks,v_ss,v_message,'prepared','olvend',v_date);
    elsif v_type='liability' then
      insert into public.finance_payment_batch_items(batch_id,liability_id,amount,creditor_account,creditor_name,creditor_bank_code,
        variable_symbol,constant_symbol,specific_symbol,message,status,source_kind,requested_execution_date)
      values(p_batch_id,v_id,v_amount,v_account,v_name,v_bank,v_vs,v_ks,v_ss,v_message,'prepared','olvend',v_date);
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
  return jsonb_build_object('id',v_batch.id,'batch_number',v_batch.batch_number,'payment_count',v_count,
    'total_amount',v_total,'status',v_batch.status,'revision',v_batch.revision,
    'duplicate_warning_count',v_duplicate_warnings);
end;
$$;

-- Odstraníme staré stavové "zámky". Položky příkazů a jejich audit zůstávají.
do $$
declare v record;
begin
  for v in select id from public.finance_received_invoices
    where payment_status='ordered' or status='in_payment_batch'
  loop perform public.finance_refresh_payment_target_v1('invoice',v.id); end loop;
  for v in select id from public.finance_liabilities where payment_status='ordered'
  loop perform public.finance_refresh_payment_target_v1('liability',v.id); end loop;
end;
$$;

revoke all on function public.finance_create_payment_batch_v2(jsonb,text,text) from public,anon;
grant execute on function public.finance_create_payment_batch_v2(jsonb,text,text) to authenticated;
revoke all on function public.finance_update_payment_batch_v3(bigint,jsonb,text) from public,anon;
grant execute on function public.finance_update_payment_batch_v3(bigint,jsonb,text) to authenticated;

comment on function public.finance_create_payment_batch_v2(jsonb,text,text) is
  'Vytvoří exportní příkaz bez změny skutečného stavu úhrady. Další příkazy na stejný doklad jsou povolené s upozorněním.';
comment on function public.finance_update_payment_batch_v3(bigint,jsonb,text) is
  'Upraví neodeslaný příkaz bez zamykání faktur a závazků; skutečný stav určuje pouze důkaz úhrady.';

notify pgrst,'reload schema';
commit;
