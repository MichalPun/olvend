begin;

create table if not exists public.payroll_route_plan_times (
  route_id bigint primary key references public.route_plans(id) on delete cascade,
  employee_id uuid not null references public.employees(id),
  work_date date not null,
  planned_minutes integer not null check (planned_minutes > 0),
  frozen_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.payroll_route_plan_times enable row level security;
revoke all on public.payroll_route_plan_times from public, anon, authenticated;
grant select on public.payroll_route_plan_times to authenticated;
drop policy if exists security_active_employee_gate on public.payroll_route_plan_times;
create policy security_active_employee_gate on public.payroll_route_plan_times
as restrictive for all to authenticated
using ((select public.security_active_employee()))
with check ((select public.security_active_employee()));
drop policy if exists "Payroll reads planned time snapshots" on public.payroll_route_plan_times;
create policy "Payroll reads planned time snapshots" on public.payroll_route_plan_times
for select to authenticated using (public.has_payroll_card_access());

create or replace function public.capture_payroll_route_plan_time()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_raw text := new.route_payload #>> '{route_time_budget,estimated_total_minutes}';
  v_minutes integer;
begin
  if new.planning_date is null or new.planning_date < date '2027-01-01' or new.planning_date >= date '2028-01-01' then
    if tg_op = 'UPDATE' and old.planning_date >= date '2027-01-01' and old.planning_date < date '2028-01-01' then
      delete from public.payroll_route_plan_times where route_id = new.id and frozen_at is null;
    end if;
    return new;
  end if;
  if new.execution_status = 'cancelled' then return new; end if;
  if new.execution_status = 'draft' or new.planned_employee_id is null then
    delete from public.payroll_route_plan_times where route_id = new.id and frozen_at is null;
    return new;
  end if;
  if v_raw ~ '^[0-9]{1,6}(\.[0-9]{1,8})?$' then
    v_minutes := round(v_raw::numeric)::integer;
  end if;
  if coalesce(v_minutes, 0) <= 0 then
    delete from public.payroll_route_plan_times where route_id = new.id and frozen_at is null;
    return new;
  end if;
  insert into public.payroll_route_plan_times as snapshot (route_id, employee_id, work_date, planned_minutes, frozen_at)
  values (new.id, new.planned_employee_id, new.planning_date, v_minutes,
    case when new.execution_status in ('in_progress','done') then now() else null end)
  on conflict (route_id) do update
  set employee_id = case when excluded.frozen_at is null then excluded.employee_id else snapshot.employee_id end,
      work_date = case when excluded.frozen_at is null then excluded.work_date else snapshot.work_date end,
      planned_minutes = case when excluded.frozen_at is null then excluded.planned_minutes else snapshot.planned_minutes end,
      frozen_at = excluded.frozen_at, updated_at = now()
  where snapshot.frozen_at is null;
  return new;
end;
$$;

revoke all on function public.capture_payroll_route_plan_time() from public;
drop trigger if exists payroll_route_plan_time on public.route_plans;
create trigger payroll_route_plan_time
  after insert or update of planned_employee_id, planning_date, route_payload, execution_status on public.route_plans
  for each row execute function public.capture_payroll_route_plan_time();

create table if not exists public.payroll_day_allocations (
  employee_id uuid not null references public.employees(id),
  contract_id uuid not null references public.payroll_employment_contracts(id),
  source_type text not null check (source_type in ('route','attendance','vacation')),
  source_id bigint not null,
  work_date date not null,
  assigned_minutes integer not null check (assigned_minutes > 0 and assigned_minutes <= 1440),
  assigned_by uuid not null references public.employees(id),
  assigned_at timestamptz not null default now(),
  primary key (source_type, source_id, work_date)
);

alter table public.payroll_day_allocations enable row level security;
revoke all on public.payroll_day_allocations from public, anon, authenticated;
grant select on public.payroll_day_allocations to authenticated;
drop policy if exists security_active_employee_gate on public.payroll_day_allocations;
create policy security_active_employee_gate on public.payroll_day_allocations
as restrictive for all to authenticated
using ((select public.security_active_employee()))
with check ((select public.security_active_employee()));
drop policy if exists "Payroll reads allocations" on public.payroll_day_allocations;
create policy "Payroll reads allocations" on public.payroll_day_allocations
for select to authenticated using (public.has_payroll_card_access());

drop function if exists public.payroll_allocate_day(text,bigint,date,uuid,integer);
create or replace function public.payroll_allocate_day(p_kind text, p_source_id bigint, p_date date, p_contract uuid, p_vacation_minutes integer default null, p_only_missing boolean default false)
returns public.payroll_day_allocations language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor uuid;
  v_employee uuid;
  v_minutes integer;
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
      select employee_id, payable_minutes into v_employee, v_minutes from public.attendance_days
      where id = p_source_id and attendance_date = p_date and day_type = 'work'
        and status in ('closed','approved') and approval_status in ('not_required','approved')
        and not exists (
          select 1 from public.route_plans route where route.planned_employee_id = attendance_days.employee_id
          and route.planning_date = p_date and route.execution_status in ('assigned','in_progress','done')
        );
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

revoke all on function public.payroll_allocate_day(text,bigint,date,uuid,integer,boolean) from public;
grant execute on function public.payroll_allocate_day(text,bigint,date,uuid,integer,boolean) to authenticated;

create table if not exists public.payroll_settlements_2027 (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id),
  period_month date not null check (period_month >= date '2027-01-01' and period_month < date '2028-01-01' and extract(day from period_month) = 1),
  inputs jsonb not null,
  result jsonb not null,
  source_snapshot jsonb not null,
  prepared_by uuid not null references public.employees(id),
  prepared_at timestamptz not null default now(),
  payslip_id bigint unique references public.payroll_payslips(id),
  published_at timestamptz,
  check (jsonb_typeof(inputs) = 'object' and jsonb_typeof(result) = 'object' and jsonb_typeof(source_snapshot) = 'object'),
  check ((payslip_id is null) = (published_at is null))
);

