begin;

alter table public.finance_payment_matches
  add column if not exists bank_amount numeric(18,2),
  add column if not exists bank_currency text,
  add column if not exists target_amount numeric(18,2),
  add column if not exists target_currency text;

update public.finance_payment_matches m set
  bank_amount=abs(t.amount),
  bank_currency=upper(t.currency),
  target_amount=m.matched_amount,
  target_currency=upper(coalesce(
    (select i.currency from public.finance_received_invoices i where i.id=m.invoice_id),
    (select l.currency from public.finance_liabilities l where l.id=m.liability_id),
    t.currency
  ))
from public.finance_bank_transactions t
where t.id=m.bank_transaction_id
  and (m.bank_amount is null or m.bank_currency is null or m.target_amount is null or m.target_currency is null);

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
      'kind',case when m.invoice_id is not null then 'invoice' else 'liability' end,
      'target_id',coalesce(m.invoice_id,m.liability_id),
      'number',coalesce(i.internal_number,l.internal_number),
      'name',coalesce(i.supplier_name,l.payee_name,l.description),
      'amount',coalesce(m.target_amount,m.matched_amount),
      'currency',coalesce(m.target_currency,i.currency,l.currency,t.currency),
      'bank_amount',coalesce(m.bank_amount,m.matched_amount),
      'bank_currency',coalesce(m.bank_currency,t.currency),
      'method',m.match_method,
      'note',m.note
    ) order by m.id) as targets
  from public.finance_payment_matches m
  left join public.finance_received_invoices i on i.id=m.invoice_id
  left join public.finance_liabilities l on l.id=m.liability_id
  where m.bank_transaction_id=t.id and m.status='confirmed'
) x on true;

create or replace view public.finance_bank_transaction_overview_v2
with (security_invoker=true) as
select v.*,t.resolution_type,t.resolution_note,t.resolved_at,t.resolved_by,
  case
    when v.match_state in ('matched','income') then v.match_state
    when t.resolution_type='missing_document' then 'waiting_document'
    when t.resolution_type is not null then 'resolved'
    else v.match_state
  end as workflow_state,
  case t.resolution_type
    when 'own_transfer' then 'Vlastní převod'
    when 'bank_fee' then 'Bankovní poplatek'
    when 'card_settlement' then 'Souhrnná karetní platba'
    when 'cash_operation' then 'Hotovostní operace'
    when 'missing_document' then 'Chybí faktura nebo doklad'
    when 'other' then 'Jiné ruční vyřešení'
    else null end as resolution_label,
  greatest(current_date-v.booked_on,0) as age_days,
  case when t.imported_at>=coalesce((select s.bank_ai_cutover_at from public.finance_ai_settings_v2 s where s.id=true),'infinity'::timestamptz)
    then 'current' else 'history' end as work_queue_scope,
  (
    v.amount<0 and v.match_state in ('review','partial_review')
    and coalesce(t.resolution_type,'missing_document')='missing_document'
    and lower(concat_ws(' ',v.counterparty_name,v.message)) !~ '(bankovn[ií] poplatek|poplatek za vedeni|vlastni prevod|převod mezi vlastními)'
  ) as missing_document_candidate
from public.finance_bank_transaction_overview_v1 v
join public.finance_bank_transactions t on t.id=v.id;

