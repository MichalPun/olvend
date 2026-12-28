begin;

-- Vzor 28, zdaňovací období 2027. Aktivace dalšího roku vyžaduje ověření tiskopisu.
create function public.payroll_ensure_tax_question_2027(p_employee_id uuid)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if current_date > date '2027-12-31' or not exists (
    select from public.employees e
    where e.id=p_employee_id and e.active is not false and e.auth_user_id is not null
      and exists (
        select from public.payroll_employment_contracts c where c.employee_id=e.id
          and c.record_state<>'superseded' and (c.record_state='locked' or c.signed_on is not null)
          and c.valid_from<=date '2027-12-31'
          and (c.valid_to is null or c.valid_to>=date '2027-01-01')
      )
  ) then
    return;
  end if;

  insert into public.payroll_tax_declaration_versions (employee_id,tax_year,form_version,statement_data)
  select p_employee_id,2027,'28','{"awaiting_employee_confirmation":true}'::jsonb
  where not exists (
    select from public.payroll_tax_declaration_versions d
    where d.employee_id=p_employee_id and d.tax_year=2027
  )
  on conflict (employee_id,tax_year,version_no) do nothing;

  insert into public.payroll_tax_self_service (declaration_id)
  select d.id
  from public.payroll_tax_declaration_versions d
  where d.employee_id=p_employee_id and d.tax_year=2027 and d.form_version='28'
    and d.status='draft' and d.document_id is null
    and d.statement_data @> '{"awaiting_employee_confirmation":true}'::jsonb
    and not exists (
      select from public.payroll_tax_declaration_versions successor
      where successor.employee_id=d.employee_id and successor.tax_year=d.tax_year
        and successor.version_no>d.version_no
    )
  on conflict (declaration_id) do nothing;
end;
$$;

create function public.payroll_sync_tax_question_2027()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if tg_table_name='employees' then
    perform public.payroll_ensure_tax_question_2027(new.id);
  else
    perform public.payroll_ensure_tax_question_2027(new.employee_id);
  end if;
  return new;
end;
$$;

revoke all on function public.payroll_ensure_tax_question_2027(uuid) from public,anon,authenticated;
revoke all on function public.payroll_sync_tax_question_2027() from public,anon,authenticated;

create trigger payroll_tax_question_employee_2027
after insert or update of auth_user_id,active on public.employees
for each row execute function public.payroll_sync_tax_question_2027();

create trigger payroll_tax_question_contract_2027
after insert or update of employee_id,record_state,signed_on,valid_from,valid_to on public.payroll_employment_contracts
for each row execute function public.payroll_sync_tax_question_2027();

do $$
declare
  employee record;
begin
  for employee in select e.id from public.employees e where e.active is not false and e.auth_user_id is not null
  loop
    perform public.payroll_ensure_tax_question_2027(employee.id);
  end loop;
end;
$$;

commit;
