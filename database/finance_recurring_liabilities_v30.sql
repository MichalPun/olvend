begin;

-- Pravidelné závazky jsou v jedné agendě s ostatními závazky, ale jejich
-- automatika smí vytvořit pouze otevřený závazek. Bankovní příkaz vzniká
-- vždy až samostatnou vědomou akcí uživatele.
alter table public.finance_liabilities
  drop constraint if exists finance_liabilities_source_provider_check;
alter table public.finance_liabilities
  add constraint finance_liabilities_source_provider_check
  check(source_provider in ('money_s3','manual','api','payment_instruction','bank_transaction','card_settlement','recurring_commitment'));

alter table public.finance_recurring_commitments_v2
  add column if not exists liability_lead_days integer not null default 30;
alter table public.finance_recurring_commitments_v2
  drop constraint if exists finance_recurring_commitments_liability_lead_days_check;
alter table public.finance_recurring_commitments_v2
  add constraint finance_recurring_commitments_liability_lead_days_check
  check(liability_lead_days between 0 and 365);

alter table public.finance_expected_obligations_v2
  add column if not exists liability_id bigint references public.finance_liabilities(id) on delete restrict;
create unique index if not exists finance_expected_obligations_liability_uidx
  on public.finance_expected_obligations_v2(liability_id) where liability_id is not null;

create or replace function public.finance_operational_manage_v2()
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
  select coalesce(auth.role(),'')='service_role'
    or session_user in ('postgres','supabase_admin')
    or exists(
      select 1 from public.employees e
      where e.auth_user_id=auth.uid() and e.active is distinct from false
        and lower(coalesce(e.role,'')) ~ '(admin|manager|manaž|manaz|vedouc|majitel|finance)'
    );
$$;

create or replace function public.finance_materialize_recurring_v2(p_until date default (current_date+120))
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v public.finance_recurring_commitments_v2;
  v_obligation record;
  v_due date;
  v_next date;
  v_step integer;
  v_inserted integer:=0;
  v_liabilities integer:=0;
  v_last date;
  v_liability_id bigint;
  v_payment_status text;
