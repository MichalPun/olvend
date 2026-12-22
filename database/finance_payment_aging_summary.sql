begin;

create or replace function public.finance_payment_aging_summary()
returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
  with access as (
    select (now() at time zone 'Europe/Prague')::date as today
    where public.security_active_employee() and public.finance_can_manage_v1()
  ), open_items as (
    select p.target_type,p.reference,p.payee_name,p.due_date,p.currency,p.actual_remaining_amount as balance,
      least(p.actual_remaining_amount,greatest(p.active_ordered_amount,0)) as in_order,
      l.description as liability_description,
      l.description ~* '(spl[áa]tk|financov).*(automat|stroj|technolog)' as machine,
      p.due_date < access.today as overdue,
      p.due_date between access.today and access.today+7 as due_soon
    from access
    cross join public.finance_payment_candidates_v1 p
    left join public.finance_liabilities l on p.target_type='liability' and l.id=p.target_id
    where p.actual_remaining_amount>.01 and coalesce(l.historical_only,false)=false
  ), scoped as (
    select 'all'::text as scope,* from open_items
    union all
    select 'invoices',* from open_items where target_type='invoice'
    union all
    select 'machines',* from open_items where machine and overdue
  ), totals as (
    select scope,currency,count(*) as open_count,sum(balance) as open_amount,
      count(*) filter(where overdue) as overdue_count,
      coalesce(sum(balance) filter(where overdue),0) as overdue_amount,
      coalesce(sum(in_order) filter(where overdue),0) as overdue_in_order,
      coalesce(sum(balance-in_order) filter(where overdue),0) as overdue_without_order,
      count(*) filter(where due_soon) as due_soon_count,
      coalesce(sum(balance) filter(where due_soon),0) as due_soon_amount
    from scoped group by scope,currency
  )
  select jsonb_build_object(
    'as_of',access.today,
    'last_bank_date',(select max(booked_on) from public.finance_bank_transactions where amount<0),
    'totals',coalesce((select jsonb_agg(to_jsonb(totals) order by scope,currency) from totals),'[]'::jsonb),
    'machine_items',coalesce((select jsonb_agg(jsonb_build_object(
       'reference',reference,'name',payee_name,'description',liability_description,'date',due_date,
       'currency',currency,'amount',balance,'in_order',in_order) order by due_date,reference)
       from open_items where machine and overdue),'[]'::jsonb)
  ) from access;
$$;

revoke all on function public.finance_payment_aging_summary() from public,anon;
grant execute on function public.finance_payment_aging_summary() to authenticated;
notify pgrst,'reload schema';
commit;
