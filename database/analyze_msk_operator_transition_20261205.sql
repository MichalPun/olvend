-- Reproducible source for the pilot figures used in the December 2026 operator bulletin.
-- Food: Veronika 2026-10-19..2026-11-24, Michal/Lukas 2026-11-25..2026-12-04.
-- Sessions are grouped by employee, date, location and machine kind so multiple machines
-- at one location do not duplicate the full location time.
with item_agg as (
  select visit_id,
         sum(
           case
             when item_kind = 'food_slot' and unit = 'ks'
               then greatest(coalesce(actual_add_quantity, 0), 0)
             else 0
           end
         ) as food_pieces
  from public.route_machine_visit_items
  group by visit_id
), base as (
  select v.id,
         v.employee_id,
         concat_ws(' ', e.name, e.surname) as employee,
         v.visit_date,
         v.machine_kind,
         m.location_id,
         v.arrived_at,
         v.completed_at,
         coalesce(a.food_pieces, 0) as food_pieces
  from public.route_machine_visits v
  join public.employees e on e.id = v.employee_id
  join public.machines m on m.id = v.machine_id
  join public.locations l on l.id = m.location_id
  left join item_agg a on a.visit_id = v.id
  where v.status = 'completed'
    and (
      (v.employee_id = '6ba54b60-7826-4895-8a0d-c97f9325a929'::uuid
       and v.visit_date between date '2026-10-19' and date '2026-11-24')
      or
      (v.employee_id in (
         'abad3293-29a0-4668-97c5-0c6fa08ece0f'::uuid,
         'ba6be55d-1b4c-4c59-a995-274157d61306'::uuid
       ) and v.visit_date between date '2026-11-25' and date '2026-12-04')
    )
    and l.city in (
      'Bruntál', 'Frýdek-Místek', 'Hlučín', 'Ostrava', 'Otice',
      'Slezská Ostrava-Hrušov', 'Slezská Ostrava-Kunčice'
    )
), location_sessions as (
  select employee_id,
         employee,
         visit_date,
         machine_kind,
         location_id,
         count(*) as machines,
         sum(food_pieces) as food_pieces,
         extract(epoch from (max(completed_at) - min(arrived_at))) / 60.0 as session_minutes
  from base
  where arrived_at is not null and completed_at is not null
  group by employee_id, employee, visit_date, machine_kind, location_id
  having extract(epoch from (max(completed_at) - min(arrived_at))) / 60.0 between 2 and 180
)
select employee,
       machine_kind,
       min(visit_date) as period_from,
       max(visit_date) as period_to,
       count(distinct visit_date) as route_days,
       sum(machines) as machines,
       count(*) as location_visits,
       round(sum(machines)::numeric / count(distinct visit_date), 1) as machines_per_day,
       round((sum(session_minutes) / sum(machines))::numeric, 1) as min_per_machine,
       round(sum(session_minutes)::numeric, 1) as field_minutes,
       sum(food_pieces)::integer as food_pieces,
       case when sum(food_pieces) > 0
         then round((sum(food_pieces) / sum(session_minutes))::numeric, 2)
       end as food_pieces_per_min
from location_sessions
group by employee, machine_kind
order by machine_kind, employee;
