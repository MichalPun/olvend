begin;

create table public.payroll_hpp_after_route (
  attendance_day_id bigint primary key references public.attendance_days(id) on delete restrict,
  route_id bigint not null unique references public.route_plans(id) on delete restrict,
  contract_id uuid not null references public.payroll_employment_contracts(id) on delete restrict,
  started_at timestamptz not null default clock_timestamp()
);

alter table public.payroll_hpp_after_route enable row level security;
revoke all on public.payroll_hpp_after_route from public, anon, authenticated;
grant select on public.payroll_hpp_after_route to authenticated, service_role;
create policy "Payroll reads confirmed HPP starts" on public.payroll_hpp_after_route
  for select to authenticated using ((select public.security_active_employee()) and (select public.has_payroll_card_access()));

-- The operator can read or record only their own transition after the confirmed return.
create function public.payroll_hpp_after_route_v90(p_route_id bigint, p_start boolean default false)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_employee uuid;
  v_route public.route_plans%rowtype;
  v_day public.attendance_days%rowtype;
  v_hpp uuid;
  v_started timestamptz;
  v_today date := timezone('Europe/Prague',clock_timestamp())::date;
  v_unavailable constant jsonb := '{"available":false,"started_at":null}';
begin
  select e.id into v_employee from public.employees e where e.auth_user_id=auth.uid() and e.active;
  if v_employee is null then raise exception 'Přístup odepřen.' using errcode='42501'; end if;

  select r.* into v_route from public.route_plans r
  where r.id=p_route_id and r.planned_employee_id=v_employee and r.planning_date=v_today
    and r.planning_date>=date '2027-01-01' and r.return_to_start and r.execution_status='done'
    and r.started_at is not null and r.completed_at between r.started_at and clock_timestamp();
  if not found then return v_unavailable; end if;

  if p_start is true then
    select * into v_day from public.attendance_days
    where employee_id=v_employee and attendance_date=v_today for update;
  else
    select * into v_day from public.attendance_days
    where employee_id=v_employee and attendance_date=v_today;
  end if;
  if v_day.id is null then return v_unavailable; end if;

  select h.started_at into v_started from public.payroll_hpp_after_route h
  where h.attendance_day_id=v_day.id and h.route_id=v_route.id;
  if v_started is not null then
    return jsonb_build_object('available',false,'started_at',v_started);
  end if;

  if v_day.status<>'open' or v_day.actual_end is not null
     or v_day.actual_start is null or v_day.actual_start>v_route.completed_at or v_day.day_type<>'work'
     or exists (
       select 1 from public.route_plans r where r.planned_employee_id=v_employee and r.planning_date=v_today
         and r.id<>v_route.id and (r.execution_status in ('assigned','in_progress')
           or (r.execution_status='done' and r.completed_at>v_route.completed_at))
     ) then return v_unavailable; end if;

  with effective as (
    select distinct on (coalesce(c.version_group_id,c.id)) c.*
    from public.payroll_employment_contracts c
    where c.employee_id=v_employee and c.valid_from<=v_today and c.signed_on is not null
      and c.record_state in ('locked','superseded')
    order by coalesce(c.version_group_id,c.id),c.valid_from desc,c.version_no desc
  ), candidates as (
    select * from effective where valid_to is null or valid_to>=v_today
  )
  select h.id into v_hpp
  from candidates h
  where h.employment_kind='hpp' and h.attendance_tracking and h.job_title !~* '\moper[aá]tor'
    and (select count(*) from candidates c where c.employment_kind='hpp')=1
    and (select count(*) from candidates c where c.employment_kind='dpp' and c.job_title ~* '\moper[aá]tor')=1;

  if v_hpp is null then return v_unavailable; end if;
  if p_start is not true then return jsonb_build_object('available',true,'started_at',null); end if;

  if (
    select e.event_type='break_start' from public.attendance_events e
    where e.attendance_day_id=v_day.id and e.employee_id=v_employee
      and e.event_type in ('break_start','break_end')
    order by e.event_time desc,e.id desc limit 1
  ) then raise exception 'Nejdřív ukončete probíhající přestávku.'; end if;

  insert into public.payroll_hpp_after_route(attendance_day_id,route_id,contract_id)
  values(v_day.id,v_route.id,v_hpp)
  on conflict(attendance_day_id) do nothing
  returning started_at into v_started;
  if v_started is null then return v_unavailable; end if;
  return jsonb_build_object('available',false,'started_at',v_started);