alter table public.payroll_settlements_2027 enable row level security;
revoke all on public.payroll_settlements_2027 from public, anon, authenticated;
grant select on public.payroll_settlements_2027 to authenticated;
grant select, insert, update on public.payroll_settlements_2027 to service_role;
drop policy if exists security_active_employee_gate on public.payroll_settlements_2027;
create policy security_active_employee_gate on public.payroll_settlements_2027
as restrictive for all to authenticated
using ((select public.security_active_employee()))
with check ((select public.security_active_employee()));
drop policy if exists "Payroll reads own company settlements" on public.payroll_settlements_2027;
create policy "Payroll reads own company settlements" on public.payroll_settlements_2027
for select to authenticated using (public.has_payroll_card_access());
create unique index if not exists payroll_one_published_settlement_2027
on public.payroll_settlements_2027 (employee_id, period_month) where payslip_id is not null;

create unique index if not exists payroll_one_automatic_draft_2027
on public.payroll_settlements_2027 (employee_id, period_month, (source_snapshot->>'automaticRevision'))
where source_snapshot->>'automaticRevision' is not null;

create or replace function public.guard_generated_payroll_slip()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.payroll_settlements_2027 where payslip_id = old.id)
    and (to_jsonb(old) - 'updated_at' - 'read_at') is distinct from (to_jsonb(new) - 'updated_at' - 'read_at') then
    raise exception 'Vydanou výplatnici z mzdové uzávěrky je třeba opravit opravnou uzávěrkou.';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_generated_payroll_slip() from public;
drop trigger if exists protect_generated_payroll_slip on public.payroll_payslips;
create trigger protect_generated_payroll_slip before update on public.payroll_payslips
for each row execute function public.guard_generated_payroll_slip();

create or replace function public.payroll_publish_generated_slip(p_settlement uuid, p_actor uuid, p_path text, p_file_name text, p_size bigint)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_settlement public.payroll_settlements_2027;
  v_slip bigint;
begin
  select * into strict v_settlement from public.payroll_settlements_2027 where id = p_settlement for update;
  if v_settlement.payslip_id is not null then return v_settlement.payslip_id; end if;
  if not exists (select 1 from public.employees where id = p_actor and active is not false
      and (lower(role) = 'admin' or coalesce(permissions->>'payroll','false') = 'true')) then
    raise exception 'Přístup odepřen.';
  end if;
  if p_path <> format('%s/%s/%s.pdf', v_settlement.employee_id, v_settlement.period_month, v_settlement.id)
      or p_size <= 0 or not exists (select 1 from storage.objects where bucket_id = 'payroll-payslips' and name = p_path) then
    raise exception 'Soubor výplatnice chybí nebo neodpovídá uzávěrce.';
  end if;
  insert into public.payroll_payslips (employee_id, period_month, file_path, file_name, mime_type,
    file_size_bytes, status, published_at, published_by, created_by)
  values (v_settlement.employee_id, v_settlement.period_month, p_path, p_file_name, 'application/pdf', p_size, 'published', now(), p_actor, p_actor)
  returning id into v_slip;
  update public.payroll_settlements_2027 set payslip_id = v_slip, published_at = now() where id = v_settlement.id;
  return v_slip;
end;
$$;

revoke all on function public.payroll_publish_generated_slip(uuid,uuid,text,text,bigint) from public, anon, authenticated;
grant execute on function public.payroll_publish_generated_slip(uuid,uuid,text,text,bigint) to service_role;

commit;
