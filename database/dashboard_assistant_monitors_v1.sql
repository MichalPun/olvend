begin;

create or replace function public.get_dashboard_assistant_monitors_v1()
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog, public
set jit = off
as $$
declare
  local_now timestamp := current_timestamp at time zone 'Europe/Prague';
  today date := local_now::date;
  sales_day date := today - case when local_now::time < time '06:00' then 2 else 1 end;
  result jsonb;
begin
  if current_user <> 'service_role' and not exists (
    select 1 from public.employees
    where auth_user_id = auth.uid() and active and lower(trim(role)) = 'admin'
  ) then
    raise exception 'Provozní kontroly asistenta jsou dostupné správci OLVENDU.' using errcode = '42501';
  end if;

  with attendance as materialized (
    select day.id, day.attendance_date,
           concat_ws(' ', person.name, person.surname) as employee_name,
           case
             when day.requires_approval and day.approval_status = 'pending' then 'approval'
             when day.status = 'needs_review' then 'review'
             else 'unclosed'
           end as reason
    from public.attendance_days day
    left join public.employees person on person.id = day.employee_id
    where day.attendance_date between today - 45 and today
      and (
        (day.requires_approval and day.approval_status = 'pending')
        or day.status = 'needs_review'
        or (day.attendance_date < today and day.status = 'open' and day.actual_start is not null and day.actual_end is null)
      )
  ), fleet as materialized (
    select id, plate, name, nullif(tolerated_consumption_l_100km, 0) as limit_l,
           lower(trim(coalesce(fuel_type, ''))) = 'lpg' as lpg,
           concat_ws(' ', name, brand, model) ~* 'kangoo|vivaro|trafic|transit|sprinter|jumper|boxer|ducato|master|dobl[oò]|berlingo|partner|caddy' as van
    from public.vehicles where active
  ), fuel_events as materialized (
    select log.*, lag(fuel_odometer_km) over (
      partition by log.vehicle_id order by log.fuel_odometer_km, log.log_date, log.id
    ) as preceding_km
    from (
      select id, vehicle_id, log_date, fuel_liters, fuel_odometer_km
      from public.vehicle_operation_logs
      where log_date between today - 45 and today
        and fuel_liters > 0 and fuel_odometer_km > 0
    ) log
    join fleet on fleet.id = log.vehicle_id
  ), segments as (
    select fuel_events.*, fuel_odometer_km - preceding_km as km,
           100 * fuel_liters / nullif(fuel_odometer_km - preceding_km, 0) as consumption,
           case when fleet.lpg then 5 else 3 end as minimum,
           case when fleet.lpg then case when fleet.van then 24 else 18 end
                else case when fleet.van then 35 else 20 end end as maximum
    from fuel_events join fleet on fleet.id = fuel_events.vehicle_id
    where fuel_odometer_km - preceding_km >= 20
  ), fuel as materialized (
    select vehicle_id, count(*) as segments, sum(km) as km,
           round(100 * sum(fuel_liters) / sum(km), 2) as consumption,
           max(log_date) as last_on
    from segments
    where consumption between minimum and maximum
    group by vehicle_id
    having count(*) >= 2 and sum(km) >= 200
  ), fuel_over as (
    select fleet.id, fleet.plate, fleet.name, fleet.limit_l, fuel.segments, fuel.km,
           fuel.consumption, fuel.last_on
    from fuel join fleet on fleet.id = fuel.vehicle_id
    where fuel.consumption > fleet.limit_l
  ), comparable_days as (
    select sales_day - offset_days * 7 as sale_on
    from generate_series(0, 6) offset_days
  ), monitored_machines as materialized (
    select machine.id, machine.name, machine.evidence_number
    from public.machines machine
    where machine.active and machine.location_id is not null
      and machine.created_at < ((sales_day - 21)::timestamp at time zone 'Europe/Prague')
      and not exists (
        select 1 from public.machine_transfers transfer
        where transfer.machine_id = machine.id
          and transfer.from_location_id is distinct from transfer.to_location_id
          and transfer.transferred_at >= ((sales_day - 42)::timestamp at time zone 'Europe/Prague')
      )
  ), sales as materialized (
    select machine.id as machine_id, dates.sale_on, sum(event.total_amount_czk) as amount
    from comparable_days dates
    cross join lateral (
      -- A bounded scan per comparison day keeps the check within the API timeout.
      select event.*
      from public.telemetry_sales_events event
      where event.source_event_at >= (dates.sale_on::timestamp at time zone 'Europe/Prague')
        and event.source_event_at < ((dates.sale_on + 1)::timestamp at time zone 'Europe/Prague')
        and event.quantity > 0 and event.total_amount_czk > 0
      offset 0
    ) event
    join monitored_machines machine on machine.id = event.machine_id
    where case when lower(coalesce(event.provider, '')) = 'vendsoft' then not exists (
      select 1 from public.telemetry_sales_events direct
      where lower(coalesce(direct.provider, '')) = 'ima'
        and direct.machine_id = event.machine_id
        and coalesce(direct.selection_code, '') = coalesce(event.selection_code, '')
        and coalesce(direct.product_sku, '') = coalesce(event.product_sku, '')
        and direct.quantity = event.quantity
        and abs(direct.total_amount_czk - event.total_amount_czk) <= 0.01
        and direct.source_event_at between event.source_event_at - interval '20 minutes'
                                      and event.source_event_at + interval '20 minutes'
    ) else true end
    group by machine.id, dates.sale_on
  ), baseline as (
    select machine_id, count(*) as days,
           percentile_cont(0.5) within group (order by amount)::numeric as normal
    from sales where sale_on <> sales_day
    group by machine_id
    having count(*) >= 3 and percentile_cont(0.5) within group (order by amount) >= 150
  ), compared as materialized (
    select machine.id, machine.evidence_number, machine.name, baseline.days, baseline.normal,
           current_sales.amount,
           current_sales.amount is not null or exists (
             select 1 from public.machine_telemetry_state state
             where state.machine_id = machine.id
               and state.last_seen_at >= ((sales_day + 1)::timestamp at time zone 'Europe/Prague')
           ) as seen
    from baseline
    join monitored_machines machine on machine.id = baseline.machine_id
    left join sales current_sales on current_sales.machine_id = machine.id and current_sales.sale_on = sales_day
  ), coverage as (
    select count(*) as comparable, count(amount) as with_sales, count(*) filter (where seen) as seen,
           coalesce(sum(amount), 0) as observed,
           coalesce(sum(normal), 0) as expected
    from compared
  ), sales_drops as (
    select compared.*, round((1 - coalesce(compared.amount, 0) / compared.normal) * 100) as drop_pct
    from compared cross join coverage
    where coverage.comparable >= 5 and coverage.with_sales >= coverage.comparable * 0.65
      and coverage.observed >= coverage.expected * 0.60 and compared.seen
      and coalesce(compared.amount, 0) <= compared.normal * 0.5
  )
  select jsonb_build_object(
    'attendance', coalesce((
      select jsonb_agg(to_jsonb(row) order by row.attendance_date desc, row.id)
      from attendance row
    ), '[]'::jsonb),
    'fuel', coalesce((
      select jsonb_agg(to_jsonb(row) order by row.consumption - row.limit_l desc, row.id)
      from fuel_over row
    ), '[]'::jsonb),
    'sales_drops', coalesce((
      select jsonb_agg(to_jsonb(row) order by row.drop_pct desc, row.id)
      from sales_drops row
    ), '[]'::jsonb),
    'sales_day', sales_day,
    'sales_coverage', (
      select to_jsonb(coverage) || jsonb_build_object('needs_review',
        comparable >= 5 and (with_sales < comparable * 0.65 or observed < expected * 0.60))
      from coverage
    ),
    'fuel_coverage', jsonb_build_object(
      'active', (select count(*) from fleet),
      'with_sample', (select count(*) from fuel),
      'checked', (select count(*) from fuel join fleet on fleet.id = fuel.vehicle_id where fleet.limit_l > 0)
    )
  ) into result;

  return result;
end;
$$;

revoke all on function public.get_dashboard_assistant_monitors_v1() from public, anon;
grant execute on function public.get_dashboard_assistant_monitors_v1() to authenticated, service_role;
notify pgrst, 'reload schema';
commit;