end;
$$;
revoke all on function public.payroll_hpp_after_route_v90(bigint,boolean) from public, anon, authenticated;
grant execute on function public.payroll_hpp_after_route_v90(bigint,boolean) to authenticated;

-- Keep the all-day shift and vehicle log intact. Only the certified post-route
-- interval and breaks contained in that interval flow into the HPP payroll.
create view public.payroll_attendance_sources_v90 with (security_invoker=true) as
select d.id,d.employee_id,d.attendance_date,d.day_type,d.status,d.approval_status,
  d.payable_minutes,d.actual_start,d.actual_end,d.break_minutes,
  h.route_id as hpp_route_id,h.contract_id as hpp_contract_id,h.started_at as hpp_started_at,
  case when r.id is not null and d.actual_start<=h.started_at and d.actual_end>=h.started_at
      and b.valid and b.whole_break_minutes=d.break_minutes
      and d.adjustment_minutes=0
      and not exists (
        select 1 from public.route_plans later where later.planned_employee_id=d.employee_id
          and later.planning_date=d.attendance_date and later.id<>h.route_id and
          (later.execution_status in ('assigned','in_progress') or (later.execution_status='done' and later.completed_at>h.started_at))
      )
    then greatest(0,round(extract(epoch from d.actual_end-h.started_at)/60)::integer-b.hpp_break_minutes)
  end as hpp_payable_minutes,
  b.hpp_break_minutes
from public.attendance_days d
left join public.payroll_hpp_after_route h on h.attendance_day_id=d.id
left join public.route_plans r on r.id=h.route_id and r.planned_employee_id=d.employee_id
  and r.planning_date=d.attendance_date and r.execution_status='done' and r.return_to_start and r.completed_at<=h.started_at
left join lateral (
  select coalesce(bool_and(case when ev.event_type='break_start'
       then ev.next_type='break_end' and ev.event_time>=d.actual_start and ev.next_time<=d.actual_end
       else ev.previous_type='break_start' end is true),true) as valid,
    coalesce(sum(round(extract(epoch from ev.next_time-ev.event_time)/60))
      filter(where ev.event_type='break_start' and ev.next_type='break_end'),0)::integer as whole_break_minutes,
    coalesce(sum(round(extract(epoch from greatest(interval '0',least(d.actual_end,ev.next_time)-
      greatest(h.started_at,ev.event_time)))/60))
      filter(where ev.event_type='break_start' and ev.next_type='break_end'),0)::integer as hpp_break_minutes
  from (
    select e.event_type,e.event_time,lead(e.event_type) over events as next_type,
      lead(e.event_time) over events as next_time,lag(e.event_type) over events as previous_type
    from public.attendance_events e where e.attendance_day_id=d.id and e.employee_id=d.employee_id
      and e.event_type in ('break_start','break_end')
    window events as (order by e.event_time,e.id)
  ) ev
) b on h.attendance_day_id is not null;
revoke all on public.payroll_attendance_sources_v90 from public, anon, authenticated;
grant select on public.payroll_attendance_sources_v90 to authenticated, service_role;

create or replace function public.payroll_allocate_day(p_kind text, p_source_id bigint, p_date date, p_contract uuid, p_vacation_minutes integer default null, p_only_missing boolean default false)
returns public.payroll_day_allocations language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid;
  v_employee uuid;
  v_minutes integer;
  v_hpp_contract uuid;
  v_saved public.payroll_day_allocations;
