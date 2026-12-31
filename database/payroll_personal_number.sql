begin;

lock table public.payroll_employee_profiles in share row exclusive mode;
create sequence if not exists public.payroll_personal_number_seq as bigint;
revoke all on sequence public.payroll_personal_number_seq from public, anon, authenticated;

select setval(
  'public.payroll_personal_number_seq',
  greatest(
    (select last_value + case when is_called then 1 else 0 end from public.payroll_personal_number_seq),
    (select coalesce(max(btrim(personal_number)::bigint), 0) + 1
     from public.payroll_employee_profiles
     where btrim(personal_number) ~ '^[0-9]{1,18}$')
  ),
  false
);

create or replace function public.payroll_assign_personal_number()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  assigned text;
begin
  if tg_op = 'UPDATE' then
    if new.employee_id is distinct from old.employee_id then
      raise exception 'Osobní číslo je vázané na zaměstnance.' using errcode = '22023';
    end if;
    assigned := nullif(btrim(old.personal_number), '');
    if assigned is not null then
      if new.personal_number is distinct from old.personal_number then
        raise exception 'Osobní číslo přiděluje OLVEND automaticky.' using errcode = '22023';
      end if;
      return new;
    end if;
  else
    select personal_number into assigned
    from public.payroll_employee_profiles
    where employee_id = new.employee_id;
  end if;

  if nullif(btrim(new.personal_number), '') is not null
     and new.personal_number is distinct from assigned then
    raise exception 'Osobní číslo přiděluje OLVEND automaticky.' using errcode = '22023';
  end if;

  if nullif(btrim(assigned), '') is null then
    assigned := nextval('public.payroll_personal_number_seq')::text;
    assigned := lpad(assigned, greatest(2, length(assigned)), '0');
  end if;
  new.personal_number := assigned;
  return new;
end;
$$;

revoke all on function public.payroll_assign_personal_number() from public, anon, authenticated;

drop trigger if exists payroll_assign_personal_number on public.payroll_employee_profiles;
create trigger payroll_assign_personal_number
  before insert or update of employee_id, personal_number on public.payroll_employee_profiles
  for each row execute function public.payroll_assign_personal_number();

update public.payroll_employee_profiles
set personal_number = null
where nullif(btrim(personal_number), '') is null;

alter table public.payroll_employee_profiles alter column personal_number set not null;

create or replace function public.payroll_create_employee_number()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  insert into public.payroll_employee_profiles (employee_id)
  values (new.id)
  on conflict (employee_id) do nothing;
  return new;
end;
$$;

revoke all on function public.payroll_create_employee_number() from public, anon, authenticated;

drop trigger if exists payroll_create_employee_number on public.employees;
create trigger payroll_create_employee_number
  after insert on public.employees
  for each row execute function public.payroll_create_employee_number();

commit;
