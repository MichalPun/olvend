begin;

create or replace function public.get_finance_dashboard_v3(p_month date)
returns jsonb
language sql
stable
security definer
set search_path=public,pg_temp
as $$
  with base as (
    select public.get_finance_dashboard_v2(p_month) as data
  ), issued_ytd as (
    select coalesce(sum((case when d.document_type='credit_note' then -1 else 1 end)*coalesce(x.net,d.total_amount,0)),0) amount
    from public.sales_documents d
    left join lateral (
      select sum(di.quantity*di.unit_price) net
      from public.sales_document_items di
      where di.document_id=d.id
    ) x on true
    where d.status in ('issued','paid')
      and d.document_type<>'advance_invoice'
      and d.currency='CZK'
      and d.issued_at>=date_trunc('year',p_month)
      and d.issued_at<date_trunc('month',p_month)+interval '1 month'
  ), performance as (
    select jsonb_agg(jsonb_build_array(
      item.value->>0,
      (item.value->>1)::numeric + coalesce(issued.amount,0),
      (item.value->>2)::numeric,
      (item.value->>1)::numeric + coalesce(issued.amount,0) - (item.value->>2)::numeric
    ) order by item.ordinality) rows
    from base
    cross join lateral jsonb_array_elements(base.data->'performance') with ordinality item(value,ordinality)
    left join lateral (
      select sum((case when d.document_type='credit_note' then -1 else 1 end)*coalesce(x.net,d.total_amount,0)) amount
      from public.sales_documents d
      left join lateral (
        select sum(di.quantity*di.unit_price) net
        from public.sales_document_items di
        where di.document_id=d.id
      ) x on true
      where d.status in ('issued','paid')
        and d.document_type<>'advance_invoice'
        and d.currency='CZK'
        and d.issued_at>=date_trunc('month',(item.value->>0)::date)
        and d.issued_at<date_trunc('month',(item.value->>0)::date)+interval '1 month'
    ) issued on true
  )
  select case when base.data is null then null else base.data || jsonb_build_object(
    'total_revenue',coalesce((base.data->>'revenue_net')::numeric,0)+coalesce((base.data->>'issued_revenue_net')::numeric,0),
    'issued_revenue_ytd',(select amount from issued_ytd),
    'total_revenue_ytd',coalesce((base.data->>'revenue_ytd')::numeric,0)+(select amount from issued_ytd),
    'management_result',coalesce((base.data->>'revenue_net')::numeric,0)+coalesce((base.data->>'issued_revenue_net')::numeric,0)-coalesce((base.data->>'operational_costs')::numeric,0),
    'performance',(select rows from performance),
    'bank_period_transaction_count',(select count(*) from public.finance_bank_transactions t
      where t.currency='CZK'
        and t.booked_on>=date_trunc('month',p_month)::date
        and t.booked_on<(date_trunc('month',p_month)+interval '1 month')::date)
  ) end
  from base;
$$;

revoke all on function public.get_finance_dashboard_v3(date) from public,anon;
grant execute on function public.get_finance_dashboard_v3(date) to authenticated,service_role;

comment on function public.get_finance_dashboard_v3(date) is
'Manažerský finanční přehled: tržby z automatů i vystavené faktury jsou zahrnuté do provozních výnosů a nulový bankovní tok je odlišen od chybějícího výpisu.';

commit;