begin
  if not public.has_payroll_card_access() then raise exception 'Přístup odepřen.'; end if;
  select id into strict v_actor from public.employees where auth_user_id = auth.uid() and active is not false;
  case p_kind
    when 'route' then
      select time.employee_id, time.planned_minutes into v_employee, v_minutes
      from public.payroll_route_plan_times time join public.route_plans route on route.id = time.route_id
      where time.route_id = p_source_id and time.work_date = p_date and time.frozen_at is not null and route.execution_status = 'done';
    when 'attendance' then
      select a.employee_id, case when a.hpp_started_at is not null then a.hpp_payable_minutes else a.payable_minutes end,
        a.hpp_contract_id into v_employee, v_minutes, v_hpp_contract
      from public.payroll_attendance_sources_v90 a
      where a.id = p_source_id and a.attendance_date = p_date and a.day_type = 'work'
        and a.status in ('closed','approved') and a.approval_status in ('not_required','approved')
        and (a.hpp_contract_id = p_contract or (a.hpp_started_at is null and not exists (
          select 1 from public.route_plans route where route.planned_employee_id = a.employee_id
          and route.planning_date = p_date and route.execution_status in ('assigned','in_progress','done')
        )));
    when 'vacation' then
      select employee_id, p_vacation_minutes into v_employee, v_minutes from public.hr_requests
      where id = p_source_id and p_date between date_from and date_to and status = 'approved' and request_type = 'vacation'
        and (start_time is null or p_vacation_minutes <= floor(extract(epoch from end_time - start_time) / 60));
    else raise exception 'Neznámý zdroj pracovní doby.';
  end case;
  if v_employee is null or coalesce(v_minutes, 0) <= 0 then
    raise exception 'Zdroj nemá ověřený čas pro přidělení k úvazku.';
  end if;
  if not exists (
    select 1 from public.payroll_employment_contracts contract
    where contract.id = p_contract and contract.employee_id = v_employee
      and contract.valid_from <= p_date and (contract.valid_to is null or contract.valid_to >= p_date)
      and contract.employment_kind in ('hpp','dpp','dpc')
      and (v_hpp_contract is null or contract.employment_kind = 'hpp')
      and (p_kind <> 'route' or not exists (
        select 1 from public.payroll_hpp_after_route h where h.route_id = p_source_id
      ) or (contract.employment_kind = 'dpp' and contract.job_title ~* '\moper[aá]tor'))
      and (p_kind <> 'attendance' or coalesce(contract.job_title, '') !~* '\moper[aá]tor')
      and not exists (
        select 1 from public.payroll_employment_contracts later
        where later.version_group_id = coalesce(contract.version_group_id, contract.id)
          and later.valid_from <= p_date and later.valid_from > contract.valid_from and later.record_state in ('locked','superseded')
      )
  ) then raise exception 'Vybraný vztah není pro tento zdroj a den použitelný.'; end if;
  insert into public.payroll_day_allocations (employee_id, contract_id, source_type, source_id, work_date, assigned_minutes, assigned_by)
  values (v_employee, p_contract, p_kind, p_source_id, p_date, v_minutes, v_actor)
  on conflict (source_type, source_id, work_date) do update set
    contract_id = excluded.contract_id, assigned_minutes = excluded.assigned_minutes,
    assigned_by = excluded.assigned_by, assigned_at = now()
  where payroll_day_allocations.employee_id = excluded.employee_id and not p_only_missing
  returning * into v_saved;
  if v_saved.source_id is null and p_only_missing then
    select * into v_saved from public.payroll_day_allocations where source_type = p_kind
      and source_id = p_source_id and work_date = p_date and employee_id = v_employee
      and contract_id = p_contract and assigned_minutes = v_minutes;
  end if;
  if v_saved.source_id is null then raise exception 'Změnu přiřazení zdroje je třeba ověřit.'; end if;
  return v_saved;
end;
$$;


notify pgrst,'reload schema';
commit;
