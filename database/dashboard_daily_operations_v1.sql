begin;

create or replace function public.get_dashboard_daily_operations_v1()
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog, public
as $$
declare
  today date := (current_timestamp at time zone 'Europe/Prague')::date;
  result jsonb;
begin
  if current_user <> 'service_role' and not exists (
    select 1 from public.employees
    where auth_user_id = auth.uid() and active and lower(trim(role)) = 'admin'
  ) then
    raise exception 'Provozní přehled asistenta je dostupný správci OLVENDU.' using errcode = '42501';
  end if;

  with service as materialized (
    select id, title, due_date, priority, assigned_employee_id
    from public.service_requests
    where status in ('new', 'assigned', 'in_progress')
      and (priority = 'critical' or due_date <= today or assigned_employee_id is null)
  ), route as materialized (
    select id, title, planning_date, planning_date < today as late
    from public.route_plans
    where planning_date between today - 7 and today + 2
      and (
        (planning_date >= today and planned_employee_id is null and execution_status in ('draft', 'assigned', 'ready'))
        or (planning_date < today and execution_status in ('assigned', 'ready', 'in_progress'))
      )
  ), vehicle as materialized (
    select log.id, log.vehicle_id, log.log_date, car.plate, car.name
    from public.vehicle_operation_logs log
    left join public.vehicles car on car.id = log.vehicle_id
    where log.log_date between today - 7 and today and log.status = 'review'
  )
  select jsonb_build_object(
    'date', today,
    'counts', jsonb_build_object(
      'service_critical', (select count(*) from service where priority = 'critical'),
      'service_due', (select count(*) from service where due_date <= today),
      'service_unassigned', (select count(*) from service where assigned_employee_id is null),
      'routes_unassigned', (select count(*) from route where not late),
      'routes_late', (select count(*) from route where late),
      'vehicle_logs', (select count(*) from vehicle)
    ),
    'service', coalesce((
      select jsonb_agg(to_jsonb(row)) from (
        select id, title, due_date, coalesce(priority = 'critical', false) as critical,
               coalesce(due_date <= today, false) as due, assigned_employee_id is null as unassigned
        from service
        order by (priority = 'critical') desc nulls last,
                 (due_date <= today) desc nulls last, due_date nulls last, id
        limit 15
      ) row
    ), '[]'::jsonb),
    'routes', coalesce((
      select jsonb_agg(to_jsonb(row)) from (
        select * from route order by late desc, planning_date, id limit 15
      ) row
    ), '[]'::jsonb),
    'vehicle_logs', coalesce((
      select jsonb_agg(to_jsonb(row)) from (
        select * from vehicle order by log_date desc, id desc limit 10
      ) row
    ), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

revoke all on function public.get_dashboard_daily_operations_v1() from public, anon;
grant execute on function public.get_dashboard_daily_operations_v1() to authenticated, service_role;

notify pgrst, 'reload schema';
commit;