create or replace view public.finance_paid_invoice_reconciliation_candidates_v3
with (security_invoker=true) as
with candidates as (
  select
    t.id as bank_transaction_id,
    i.id as invoice_id,
    i.internal_number,
    i.supplier_name,
    i.document_number,
    i.variable_symbol,
    i.issue_date,
    i.total_amount as invoice_amount,
    i.currency as invoice_currency,
    abs(t.amount) as bank_amount,
    t.currency as bank_currency,
    case when abs(t.amount)>.01 then round(abs(i.total_amount/t.amount),4) end as implied_rate,
    (
      length(trim(coalesce(i.document_number,'')))>=4
      and position(lower(trim(i.document_number)) in lower(coalesce(t.message,'')))>0
    ) or (
      length(regexp_replace(coalesce(i.variable_symbol,''),'[^0-9]','','g'))>=5
      and position(regexp_replace(i.variable_symbol,'[^0-9]','','g') in regexp_replace(coalesce(t.message,''),'[^0-9]','','g'))>0
    ) or (
      length(regexp_replace(coalesce(i.document_number,''),'[^0-9]','','g')) between 1 and 3
      and lower(coalesce(t.message,'')) ~ (
        '(exp|prof)[^0-9]*0*'||regexp_replace(i.document_number,'[^0-9]','','g')||'([^0-9]|$)'
      )
    ) as direct_reference,
    abs(t.booked_on-i.issue_date) as date_distance
  from public.finance_bank_transactions t
  join public.finance_received_invoices i on
    i.source_provider='money_s3'
    and coalesce(i.money_remaining_amount,0)=0
    and i.status in ('settled','ready_for_payment')
    and regexp_replace(lower(concat_ws(' ',t.counterparty_name,t.message)),'[^a-z0-9]','','g') like
      '%'||regexp_replace(lower(split_part(coalesce(i.supplier_name,''),' ',1)),'[^a-z0-9]','','g')||'%'
    and length(regexp_replace(lower(split_part(coalesce(i.supplier_name,''),' ',1)),'[^a-z0-9]','','g'))>=3
  where t.amount<0
    and t.imported_at>=coalesce((select bank_ai_cutover_at from public.finance_ai_settings_v2 where id=true),'infinity'::timestamptz)
    and not exists(
      select 1 from public.finance_payment_matches m
      where m.bank_transaction_id=t.id and m.status='confirmed'
    )
)
select c.bank_transaction_id,c.invoice_id,c.internal_number,c.supplier_name,c.document_number,c.variable_symbol,c.issue_date,
  c.invoice_amount,c.invoice_currency,c.bank_amount,c.bank_currency,c.direct_reference,c.date_distance,
  (case when c.direct_reference then 100 else 45 end
    +case when c.date_distance<=7 then 20 when c.date_distance<=45 then 10 else 0 end
    +case when c.bank_currency='EUR' and c.invoice_currency='CZK' and c.implied_rate between 20 and 30 then 40 else 0 end) as confidence,
  case when c.direct_reference then 'Číslo dokladu je přímo ve zprávě banky.'
    when c.bank_currency='EUR' and c.invoice_currency='CZK' and c.implied_rate between 20 and 30
      then 'Shoduje se dodavatel a přepočet odpovídá kurzu '||trim(to_char(c.implied_rate,'FM999990D00'))||' CZK/EUR.'
    else 'Shoduje se dodavatel; částku je potřeba potvrdit kvůli převodu EUR/CZK.' end as reason,
  c.implied_rate
from candidates c
where c.direct_reference or c.date_distance<=120;

