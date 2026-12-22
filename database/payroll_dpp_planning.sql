begin;

create table if not exists public.payroll_dpp_planning_people (
  employee_id uuid primary key references public.employees(id),
  starts_on date not null
);

insert into public.payroll_dpp_planning_people (employee_id, starts_on)
select employee_id, date '2027-01-01'
from public.payroll_employment_contracts
where employment_kind = 'dpp' and id in (
  '77015295-1f59-48a2-ac1c-c290abfaf612',
  'abc8ab14-9741-4c94-9892-46ad36b52e82'
)
on conflict (employee_id) do nothing;

create table if not exists public.payroll_dpp_route_marks (
  route_id bigint primary key references public.route_plans(id) on delete cascade,
  employee_id uuid not null references public.employees(id),
  work_date date not null,
  counts_for_dpp boolean not null,
  updated_at timestamptz not null default now(),
  updated_by uuid not null references public.employees(id)
);

alter table public.payroll_dpp_planning_people enable row level security;
alter table public.payroll_dpp_route_marks enable row level security;
revoke all on public.payroll_dpp_planning_people, public.payroll_dpp_route_marks from public, anon, authenticated;

create or replace function public.payroll_dpp_planning_overview(p_date date)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  with period as (
    select date_trunc('month', p_date)::date as month_start,
           date_trunc('year', p_date)::date as year_start,
           (now() at time zone 'Europe/Prague')::date as today
    where public.security_active_employee() and public.has_payroll_card_access()
  ), people as (
    select employee.id, concat_ws(' ', employee.name, employee.surname) as name, config.starts_on
    from period
    join public.payroll_dpp_planning_people config on config.starts_on <= p_date
    join public.employees employee on employee.id = config.employee_id and employee.active is not false
  ), actual as (
    select entry.*
    from period
    join public.payroll_contract_time_entries entry
      on entry.work_date >= period.year_start and entry.work_date < period.year_start + interval '1 year'
      and entry.work_date <= period.today
    join people on people.id = entry.employee_id
    join public.payroll_employment_contracts contract on contract.id = entry.contract_id
      and contract.employee_id = entry.employee_id and contract.employment_kind = 'dpp'
  ), routes as (
    select route.id, route.title, route.planning_date, route.planned_employee_id as employee_id,
      route.execution_status,
      coalesce(mark.counts_for_dpp, contract.employment_kind = 'dpp') as counts_for_dpp,
      coalesce(snapshot.planned_minutes, case
        when route.route_payload #>> '{route_time_budget,estimated_total_minutes}' ~ '^[0-9]{1,6}(\.[0-9]{1,8})?$'
        then nullif(round((route.route_payload #>> '{route_time_budget,estimated_total_minutes}')::numeric)::integer, 0)
      end) as planned_minutes
    from period
    join public.route_plans route
      on route.planning_date >= period.year_start and route.planning_date < period.year_start + interval '1 year'
      and route.execution_status in ('assigned','in_progress','done')
    join people on people.id = route.planned_employee_id and route.planning_date >= people.starts_on
    left join public.payroll_dpp_route_marks mark on mark.route_id = route.id
      and mark.employee_id = people.id and mark.work_date = route.planning_date
    left join public.payroll_route_plan_times snapshot on snapshot.route_id = route.id
      and snapshot.employee_id = people.id and snapshot.work_date = route.planning_date
    left join public.payroll_day_allocations allocation on allocation.source_type = 'route'
      and allocation.source_id = route.id and allocation.employee_id = people.id and allocation.work_date = route.planning_date
    left join public.payroll_employment_contracts contract on contract.id = allocation.contract_id
  ), month_routes as (
    select routes.* from routes cross join period
    where planning_date >= period.month_start and planning_date < period.month_start + interval '1 month'
  )
  select jsonb_build_object('people', coalesce((
    select jsonb_agg(jsonb_build_object(
      'employee_id', people.id, 'name', people.name,
      'planned_minutes', coalesce((select sum(planned_minutes) from month_routes where employee_id = people.id and counts_for_dpp), 0),
      'actual_minutes', coalesce((select sum(minutes) from actual where employee_id = people.id), 0),
      'missing_plan', (select count(*) from month_routes where employee_id = people.id and counts_for_dpp and planned_minutes is null),
      'unmarked', (select count(*) from month_routes where employee_id = people.id and counts_for_dpp is null),
      'unconfirmed_days', (select count(distinct planning_date) from routes
        where employee_id = people.id and counts_for_dpp and execution_status = 'done' and planning_date <= period.today
          and not exists (select 1 from actual where actual.employee_id = people.id and actual.work_date = routes.planning_date)),
      'agreements', coalesce((
        select jsonb_agg(to_jsonb(agreement) order by agreement.job_title, agreement.id)
        from (
          select distinct on (coalesce(c.version_group_id,c.id)) c.id, c.job_title,
            actual.minutes, actual.note
          from public.payroll_employment_contracts c
          left join actual on actual.contract_id = c.id and actual.work_date = p_date
            and actual.source_type = 'attendance' and actual.source_id = 'dpp-planning-daily'
          where c.employee_id = people.id and c.employment_kind = 'dpp' and c.signed_on is not null
            and c.record_state in ('locked','superseded') and p_date >= c.valid_from
            and (c.valid_to is null or p_date <= c.valid_to) and p_date <= period.today
          order by coalesce(c.version_group_id,c.id), c.valid_from desc, c.version_no desc
        ) agreement
      ), '[]'::jsonb)
    ) order by people.name) from people cross join period
  ), '[]'::jsonb),
  'routes', coalesce((select jsonb_agg(to_jsonb(month_routes) order by planning_date desc,id) from month_routes), '[]'::jsonb));
$$;

create or replace function public.payroll_set_dpp_route_mark(p_route bigint, p_employee uuid, p_date date, p_dpp boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid;
begin
  if not (public.security_active_employee() and public.has_payroll_card_access()) then
    raise exception 'Přístup odepřen.' using errcode = '42501';
  end if;
  select id into strict v_actor from public.employees where auth_user_id = auth.uid() and active is not false;
  perform 1 from public.route_plans route
    join public.payroll_dpp_planning_people config on config.employee_id = route.planned_employee_id
    where route.id = p_route and route.planned_employee_id = p_employee
      and route.planning_date = p_date and route.planning_date >= config.starts_on
      and route.execution_status in ('assigned','in_progress','done')
    for update of route;
  if not found or p_dpp is null then raise exception 'Trasa už v tomto plánu není. Obnovte přehled.'; end if;
  insert into public.payroll_dpp_route_marks (route_id, employee_id, work_date, counts_for_dpp, updated_by)
  values (p_route, p_employee, p_date, p_dpp, v_actor)
  on conflict (route_id) do update set employee_id = excluded.employee_id, work_date = excluded.work_date,
    counts_for_dpp = excluded.counts_for_dpp, updated_at = now(), updated_by = excluded.updated_by;
end;
$$;

create or replace function public.payroll_record_dpp_actual(p_contract uuid, p_date date, p_minutes integer, p_evidence text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid;
  v_employee uuid;
  v_agreement uuid;
begin
  if not (public.security_active_employee() and public.has_payroll_card_access()) then
    raise exception 'Přístup odepřen.' using errcode = '42501';
  end if;
  if p_date is null or p_date > (now() at time zone 'Europe/Prague')::date
    or p_minutes is null or p_minutes not between 0 and 1440
    or length(coalesce(btrim(p_evidence),'')) not between 3 and 300 then
    raise exception 'Doplňte skutečný den, počet minut a podklad z evidence pracovní doby.';
  end if;
  select id into strict v_actor from public.employees where auth_user_id = auth.uid() and active is not false;
  select c.employee_id, coalesce(c.version_group_id,c.id) into v_employee, v_agreement
    from public.payroll_employment_contracts c
    join public.payroll_dpp_planning_people config on config.employee_id = c.employee_id and p_date >= config.starts_on
    where c.id = p_contract and c.employment_kind = 'dpp' and c.signed_on is not null
      and c.record_state in ('locked','superseded') and p_date >= c.valid_from
      and (c.valid_to is null or p_date <= c.valid_to)
      and not exists (select 1 from public.payroll_employment_contracts newer
        where coalesce(newer.version_group_id,newer.id) = coalesce(c.version_group_id,c.id)
          and newer.signed_on is not null and newer.record_state in ('locked','superseded')
          and newer.valid_from <= p_date and (newer.valid_to is null or newer.valid_to >= p_date)
          and (newer.valid_from,newer.version_no) > (c.valid_from,c.version_no));
  if v_employee is null then raise exception 'Pro vybraný den chybí platná podepsaná DPP.'; end if;
  perform 1 from public.payroll_dpp_planning_people where employee_id = v_employee for update;
  if exists (
    select 1 from public.payroll_contract_time_entries entry
    join public.payroll_employment_contracts c on c.id = entry.contract_id
    where entry.employee_id = v_employee and entry.work_date = p_date
      and coalesce(c.version_group_id,c.id) = v_agreement
      and (entry.contract_id, entry.source_type, coalesce(entry.source_id,'')) <>
        (p_contract, 'attendance', 'dpp-planning-daily')
  ) then raise exception 'Pro tuto dohodu a den už existuje jiný záznam práce. Zkontrolujte jej v evidenci.'; end if;
  if p_minutes = 0 then
    delete from public.payroll_contract_time_entries where contract_id = p_contract and work_date = p_date
      and source_type = 'attendance' and source_id = 'dpp-planning-daily';
    return;
  end if;
  insert into public.payroll_contract_time_entries
    (employee_id, contract_id, work_date, minutes, source_type, source_id, note, updated_by)
  values (v_employee, p_contract, p_date, p_minutes, 'attendance', 'dpp-planning-daily', btrim(p_evidence), v_actor)
  on conflict (contract_id, work_date, source_type, source_id) do update
    set minutes = excluded.minutes, note = excluded.note, updated_by = excluded.updated_by;
end;
$$;

revoke all on function public.payroll_dpp_planning_overview(date),
  public.payroll_set_dpp_route_mark(bigint,uuid,date,boolean),
  public.payroll_record_dpp_actual(uuid,date,integer,text) from public, anon;
grant execute on function public.payroll_dpp_planning_overview(date),
  public.payroll_set_dpp_route_mark(bigint,uuid,date,boolean),
  public.payroll_record_dpp_actual(uuid,date,integer,text) to authenticated;

commit;
