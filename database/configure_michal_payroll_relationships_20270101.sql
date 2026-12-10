-- Michal Punčochář: three independent payroll relationships effective 2027-01-01.
-- Records remain drafts until the contractual scope, workplace and signed documents are completed.

begin;

do $$
declare
  v_employee_id uuid;
  v_hpp public.payroll_employment_contracts%rowtype;
begin
  select employee.id into v_employee_id
  from public.employees employee
  where employee.active is not false
    and lower(employee.name) = 'michal'
    and lower(employee.surname) = 'punčochář'
  order by employee.created_at
  limit 1;

  if v_employee_id is null then
    raise exception 'Michal Punčochář was not found.';
  end if;

  select contract.* into v_hpp
  from public.payroll_employment_contracts contract
  where contract.employee_id = v_employee_id
    and contract.employment_kind = 'hpp'
    and contract.current_version
    and contract.record_state <> 'superseded'
  order by contract.valid_from desc nulls last, contract.created_at desc
  limit 1;

  if v_hpp.id is null then
    raise exception 'Current HPP relationship was not found.';
  end if;

  if exists (
    select 1
    from public.payroll_employment_contracts contract
    where contract.employee_id = v_employee_id
      and contract.employment_kind = 'hpp'
      and contract.valid_from = date '2027-01-01'
      and contract.record_state = 'draft'
  ) then
    update public.payroll_employment_contracts contract
    set job_title = 'Obchodní ředitel',
        pay_type = 'monthly',
        base_amount = 31000,
        wage_effective_from = date '2027-01-01',
        weekly_hours = coalesce(contract.weekly_hours, v_hpp.weekly_hours, 40),
        schedule_hours_per_week = coalesce(contract.schedule_hours_per_week, v_hpp.schedule_hours_per_week, v_hpp.weekly_hours, 40),
        primary_contract = true,
        social_insurance_participation = true,
        health_insurance_participation = true,
        small_scale_employment = false,
        note = 'Rozpracovaný dodatek účinný od 1. 1. 2027; měsíční mzda potvrzena 10. 12. 2026.',
        updated_at = now()
    where contract.employee_id = v_employee_id
      and contract.employment_kind = 'hpp'
      and contract.valid_from = date '2027-01-01'
      and contract.record_state = 'draft';
  else
    insert into public.payroll_employment_contracts (
      employee_id, employment_kind, job_title, department, workplace, cz_isco_code,
      valid_from, valid_to, status, weekly_hours, work_pattern, pay_type, base_amount,
      social_insurance_participation, health_insurance_participation,
      small_scale_employment, primary_contract, attendance_tracking,
      route_bonus_eligible, note, version_group_id, version_no,
      parent_contract_id, current_version, record_state, contract_term,
      work_description, work_location_type, schedule_hours_per_week,
      schedule_days_per_week, shift_pattern, wage_effective_from,
      payment_frequency, notice_terms, collective_agreement,
      social_security_authority, insurer_registration_state, payroll_notes
    ) values (
      v_employee_id, 'hpp', 'Obchodní ředitel', v_hpp.department, v_hpp.workplace, v_hpp.cz_isco_code,
      date '2027-01-01', v_hpp.valid_to, 'draft', coalesce(v_hpp.weekly_hours, 40),
      v_hpp.work_pattern, 'monthly', 31000,
      true, true, false, true, v_hpp.attendance_tracking,
      v_hpp.route_bonus_eligible,
      'Rozpracovaný dodatek účinný od 1. 1. 2027; měsíční mzda potvrzena 10. 12. 2026.',
      coalesce(v_hpp.version_group_id, v_hpp.id), v_hpp.version_no + 1,
      v_hpp.id, false, 'draft', v_hpp.contract_term,
      v_hpp.work_description, v_hpp.work_location_type,
      coalesce(v_hpp.schedule_hours_per_week, v_hpp.weekly_hours, 40),
      v_hpp.schedule_days_per_week, v_hpp.shift_pattern, date '2027-01-01',
      'monthly', v_hpp.notice_terms, v_hpp.collective_agreement,
      v_hpp.social_security_authority, v_hpp.insurer_registration_state,
      'Před uzamčením doplnit pracoviště, rozsah práce a podepsaný dodatek.'
    );
  end if;

  update public.payroll_employment_contracts contract
  set valid_from = date '2027-01-01',
      wage_effective_from = date '2027-01-01',
      job_title = 'Operátor',
      pay_type = 'monthly',
      base_amount = 12499,
      work_pattern = 'irregular',
      primary_contract = false,
      attendance_tracking = true,
      route_bonus_eligible = true,
      social_insurance_participation = null,
      health_insurance_participation = null,
      small_scale_employment = false,
      status = 'draft',
      note = 'Rozpracovaná DPP účinná od 1. 1. 2027; měsíční odměna potvrzena 10. 12. 2026.',
      payroll_notes = 'Před uzamčením doplnit sjednaný rozsah, dobu trvání a vyhodnotit odvody podle hranice platné pro DPP v roce 2027.',
      updated_at = now()
  where contract.employee_id = v_employee_id
    and contract.employment_kind = 'dpp'
    and lower(contract.job_title) = 'operátor'
    and contract.record_state = 'draft';

  if not exists (
    select 1
    from public.payroll_employment_contracts contract
    where contract.employee_id = v_employee_id
      and contract.employment_kind = 'executive'
      and contract.valid_from = date '2027-01-01'
      and contract.record_state <> 'superseded'
  ) then
    insert into public.payroll_employment_contracts (
      employee_id, employment_kind, job_title, valid_from, status,
      work_pattern, pay_type, base_amount, social_insurance_participation,
      health_insurance_participation, small_scale_employment, primary_contract,
      attendance_tracking, route_bonus_eligible, note, version_group_id,
      current_version, record_state, wage_effective_from, payment_frequency,
      insurer_registration_state, payroll_notes
    ) values (
      v_employee_id, 'executive', 'Jednatel', date '2027-01-01', 'draft',
      'individual', 'monthly', 3000, false,
      true, true, false,
      false, false,
      'Rozpracovaná smlouva o výkonu funkce účinná od 1. 1. 2027; měsíční odměna potvrzena 10. 12. 2026.',
      gen_random_uuid(), true, 'draft', date '2027-01-01', 'monthly',
      'pending',
      'Zdravotní pojištění ano. Sociální účast před prvním výpočtem ověřit podle rozhodného příjmu platného pro rok 2027.'
    );
  else
    update public.payroll_employment_contracts contract
    set job_title = 'Jednatel',
        pay_type = 'monthly',
        base_amount = 3000,
        wage_effective_from = date '2027-01-01',
        social_insurance_participation = false,
        health_insurance_participation = true,
        small_scale_employment = true,
        attendance_tracking = false,
        route_bonus_eligible = false,
        note = 'Rozpracovaná smlouva o výkonu funkce účinná od 1. 1. 2027; měsíční odměna potvrzena 10. 12. 2026.',
        payroll_notes = 'Zdravotní pojištění ano. Sociální účast před prvním výpočtem ověřit podle rozhodného příjmu platného pro rok 2027.',
        updated_at = now()
    where contract.employee_id = v_employee_id
      and contract.employment_kind = 'executive'
      and contract.valid_from = date '2027-01-01'
      and contract.record_state = 'draft';
  end if;
end;
$$;

commit;