create or replace function public.finance_match_paid_money_invoice_v3(
  p_bank_transaction_id bigint,
  p_invoice_id bigint,
  p_bank_amount numeric default null,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_tx public.finance_bank_transactions%rowtype;
  v_invoice public.finance_received_invoices%rowtype;
  v_remaining numeric(18,2);
  v_bank_amount numeric(18,2);
begin
  if not (session_user in ('postgres','service_role') or public.finance_can_manage_v1()) then
    raise exception 'Přístup odepřen.' using errcode='42501';
  end if;
  select * into v_tx from public.finance_bank_transactions where id=p_bank_transaction_id for update;
  if not found or v_tx.amount>=0 then raise exception 'Odchozí bankovní pohyb nebyl nalezen.'; end if;
  if v_tx.imported_at<coalesce((select bank_ai_cutover_at from public.finance_ai_settings_v2 where id=true),'infinity'::timestamptz) then
    raise exception 'Historická fronta z Money se nemění.';
  end if;
  select * into v_invoice from public.finance_received_invoices where id=p_invoice_id for update;
  if not found then raise exception 'Faktura nebyla nalezena.'; end if;
  if v_invoice.source_provider<>'money_s3' or coalesce(v_invoice.money_remaining_amount,0)<>0 then
    raise exception 'Tato funkce je pouze pro doklad, který Money již vede jako uhrazený.';
  end if;
  select greatest(abs(v_tx.amount)-coalesce(sum(coalesce(m.bank_amount,m.matched_amount)),0),0)
    into v_remaining
  from public.finance_payment_matches m
  where m.bank_transaction_id=v_tx.id and m.status='confirmed';
  v_bank_amount:=coalesce(p_bank_amount,v_remaining);
  if v_bank_amount<=0 or v_bank_amount>v_remaining+.01 then raise exception 'Z pohybu zbývá přiřadit pouze % %.',v_remaining,v_tx.currency; end if;

  insert into public.finance_payment_matches(
    invoice_id,bank_transaction_id,matched_amount,bank_amount,bank_currency,target_amount,target_currency,
    match_method,confidence,status,confirmed_at,confirmed_by,note
  ) values(
    v_invoice.id,v_tx.id,abs(v_invoice.total_amount),v_bank_amount,upper(v_tx.currency),abs(v_invoice.total_amount),upper(v_invoice.currency),
    'manual',100,'confirmed',now(),auth.uid(),
    concat_ws(' · ','Spárování již uhrazeného dokladu z Money s bankovním pohybem v původní měně.',nullif(trim(p_note),''))
  )
  on conflict(invoice_id,bank_transaction_id) where invoice_id is not null do update set
    matched_amount=excluded.matched_amount,bank_amount=excluded.bank_amount,bank_currency=excluded.bank_currency,
    target_amount=excluded.target_amount,target_currency=excluded.target_currency,match_method='manual',confidence=100,
    status='confirmed',confirmed_at=now(),confirmed_by=auth.uid(),note=excluded.note;
  update public.finance_bank_transactions set resolution_type=null,resolution_note=null,resolved_at=null,resolved_by=null where id=v_tx.id;
  perform public.finance_refresh_payment_target_v1('invoice',v_invoice.id);
  return jsonb_build_object('bank_transaction_id',v_tx.id,'invoice_id',v_invoice.id,'bank_amount',v_bank_amount,
    'bank_currency',v_tx.currency,'invoice_amount',abs(v_invoice.total_amount),'invoice_currency',v_invoice.currency);
end;
$$;

create or replace function public.finance_auto_match_paid_money_v3()
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare v record; v_count integer:=0;
begin
  if not (session_user in ('postgres','service_role') or public.finance_can_manage_v1()) then
    raise exception 'Přístup odepřen.' using errcode='42501';
  end if;
  for v in
    select c.bank_transaction_id,min(c.invoice_id) invoice_id
    from public.finance_paid_invoice_reconciliation_candidates_v3 c
    where c.direct_reference
    group by c.bank_transaction_id
    having count(*)=1
  loop
    perform public.finance_match_paid_money_invoice_v3(v.bank_transaction_id,v.invoice_id,null,'Automaticky: jednoznačné číslo dokladu ve zprávě banky.');
    v_count:=v_count+1;
  end loop;
  return jsonb_build_object('matched',v_count);
end;
$$;

create or replace function public.finance_reject_manual_bank_match_v1(p_match_id bigint)
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_match public.finance_payment_matches%rowtype;
  v_kind text;
  v_target_id bigint;
begin
  if not public.finance_can_manage_v1() then raise exception 'Přístup odepřen.' using errcode='42501'; end if;
  select * into v_match from public.finance_payment_matches where id=p_match_id for update;
  if not found then raise exception 'Párování nebylo nalezeno.'; end if;
  if v_match.match_method<>'manual' or v_match.status<>'confirmed' then
    raise exception 'Zrušit lze pouze ručně potvrzené párování.';
  end if;
  v_kind:=case when v_match.invoice_id is not null then 'invoice' else 'liability' end;
  v_target_id:=coalesce(v_match.invoice_id,v_match.liability_id);
  update public.finance_payment_matches set
    status='rejected',confirmed_at=null,confirmed_by=null,
    note=concat_ws(' · ',nullif(note,''),'Ruční párování zrušeno '||to_char(now(),'DD.MM.YYYY HH24:MI'))
  where id=v_match.id;
  perform public.finance_refresh_payment_target_v1(v_kind,v_target_id);
  -- Money zůstává zdrojem pravdy o historickém uhrazení, i když uživatel zruší jen bankovní důkaz.
  if v_kind='invoice' then
    update public.finance_received_invoices i set
      payment_status='paid',operational_remaining_amount=0,status='settled',
      payment_evidence=case when exists(
        select 1 from public.finance_payment_matches m where m.invoice_id=i.id and m.status='confirmed'
      ) then 'mixed' else 'money_s3' end,
      updated_at=now()
    where i.id=v_target_id and i.source_provider='money_s3' and coalesce(i.money_remaining_amount,0)=0;
  end if;
  return jsonb_build_object('match_id',v_match.id,'status','rejected');
end;
$$;

-- Bezpečné provozní vysvětlení: protistranou je vlastní firma nebo výslovně směnárna a zpráva říká směna peněz.
update public.finance_bank_transactions t set
  resolution_type='own_transfer',
  resolution_note=case
    when lower(coalesce(t.counterparty_name,''))='olmika s.r.o.' then 'Převod mezi vlastními účty OLMÍKA.'
    else 'Směna mezi vlastními měnovými účty.' end,
  resolved_at=now()
where t.amount<0
  and t.imported_at>=coalesce((select bank_ai_cutover_at from public.finance_ai_settings_v2 where id=true),'infinity'::timestamptz)
  and not exists(select 1 from public.finance_payment_matches m where m.bank_transaction_id=t.id and m.status='confirmed')
  and (
    lower(trim(coalesce(t.counterparty_name,'')))='olmika s.r.o.'
    or (lower(coalesce(t.counterparty_name,'')) like 'exchange%'
      and lower(coalesce(t.message,'')) ~ '(výměna|v.m.na) peněz')
  );

select public.finance_auto_match_paid_money_v3();

do $$
begin
  if exists(select 1 from cron.job where jobname='finance-bank-reconcile-daily-v3') then
    perform cron.unschedule('finance-bank-reconcile-daily-v3');
  end if;
  perform cron.schedule('finance-bank-reconcile-daily-v3','35 2 * * *',$job$select public.finance_auto_match_paid_money_v3();$job$);
end $$;

revoke all on function public.finance_match_paid_money_invoice_v3(bigint,bigint,numeric,text) from public,anon;
revoke all on function public.finance_auto_match_paid_money_v3() from public,anon;
revoke all on function public.finance_reject_manual_bank_match_v1(bigint) from public,anon;
grant execute on function public.finance_match_paid_money_invoice_v3(bigint,bigint,numeric,text) to authenticated,service_role;
grant execute on function public.finance_auto_match_paid_money_v3() to authenticated,service_role;
grant execute on function public.finance_reject_manual_bank_match_v1(bigint) to authenticated,service_role;
grant select on public.finance_paid_invoice_reconciliation_candidates_v3 to authenticated;
grant select on public.finance_bank_transaction_overview_v1,public.finance_bank_transaction_overview_v2 to authenticated;

comment on view public.finance_paid_invoice_reconciliation_candidates_v3 is
  'Návrhy pro spojení aktuálního bankovního pohybu s dokladem, který Money již vede jako uhrazený v CZK.';
comment on function public.finance_match_paid_money_invoice_v3(bigint,bigint,numeric,text) is
  'Auditně spojí bankovní částku v původní měně s již uhrazeným Money dokladem v cílové měně; nevytváří nový závazek ani platbu.';

notify pgrst,'reload schema';
commit;