begin
  if not public.finance_operational_manage_v2() then raise exception 'Přístup odepřen.' using errcode='42501'; end if;
  if p_until>current_date+730 then raise exception 'Výhled může být nejvýše 730 dnů.'; end if;

  update public.finance_expected_obligations_v2 o
  set status='document_missing',updated_at=now()
  from public.finance_recurring_commitments_v2 c
  where c.id=o.commitment_id and c.active and c.requires_document
    and o.status='expected' and o.invoice_id is null and o.due_date<current_date;

  for v in select * from public.finance_recurring_commitments_v2 where active and next_due_on<=p_until order by id loop
    v_step:=case v.frequency when 'monthly' then 1 when 'quarterly' then 3 when 'semiannual' then 6 when 'annual' then 12 else v.every_n_months end;
    v_due:=v.next_due_on;
    v_last:=null;
    while v_due<=least(p_until,current_date+v.materialize_days_ahead) and (v.ends_on is null or v_due<=v.ends_on) loop
      insert into public.finance_expected_obligations_v2(commitment_id,due_date,expected_amount,currency,status,note)
      values(v.id,v_due,v.amount,v.currency,case when v.requires_document and v_due<current_date then 'document_missing' else 'expected' end,v.note)
      on conflict(commitment_id,due_date) do update set
        expected_amount=excluded.expected_amount,currency=excluded.currency,note=excluded.note,
        status=case
          when finance_expected_obligations_v2.status in ('matched','confirmed','paid') then finance_expected_obligations_v2.status
          else excluded.status end,
        updated_at=now();
      if found then v_inserted:=v_inserted+1; end if;
      v_last:=v_due;
      v_next:=(v_due+make_interval(months=>v_step))::date;
      if v.due_day is not null then
        v_next:=make_date(extract(year from v_next)::integer,extract(month from v_next)::integer,
          least(v.due_day,extract(day from (date_trunc('month',v_next)+interval '1 month - 1 day'))::integer));
      end if;
      v_due:=v_next;
    end loop;
    if v_last is not null then
      update public.finance_recurring_commitments_v2 set next_due_on=v_due,updated_at=now() where id=v.id;
    end if;
  end loop;

  for v_obligation in
    select o.*,c.name,c.commitment_type,c.supplier_name,c.category_key,c.payment_details,c.note commitment_note,
      coalesce(cat.label,case c.commitment_type
        when 'loan_installment' then 'Splátky a financování' when 'leasing' then 'Splátky a financování'
        when 'rent' then 'Nájem a provoz' when 'insurance' then 'Pojištění a odvody'
        when 'tax' then 'Daně' else 'Ostatní závazky' end) category_label
    from public.finance_expected_obligations_v2 o
    join public.finance_recurring_commitments_v2 c on c.id=o.commitment_id
    left join public.finance_categories_v2 cat on cat.category_key=c.category_key
    where c.active and not c.requires_document and o.invoice_id is null
      and o.status in ('expected','confirmed')
      and o.due_date<=current_date+c.liability_lead_days
      and (c.ends_on is null or o.due_date<=c.ends_on)
    order by o.due_date,o.id
  loop
    insert into public.finance_liabilities(
      source_provider,source_external_id,internal_number,description,category,issue_date,due_date,received_date,currency,
      total_amount,actual_remaining_amount,orderable_remaining_amount,ordered_amount,bank_confirmed_amount,payment_status,
      accounting_status,payee_name,bank_account,bank_code,variable_symbol,constant_symbol,specific_symbol,payment_message,
      source_payload,liability_type,historical_only,imported_at,updated_at
    ) values(
      'recurring_commitment','expected:'||v_obligation.id,'PZ-'||to_char(v_obligation.due_date,'YY')||'-'||lpad(v_obligation.id::text,6,'0'),
      v_obligation.name,v_obligation.category_label,current_date,v_obligation.due_date,current_date,v_obligation.currency,
      v_obligation.expected_amount,v_obligation.expected_amount,v_obligation.expected_amount,0,0,'unpaid','not_prepared',
      v_obligation.supplier_name,
      coalesce(nullif(v_obligation.payment_details->>'bank_account',''),nullif(v_obligation.payment_details->>'iban','')),
      nullif(v_obligation.payment_details->>'bank_code',''),nullif(v_obligation.payment_details->>'variable_symbol',''),
      nullif(v_obligation.payment_details->>'constant_symbol',''),nullif(v_obligation.payment_details->>'specific_symbol',''),
      coalesce(nullif(v_obligation.payment_details->>'message',''),v_obligation.name),
      jsonb_build_object('recurring_commitment_id',v_obligation.commitment_id,'expected_obligation_id',v_obligation.id,'automatic_liability',true),
      case when v_obligation.commitment_type in ('loan_installment','leasing') then 'loan_payment' else 'other' end,
      false,now(),now()
    ) on conflict(source_provider,source_external_id) do update set
      description=excluded.description,category=excluded.category,due_date=excluded.due_date,currency=excluded.currency,
      payee_name=excluded.payee_name,bank_account=excluded.bank_account,bank_code=excluded.bank_code,
      variable_symbol=excluded.variable_symbol,constant_symbol=excluded.constant_symbol,specific_symbol=excluded.specific_symbol,
      payment_message=excluded.payment_message,source_payload=excluded.source_payload,updated_at=now(),
      total_amount=case when finance_liabilities.payment_status='unpaid' and finance_liabilities.ordered_amount=0 and finance_liabilities.bank_confirmed_amount=0 then excluded.total_amount else finance_liabilities.total_amount end,
      actual_remaining_amount=case when finance_liabilities.payment_status='unpaid' and finance_liabilities.ordered_amount=0 and finance_liabilities.bank_confirmed_amount=0 then excluded.actual_remaining_amount else finance_liabilities.actual_remaining_amount end,
      orderable_remaining_amount=case when finance_liabilities.payment_status='unpaid' and finance_liabilities.ordered_amount=0 and finance_liabilities.bank_confirmed_amount=0 then excluded.orderable_remaining_amount else finance_liabilities.orderable_remaining_amount end
    returning id,payment_status into v_liability_id,v_payment_status;
    update public.finance_expected_obligations_v2 set liability_id=v_liability_id,
      status=case when v_payment_status in ('paid','overpaid') then 'paid' when v_payment_status='cancelled' then 'cancelled' else 'confirmed' end,
      updated_at=now() where id=v_obligation.id;
    v_liabilities:=v_liabilities+1;
  end loop;

  return jsonb_build_object('ok',true,'obligations_processed',v_inserted,'liabilities_materialized',v_liabilities,'until',p_until);
end;
$$;

