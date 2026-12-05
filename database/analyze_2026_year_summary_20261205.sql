-- Reproducible source for the year-2026 figures used in the operator bulletin.

select to_char(date_trunc('month', source_event_at at time zone 'Europe/Prague'), 'YYYY-MM') as month_key,
       count(*) as events,
       count(distinct machine_id) as monitored_machines,
       round(sum(coalesce(total_amount_czk, 0)), 0) as revenue_czk,
       round(sum(coalesce(quantity, 0)), 0) as units
from public.telemetry_sales_events
where source_event_at >= timestamptz '2026-07-01 00:00:00+02'
  and source_event_at < timestamptz '2026-12-01 00:00:00+01'
group by 1
order by 1;

select to_char(date_trunc('month', visit_date), 'YYYY-MM') as month_key,
       count(*) filter (where status = 'completed') as completed_visits,
       count(distinct machine_id) filter (where status = 'completed') as serviced_machines,
       count(distinct employee_id) filter (where status = 'completed') as active_operators
from public.route_machine_visits
where visit_date between date '2026-07-01' and date '2026-11-30'
group by 1
order by 1;

select count(distinct to_location_id) filter (where from_location_id is null) as first_placement_locations_2026,
       count(distinct to_location_id) as all_placement_locations_2026,
       count(*) filter (where from_location_id is null) as first_placement_events,
       count(*) filter (where from_location_id is not null) as relocation_events
from public.machine_transfers
where to_location_id is not null
  and transferred_at >= timestamptz '2026-01-01 00:00:00+01'
  and transferred_at < timestamptz '2027-01-01 00:00:00+01';

select l.name,
       l.city,
       count(*) as machines,
       min((mt.transferred_at at time zone 'Europe/Prague')::date) as first_placement
from public.machine_transfers mt
join public.locations l on l.id = mt.to_location_id
where mt.from_location_id is null
  and mt.to_location_id is not null
  and mt.transferred_at >= timestamptz '2026-01-01 00:00:00+01'
  and mt.transferred_at < timestamptz '2027-01-01 00:00:00+01'
group by l.id, l.name, l.city
order by first_placement, l.name;

-- Combined commercial-performance index used in the redesigned bulletin.
-- The public-facing PDF deliberately shows only the index, not exact company revenue.
with telemetry as (
  select date_trunc('month', source_event_at at time zone 'Europe/Prague')::date as month_start,
         sum(coalesce(total_amount_czk, 0)) as vending_revenue,
         sum(coalesce(quantity, 0)) as vending_units
  from public.telemetry_sales_events
  where source_event_at >= timestamptz '2026-07-01 00:00:00+02'
    and source_event_at < timestamptz '2026-12-01 00:00:00+01'
  group by 1
),
item_totals as (
  select document_id,
         round(sum(quantity * unit_price * (1 + coalesce(vat_rate, 0) / 100.0)), 2) as items_gross
  from public.sales_document_items
  group by document_id
),
invoicing as (
  select date_trunc('month', d.issued_at at time zone 'Europe/Prague')::date as month_start,
         sum(coalesce(d.total_amount, i.items_gross, 0)) as invoiced_revenue,
         count(*) as invoices
  from public.sales_documents d
  left join item_totals i on i.document_id = d.id
  where d.issued_at >= timestamptz '2026-07-01 00:00:00+02'
    and d.issued_at < timestamptz '2026-12-01 00:00:00+01'
    and d.document_type in ('invoice', 'advance_invoice')
    and d.status in ('issued', 'paid')
  group by 1
),
combined as (
  select t.month_start,
         t.vending_revenue,
         coalesce(i.invoiced_revenue, 0) as invoiced_revenue,
         t.vending_revenue + coalesce(i.invoiced_revenue, 0) as combined_revenue,
         t.vending_units,
         coalesce(i.invoices, 0) as invoices
  from telemetry t
  left join invoicing i using (month_start)
)
select to_char(month_start, 'YYYY-MM') as month_key,
       round(100 * combined_revenue
             / nullif(first_value(combined_revenue) over (order by month_start), 0), 1) as combined_index,
       round(100 * invoiced_revenue / nullif(combined_revenue, 0), 1) as invoicing_share_percent,
       round(vending_units, 0) as vending_units,
       invoices
from combined
order by month_start;
