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