create or replace function public.finance_save_recurring_commitment_v3(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_id bigint:=nullif(p_payload->>'id','')::bigint;
  v_start date:=nullif(p_payload->>'starts_on','')::date;
  v_end date:=nullif(p_payload->>'ends_on','')::date;
  v_amount numeric:=nullif(p_payload->>'amount','')::numeric;
  v_type text:=coalesce(nullif(p_payload->>'commitment_type',''),'other');
  v_frequency text:=coalesce(nullif(p_payload->>'frequency',''),'monthly');
  v_payment jsonb:=coalesce(p_payload->'payment_details','{}'::jsonb);
  v_result jsonb;
begin
  if not public.finance_operational_manage_v2() then raise exception 'Přístup odepřen.' using errcode='42501'; end if;
  if coalesce(trim(p_payload->>'name'),'')='' then raise exception 'Doplňte název závazku.'; end if;
  if v_amount is null or v_amount<=0 then raise exception 'Částka musí být vyšší než nula.'; end if;
  if v_start is null then raise exception 'Doplňte první splatnost.'; end if;
  if v_end is not null and v_end<v_start then raise exception 'Konec nemůže být před první splatností.'; end if;
  if v_type not in ('loan_installment','leasing','rent','insurance','subscription','energy_advance','service_contract','tax','other') then raise exception 'Neplatný typ závazku.'; end if;
  if v_frequency not in ('monthly','quarterly','semiannual','annual','custom_months') then raise exception 'Neplatná četnost.'; end if;

  if v_id is null then
    insert into public.finance_recurring_commitments_v2(
      name,commitment_type,supplier_name,supplier_company_id,contract_reference,category_key,amount,currency,amount_kind,
      frequency,every_n_months,due_day,starts_on,ends_on,next_due_on,materialize_days_ahead,liability_lead_days,
      requires_document,auto_match_document,requires_approval,payment_details,note,active,created_by,updated_at
    ) values(
      trim(p_payload->>'name'),v_type,nullif(trim(p_payload->>'supplier_name'),''),nullif(trim(p_payload->>'supplier_company_id'),''),
      nullif(trim(p_payload->>'contract_reference'),''),nullif(p_payload->>'category_key',''),v_amount,
      upper(coalesce(nullif(p_payload->>'currency',''),'CZK')),'gross',v_frequency,
      greatest(1,least(60,coalesce(nullif(p_payload->>'every_n_months','')::integer,1))),extract(day from v_start)::integer,
      v_start,v_end,v_start,least(730,greatest(30,coalesce(nullif(p_payload->>'materialize_days_ahead','')::integer,365))),
      least(365,greatest(0,coalesce(nullif(p_payload->>'liability_lead_days','')::integer,30))),
      coalesce((p_payload->>'requires_document')::boolean,true),true,true,v_payment,nullif(trim(p_payload->>'note'),''),
      coalesce((p_payload->>'active')::boolean,true),auth.uid(),now()
    ) returning id into v_id;
  else
    if not exists(select 1 from public.finance_recurring_commitments_v2 where id=v_id) then raise exception 'Pravidelný závazek neexistuje.'; end if;
    update public.finance_recurring_commitments_v2 set
      name=trim(p_payload->>'name'),commitment_type=v_type,supplier_name=nullif(trim(p_payload->>'supplier_name'),''),
      supplier_company_id=nullif(trim(p_payload->>'supplier_company_id'),''),contract_reference=nullif(trim(p_payload->>'contract_reference'),''),
      category_key=nullif(p_payload->>'category_key',''),amount=v_amount,currency=upper(coalesce(nullif(p_payload->>'currency',''),'CZK')),
      frequency=v_frequency,every_n_months=greatest(1,least(60,coalesce(nullif(p_payload->>'every_n_months','')::integer,1))),
      due_day=extract(day from v_start)::integer,starts_on=v_start,ends_on=v_end,next_due_on=least(next_due_on,v_start),
      materialize_days_ahead=least(730,greatest(30,coalesce(nullif(p_payload->>'materialize_days_ahead','')::integer,365))),
      liability_lead_days=least(365,greatest(0,coalesce(nullif(p_payload->>'liability_lead_days','')::integer,30))),
      requires_document=coalesce((p_payload->>'requires_document')::boolean,true),payment_details=v_payment,
      note=nullif(trim(p_payload->>'note'),''),active=coalesce((p_payload->>'active')::boolean,true),updated_at=now()
    where id=v_id;
  end if;

  update public.finance_expected_obligations_v2 o set status='cancelled',updated_at=now()
  where o.commitment_id=v_id and o.invoice_id is null and o.status in ('expected','document_missing')
    and (v_end is not null and o.due_date>v_end);
  update public.finance_liabilities l set payment_status='cancelled',actual_remaining_amount=0,orderable_remaining_amount=0,updated_at=now()
  from public.finance_expected_obligations_v2 o
  where o.commitment_id=v_id and o.liability_id=l.id and o.status='cancelled'
    and l.payment_status='unpaid' and l.ordered_amount=0 and l.bank_confirmed_amount=0;

  v_result:=public.finance_materialize_recurring_v2(current_date+730);
  return jsonb_build_object('ok',true,'commitment_id',v_id,'materialization',v_result);
end;
$$;

create or replace function public.finance_set_recurring_active_v3(p_commitment_id bigint,p_active boolean)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_result jsonb;
begin
  if not public.finance_operational_manage_v2() then raise exception 'Přístup odepřen.' using errcode='42501'; end if;
  update public.finance_recurring_commitments_v2 set active=p_active,updated_at=now() where id=p_commitment_id;
  if not found then raise exception 'Pravidelný závazek neexistuje.'; end if;
  if not p_active then
    update public.finance_expected_obligations_v2 set status='cancelled',updated_at=now()
    where commitment_id=p_commitment_id and invoice_id is null and status in ('expected','document_missing') and due_date>=current_date;
    update public.finance_liabilities l set payment_status='cancelled',actual_remaining_amount=0,orderable_remaining_amount=0,updated_at=now()
    from public.finance_expected_obligations_v2 o where o.commitment_id=p_commitment_id and o.liability_id=l.id
      and o.due_date>=current_date and l.payment_status='unpaid' and l.ordered_amount=0 and l.bank_confirmed_amount=0;
  else
    update public.finance_expected_obligations_v2 o set
      status=case when c.requires_document and o.due_date<current_date then 'document_missing' else 'expected' end,updated_at=now()
    from public.finance_recurring_commitments_v2 c
    where c.id=p_commitment_id and o.commitment_id=c.id and o.status='cancelled' and o.invoice_id is null
      and (c.ends_on is null or o.due_date<=c.ends_on);
    update public.finance_liabilities l set payment_status='unpaid',
      actual_remaining_amount=o.expected_amount,orderable_remaining_amount=o.expected_amount,updated_at=now()
    from public.finance_expected_obligations_v2 o
    where o.commitment_id=p_commitment_id and o.liability_id=l.id and o.status='expected'
      and l.payment_status='cancelled' and l.ordered_amount=0 and l.bank_confirmed_amount=0;
    v_result:=public.finance_materialize_recurring_v2(current_date+730);
  end if;
  return jsonb_build_object('ok',true,'commitment_id',p_commitment_id,'active',p_active,'materialization',v_result);
end;
$$;

create or replace function public.finance_skip_expected_obligation_v3(p_obligation_id bigint,p_note text default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_liability_id bigint;
begin
  if not public.finance_operational_manage_v2() then raise exception 'Přístup odepřen.' using errcode='42501'; end if;
  select liability_id into v_liability_id from public.finance_expected_obligations_v2 where id=p_obligation_id for update;
  if not found then raise exception 'Splatnost neexistuje.'; end if;
  if exists(select 1 from public.finance_expected_obligations_v2 where id=p_obligation_id and status in ('matched','paid')) then raise exception 'Spárovanou nebo uhrazenou splatnost nelze přeskočit.'; end if;
  if v_liability_id is not null then
    update public.finance_liabilities set payment_status='cancelled',actual_remaining_amount=0,orderable_remaining_amount=0,updated_at=now()
    where id=v_liability_id and payment_status='unpaid' and ordered_amount=0 and bank_confirmed_amount=0;
    if not found then raise exception 'Závazek už je v příkazu nebo má bankovní pohyb.'; end if;
  end if;
  update public.finance_expected_obligations_v2 set status='skipped',note=coalesce(nullif(trim(p_note),''),note),updated_at=now() where id=p_obligation_id;
  return jsonb_build_object('ok',true,'obligation_id',p_obligation_id);
end;
$$;

create or replace function public.finance_sync_recurring_liability_status_v3()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if new.source_provider='recurring_commitment' then
    update public.finance_expected_obligations_v2 set status=case
      when new.payment_status in ('paid','overpaid') then 'paid'
      when new.payment_status='cancelled' then 'cancelled'
      else 'confirmed' end,updated_at=now()
    where liability_id=new.id and status not in ('matched','skipped');
  end if;
  return new;
end;
$$;
drop trigger if exists trg_finance_sync_recurring_liability_status_v3 on public.finance_liabilities;
create trigger trg_finance_sync_recurring_liability_status_v3
after update of payment_status,bank_confirmed_amount on public.finance_liabilities
for each row execute function public.finance_sync_recurring_liability_status_v3();

create or replace view public.finance_recurring_commitment_overview_v3 with (security_invoker=true) as
select c.*,cat.label category_label,
  coalesce(x.total_occurrences,0) total_occurrences,coalesce(x.open_occurrences,0) open_occurrences,
  coalesce(x.missing_documents,0) missing_documents,coalesce(x.open_amount,0)::numeric(18,2) open_amount,
  x.nearest_due_date,x.nearest_due_amount,
  coalesce(nullif(c.payment_details->>'bank_account',''),nullif(c.payment_details->>'iban','')) payment_account,
  nullif(c.payment_details->>'bank_code','') payment_bank_code,
  nullif(c.payment_details->>'variable_symbol','') payment_variable_symbol
from public.finance_recurring_commitments_v2 c
left join public.finance_categories_v2 cat on cat.category_key=c.category_key
left join lateral(
  select count(*) total_occurrences,
    count(*) filter(where o.status in ('expected','document_missing','confirmed')) open_occurrences,
    count(*) filter(where o.status='document_missing') missing_documents,
    coalesce(sum(o.expected_amount) filter(where o.status in ('expected','document_missing','confirmed')),0) open_amount,
    min(o.due_date) filter(where o.status in ('expected','document_missing','confirmed')) nearest_due_date,
    (array_agg(o.expected_amount order by o.due_date) filter(where o.status in ('expected','document_missing','confirmed')))[1] nearest_due_amount
  from public.finance_expected_obligations_v2 o where o.commitment_id=c.id
) x on true;

create or replace view public.finance_expected_obligation_overview_v3 with (security_invoker=true) as
select o.*,c.name commitment_name,c.commitment_type,c.supplier_name,c.requires_document,c.active commitment_active,
  l.internal_number liability_number,l.payment_status liability_payment_status,l.accounting_status liability_accounting_status
from public.finance_expected_obligations_v2 o
join public.finance_recurring_commitments_v2 c on c.id=o.commitment_id
left join public.finance_liabilities l on l.id=o.liability_id;

revoke all on function public.finance_save_recurring_commitment_v3(jsonb) from public,anon;
revoke all on function public.finance_set_recurring_active_v3(bigint,boolean) from public,anon;
revoke all on function public.finance_skip_expected_obligation_v3(bigint,text) from public,anon;
grant execute on function public.finance_save_recurring_commitment_v3(jsonb) to authenticated,service_role;
grant execute on function public.finance_set_recurring_active_v3(bigint,boolean) to authenticated,service_role;
grant execute on function public.finance_skip_expected_obligation_v3(bigint,text) to authenticated,service_role;
grant select on public.finance_recurring_commitment_overview_v3,public.finance_expected_obligation_overview_v3 to authenticated;

do $$
declare v_job bigint;
begin
  select jobid into v_job from cron.job where jobname='finance-recurring-daily-v3' limit 1;
  if v_job is not null then perform cron.unschedule(v_job); end if;
  perform cron.schedule('finance-recurring-daily-v3','20 2 * * *',
    'select public.finance_materialize_recurring_v2(current_date+730);');
end $$;

-- Starší splátkové kalendáře už mohly být převedené na pravidelné závazky.
-- Bez domýšlení doplníme pouze účet, který byl z originálu jednoznačně vytěžen.
update public.finance_recurring_commitments_v2 c set
  payment_details=c.payment_details||jsonb_build_object(
    'bank_account',split_part(q.extracted_payload->>'bank_account','/',1),
    'bank_code',nullif(split_part(q.extracted_payload->>'bank_account','/',2),'')
  ),updated_at=now()
from public.finance_document_intake_queue q
where case when coalesce(c.payment_details->>'schedule_queue_id','')~'^[0-9]+$'
  then (c.payment_details->>'schedule_queue_id')::bigint end=q.id
  and coalesce(c.payment_details->>'bank_account','')=''
  and coalesce(q.extracted_payload->>'bank_account','')~'^[0-9-]+/[0-9]{4}$';

select public.finance_materialize_recurring_v2(current_date+730);

comment on view public.finance_recurring_commitment_overview_v3 is 'Přehled pravidelných nájmů, splátek, leasingů, pojištění a předplatných pro jednotnou agendu závazků.';
comment on function public.finance_materialize_recurring_v2(date) is 'Denně doplní očekávané splatnosti a u závazků bez očekávaného dokladu založí otevřený závazek. Nikdy nevytváří bankovní příkaz.';
notify pgrst,'reload schema';
commit;
