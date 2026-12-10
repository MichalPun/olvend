-- OLVEND payroll mobile onboarding v26
-- Treat an existing Money bank code as complete without exposing it in the form.

begin;

alter table public.payroll_employee_self_service_submissions
  add column if not exists updated_by uuid references public.employees(id) on delete set null;

create or replace function public.payroll_get_my_profile_onboarding()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_employee public.employees%rowtype;
  v_profile public.payroll_employee_profiles%rowtype;
  v_submission public.payroll_employee_self_service_submissions%rowtype;
  v_canonical jsonb;
  v_merged jsonb;
  v_missing text[];
  v_required_count integer := 12;
begin
  select * into v_employee from public.employees employee
  where employee.auth_user_id = auth.uid() and employee.active is not false limit 1;
  if v_employee.id is null then raise exception 'Aktivní zaměstnanec nebyl nalezen.'; end if;

  select * into v_profile from public.payroll_employee_profiles profile
  where profile.employee_id = v_employee.id;
  select * into v_submission from public.payroll_employee_self_service_submissions submission
  where submission.employee_id = v_employee.id
  order by case when submission.status in ('draft','submitted') then 0 else 1 end, submission.created_at desc
  limit 1;

  v_canonical := jsonb_build_object(
    'birth_surname', v_profile.birth_surname,
    'birth_date', v_profile.birth_date,
    'national_id_masked', case when nullif(v_profile.national_id, '') is null then null else '••••••' || right(regexp_replace(v_profile.national_id, '[^0-9]', '', 'g'), 4) end,
    'place_of_birth', v_profile.place_of_birth,
    'country_of_birth_code', v_profile.country_of_birth_code,
    'citizenship_code', v_profile.citizenship_code,
    'tax_residency_code', v_profile.tax_residency_code,
    'street', v_profile.street, 'city', v_profile.city, 'postal_code', v_profile.postal_code, 'country_code', v_profile.country_code,
    'residence_street', v_profile.residence_street, 'residence_city', v_profile.residence_city,
    'residence_postal_code', v_profile.residence_postal_code, 'residence_country_code', v_profile.residence_country_code,
    'correspondence_street', v_profile.correspondence_street, 'correspondence_city', v_profile.correspondence_city,
    'correspondence_postal_code', v_profile.correspondence_postal_code, 'correspondence_country_code', v_profile.correspondence_country_code,
    'personal_email', v_profile.personal_email, 'personal_phone', v_profile.personal_phone,
    'payment_method', v_profile.payment_method,
    'bank_account_masked', case when nullif(v_profile.bank_account_number, '') is null then null else '••••••' || right(v_profile.bank_account_number, 4) || coalesce('/' || v_profile.bank_code, '') end,
    'iban_masked', case when nullif(v_profile.iban, '') is null then null else left(v_profile.iban, 4) || ' •••• •••• ' || right(v_profile.iban, 4) end,
    'health_insurer_code', v_profile.health_insurer_code,
    'disability_level', v_profile.disability_level, 'ztp_p_holder', v_profile.ztp_p_holder,
    'pension_recipient', v_profile.pension_recipient, 'pension_type', v_profile.pension_type,
    'emergency_contact_name', v_profile.emergency_contact_name, 'emergency_contact_phone', v_profile.emergency_contact_phone,
    'data_verified_at', v_profile.data_verified_at
  );
  v_merged := v_canonical || coalesce(v_submission.submitted_data, '{}'::jsonb);
  if nullif(v_profile.national_id, '') is not null and nullif(v_merged ->> 'national_id', '') is null then v_merged := v_merged || '{"national_id":"evidováno"}'::jsonb; end if;
  if nullif(v_profile.bank_account_number, '') is not null and nullif(v_merged ->> 'bank_account_number', '') is null then v_merged := v_merged || '{"bank_account_number":"evidováno"}'::jsonb; end if;
  if nullif(v_profile.bank_code, '') is not null and nullif(v_merged ->> 'bank_code', '') is null then v_merged := v_merged || '{"bank_code":"evidováno"}'::jsonb; end if;
  if nullif(v_profile.iban, '') is not null and nullif(v_merged ->> 'iban', '') is null then v_merged := v_merged || '{"iban":"evidováno"}'::jsonb; end if;
  v_missing := public.payroll_onboarding_missing_fields(v_merged);

  return jsonb_build_object(
    'employee', jsonb_build_object('id', v_employee.id, 'name', v_employee.name, 'surname', v_employee.surname),
    'canonical', v_canonical,
    'submission', case when v_submission.id is null then null else
      (to_jsonb(v_submission) - 'employee_id' - 'submitted_data') || jsonb_build_object(
        'submitted_data', coalesce(v_submission.submitted_data, '{}'::jsonb) - array['national_id','bank_account_prefix','bank_account_number','bank_code','iban'],
        'sensitive_flags', jsonb_build_object(
          'national_id', coalesce(v_submission.submitted_data, '{}'::jsonb) ? 'national_id',
          'bank_account', coalesce(v_submission.submitted_data, '{}'::jsonb) ? 'bank_account_number',
          'iban', coalesce(v_submission.submitted_data, '{}'::jsonb) ? 'iban'
        )
      ) end,
    'missing_fields', v_missing,
    'completion_percent', greatest(0, least(100, round(100.0 * (v_required_count - cardinality(v_missing)) / v_required_count)::integer))
  );
end;
$$;

revoke all on function public.payroll_get_my_profile_onboarding() from public;
grant execute on function public.payroll_get_my_profile_onboarding() to authenticated;

commit;
