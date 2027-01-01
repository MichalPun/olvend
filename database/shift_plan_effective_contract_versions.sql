begin;

create or replace function public.validate_shift_plan_contract_assignment()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
declare
  previous_contract uuid;
  relation public.payroll_employment_contracts%rowtype;
begin
  if tg_op <> 'INSERT' then previous_contract := old.contract_id; end if;
  if tg_op = 'DELETE' then
    if previous_contract is not null and auth.uid() is not null and not coalesce(public.has_payroll_card_access(), false) then
      raise exception 'Směnu s přiřazeným úvazkem může odebrat jen uživatel s přístupem ke mzdovým kartám.';
    end if;
    return old;
  end if;

  if new.contract_id is null and previous_contract is null then return new; end if;
  if tg_op = 'UPDATE' and new.contract_id is not distinct from previous_contract
    and new.employee_id = old.employee_id and new.plan_date = old.plan_date
    and new.shift_type = old.shift_type and new.shift_plan_id = old.shift_plan_id then
    return new;
  end if;
  if auth.uid() is not null and not coalesce(public.has_payroll_card_access(), false) then
    raise exception 'Pro změnu přiřazení směny potřebujete přístup ke mzdovým kartám.';
  end if;
  if new.contract_id is null then return new; end if;
  if new.shift_type in ('day_off', 'holiday', 'vacation', 'sick') then
    raise exception 'Pracovní úvazek lze přiřadit pouze k pracovní směně.';
  end if;

  select * into relation from public.payroll_employment_contracts
    where id = new.contract_id for share;
  if not found or relation.employee_id <> new.employee_id
    or relation.employment_kind not in ('hpp', 'dpp', 'dpc')
    or relation.record_state not in ('locked', 'superseded')
    or relation.valid_from is null or relation.valid_from > new.plan_date
    or relation.valid_to < new.plan_date
    or relation.id is distinct from (
      select candidate.id
      from public.payroll_employment_contracts candidate
      where candidate.employee_id = relation.employee_id
        and coalesce(candidate.version_group_id, candidate.id) = coalesce(relation.version_group_id, relation.id)
        and candidate.record_state in ('locked', 'superseded')
        and candidate.valid_from <= new.plan_date
        and not (
          candidate.record_state = 'superseded' and exists (
            select 1 from public.payroll_employment_contracts current_contract
            where current_contract.employee_id = relation.employee_id
              and coalesce(current_contract.version_group_id, current_contract.id) = coalesce(relation.version_group_id, relation.id)
              and current_contract.current_version
              and current_contract.record_state = 'locked'
              and current_contract.version_no < candidate.version_no
          )
        )
      order by candidate.valid_from desc, candidate.version_no desc
      limit 1
  ) then
    raise exception 'Vyberte úvazek tohoto zaměstnance platný v den směny.';
  end if;
  return new;
end;
$$;

revoke all on function public.validate_shift_plan_contract_assignment() from public, anon, authenticated;

commit;
