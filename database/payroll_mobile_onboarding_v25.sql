-- OLVEND payroll mobile onboarding v25
-- Employees propose missing payroll data in the mobile app. Canonical payroll
-- profiles are changed only after an authorised payroll review.

begin;

create table if not exists public.payroll_employee_self_service_submissions (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  status text not null default 'draft' check (status in ('draft','submitted','approved','rejected')),
  submitted_data jsonb not null default '{}'::jsonb,
  completion_percent smallint not null default 0 check (completion_percent between 0 and 100),
  missing_fields text[] not null default '{}',
  employee_confirmed_at timestamptz,
  submitted_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid references public.employees(id) on delete set null,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null
);

create unique index if not exists payroll_employee_self_service_open_uidx
  on public.payroll_employee_self_service_submissions(employee_id)
  where status in ('draft','submitted');

create index if not exists payroll_employee_self_service_employee_idx
  on public.payroll_employee_self_service_submissions(employee_id, created_at desc);

drop trigger if exists payroll_employee_self_service_submissions_touch
  on public.payroll_employee_self_service_submissions;
create trigger payroll_employee_self_service_submissions_touch
before update on public.payroll_employee_self_service_submissions
for each row execute function public.touch_payroll_record();

alter table public.payroll_employee_self_service_submissions enable row level security;
revoke select, insert, update, delete on public.payroll_employee_self_service_submissions from authenticated;

drop policy if exists "Employees read own payroll profile submissions"
  on public.payroll_employee_self_service_submissions;
create policy "Employees read own payroll profile submissions"
  on public.payroll_employee_self_service_submissions for select to authenticated
  using (
    employee_id in (
      select employee.id from public.employees employee
      where employee.auth_user_id = auth.uid() and employee.active is not false
    )
  );

drop policy if exists "Payroll administrators read payroll profile submissions"
  on public.payroll_employee_self_service_submissions;
create policy "Payroll administrators read payroll profile submissions"
  on public.payroll_employee_self_service_submissions for select to authenticated
  using (public.has_payroll_card_access());

create or replace function public.payroll_onboarding_allowed_data(p_data jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select coalesce(jsonb_object_agg(item.key, item.value), '{}'::jsonb)
  from jsonb_each(coalesce(p_data, '{}'::jsonb)) item
  where item.key = any(array[
    'birth_surname','birth_date','national_id','place_of_birth','country_of_birth_code',
    'citizenship_code','tax_residency_code','street','city','postal_code','country_code',
    'residence_street','residence_city','residence_postal_code','residence_country_code',
    'correspondence_street','correspondence_city','correspondence_postal_code','correspondence_country_code',
    'personal_email','personal_phone','payment_method','bank_account_prefix','bank_account_number',
    'bank_code','iban','health_insurer_code','disability_level','ztp_p_holder',
    'pension_recipient','pension_type','emergency_contact_name','emergency_contact_phone'
  ]);
$$;

create or replace function public.payroll_onboarding_missing_fields(p_data jsonb)
returns text[]
language sql
immutable
set search_path = public
as $$
  select coalesce(array_agg(missing.label order by missing.position), '{}')
  from (
    select required.position, required.label
    from (values
      (1, 'Datum narození', 'birth_date'),
      (2, 'Rodné číslo / identifikátor', 'national_id'),
      (3, 'Státní občanství', 'citizenship_code'),
      (4, 'Ulice a číslo trvalého pobytu', 'street'),
      (5, 'Obec trvalého pobytu', 'city'),
      (6, 'PSČ trvalého pobytu', 'postal_code'),
      (7, 'Soukromý e-mail', 'personal_email'),
      (8, 'Soukromý telefon', 'personal_phone'),
      (9, 'Zdravotní pojišťovna', 'health_insurer_code'),
      (10, 'Způsob výplaty', 'payment_method')
    ) required(position, label, key)
    where nullif(btrim(coalesce(p_data ->> required.key, '')), '') is null
    union all
    select 11, 'Číslo bankovního účtu'
    where coalesce(p_data ->> 'payment_method', 'bank') = 'bank'
      and nullif(btrim(coalesce(p_data ->> 'bank_account_number', p_data ->> 'iban', '')), '') is null
    union all
    select 12, 'Kód banky nebo IBAN'
    where coalesce(p_data ->> 'payment_method', 'bank') = 'bank'
      and nullif(btrim(coalesce(p_data ->> 'bank_code', p_data ->> 'iban', '')), '') is null
  ) missing;
$$;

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

create or replace function public.payroll_save_my_profile_onboarding(p_data jsonb, p_submit boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_employee_id uuid;
  v_profile public.payroll_employee_profiles%rowtype;
  v_existing public.payroll_employee_self_service_submissions%rowtype;
  v_data jsonb;
  v_merged jsonb;
  v_missing text[];
  v_percent integer;
  v_result public.payroll_employee_self_service_submissions%rowtype;
begin
  select employee.id into v_employee_id from public.employees employee
  where employee.auth_user_id = auth.uid() and employee.active is not false limit 1;
  if v_employee_id is null then raise exception 'Aktivní zaměstnanec nebyl nalezen.'; end if;

  select * into v_existing from public.payroll_employee_self_service_submissions submission
  where submission.employee_id = v_employee_id and submission.status in ('draft','submitted')
  order by submission.created_at desc limit 1;
  if v_existing.status = 'submitted' then raise exception 'Údaje už čekají na kontrolu. Další změnu lze uložit po vyřízení.'; end if;

  v_data := public.payroll_onboarding_allowed_data(coalesce(v_existing.submitted_data, '{}'::jsonb) || coalesce(p_data, '{}'::jsonb));
  if nullif(v_data ->> 'personal_email', '') is not null and (v_data ->> 'personal_email') !~* '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$' then
    raise exception 'Soukromý e-mail nemá platný formát.';
  end if;
  if nullif(v_data ->> 'health_insurer_code', '') is not null and (v_data ->> 'health_insurer_code') not in ('111','201','205','207','209','211','213') then
    raise exception 'Vyberte platný kód zdravotní pojišťovny.';
  end if;
  if coalesce(v_data ->> 'payment_method', 'bank') not in ('bank','cash') then raise exception 'Neplatný způsob výplaty.'; end if;

  select * into v_profile from public.payroll_employee_profiles profile where profile.employee_id = v_employee_id;
  v_merged := coalesce(to_jsonb(v_profile), '{}'::jsonb) || v_data;
  if nullif(v_profile.national_id, '') is not null and nullif(v_merged ->> 'national_id', '') is null then v_merged := v_merged || '{"national_id":"evidováno"}'::jsonb; end if;
  v_missing := public.payroll_onboarding_missing_fields(v_merged);
  v_percent := greatest(0, least(100, round(100.0 * (12 - cardinality(v_missing)) / 12)::integer));
  if p_submit and cardinality(v_missing) > 0 then raise exception 'Ještě chybí: %', array_to_string(v_missing, ', '); end if;

  if v_existing.id is null then
    insert into public.payroll_employee_self_service_submissions(employee_id, status, submitted_data, completion_percent, missing_fields, employee_confirmed_at, submitted_at)
    values (v_employee_id, case when p_submit then 'submitted' else 'draft' end, v_data, v_percent, v_missing,
      case when p_submit then now() else null end, case when p_submit then now() else null end)
    returning * into v_result;
  else
    update public.payroll_employee_self_service_submissions
    set submitted_data = v_data, completion_percent = v_percent, missing_fields = v_missing,
        status = case when p_submit then 'submitted' else 'draft' end,
        employee_confirmed_at = case when p_submit then now() else employee_confirmed_at end,
        submitted_at = case when p_submit then now() else submitted_at end,
        review_note = null, reviewed_at = null, reviewed_by = null
    where id = v_existing.id returning * into v_result;
  end if;
  return to_jsonb(v_result) - 'employee_id';
end;
$$;

create or replace function public.payroll_review_employee_profile_submission(p_submission_id uuid, p_decision text, p_note text default null)
returns public.payroll_employee_self_service_submissions
language plpgsql
security definer
set search_path = public
as $$
declare
  v_submission public.payroll_employee_self_service_submissions%rowtype;
  v_actor uuid;
  d jsonb;
begin
  if not public.has_payroll_card_access() then raise exception 'Nemáte oprávnění ke schválení mzdových údajů.'; end if;
  if p_decision not in ('approved','rejected') then raise exception 'Rozhodnutí musí být approved nebo rejected.'; end if;
  select employee.id into v_actor from public.employees employee where employee.auth_user_id = auth.uid() limit 1;
  select * into v_submission from public.payroll_employee_self_service_submissions where id = p_submission_id for update;
  if v_submission.id is null or v_submission.status <> 'submitted' then raise exception 'Návrh už není ve stavu ke schválení.'; end if;
  d := v_submission.submitted_data;

  if p_decision = 'approved' then
    insert into public.payroll_employee_profiles(employee_id) values (v_submission.employee_id)
    on conflict (employee_id) do nothing;
    update public.payroll_employee_profiles profile set
      birth_surname = coalesce(nullif(d->>'birth_surname',''), profile.birth_surname),
      birth_date = coalesce(nullif(d->>'birth_date','')::date, profile.birth_date),
      national_id = coalesce(nullif(d->>'national_id',''), profile.national_id),
      place_of_birth = coalesce(nullif(d->>'place_of_birth',''), profile.place_of_birth),
      country_of_birth_code = coalesce(nullif(d->>'country_of_birth_code',''), profile.country_of_birth_code),
      citizenship_code = coalesce(nullif(d->>'citizenship_code',''), profile.citizenship_code),
      tax_residency_code = coalesce(nullif(d->>'tax_residency_code',''), profile.tax_residency_code),
      street = coalesce(nullif(d->>'street',''), profile.street), city = coalesce(nullif(d->>'city',''), profile.city),
      postal_code = coalesce(nullif(d->>'postal_code',''), profile.postal_code), country_code = coalesce(nullif(d->>'country_code',''), profile.country_code),
      residence_street = coalesce(nullif(d->>'residence_street',''), profile.residence_street), residence_city = coalesce(nullif(d->>'residence_city',''), profile.residence_city),
      residence_postal_code = coalesce(nullif(d->>'residence_postal_code',''), profile.residence_postal_code), residence_country_code = coalesce(nullif(d->>'residence_country_code',''), profile.residence_country_code),
      correspondence_street = coalesce(nullif(d->>'correspondence_street',''), profile.correspondence_street), correspondence_city = coalesce(nullif(d->>'correspondence_city',''), profile.correspondence_city),
      correspondence_postal_code = coalesce(nullif(d->>'correspondence_postal_code',''), profile.correspondence_postal_code), correspondence_country_code = coalesce(nullif(d->>'correspondence_country_code',''), profile.correspondence_country_code),
      personal_email = coalesce(nullif(d->>'personal_email',''), profile.personal_email), personal_phone = coalesce(nullif(d->>'personal_phone',''), profile.personal_phone),
      payment_method = coalesce(nullif(d->>'payment_method',''), profile.payment_method),
      bank_account_prefix = coalesce(nullif(d->>'bank_account_prefix',''), profile.bank_account_prefix), bank_account_number = coalesce(nullif(d->>'bank_account_number',''), profile.bank_account_number),
      bank_code = coalesce(nullif(d->>'bank_code',''), profile.bank_code), iban = coalesce(nullif(d->>'iban',''), profile.iban),
      health_insurer_code = coalesce(nullif(d->>'health_insurer_code',''), profile.health_insurer_code),
      disability_level = case when d ? 'disability_level' then coalesce((d->>'disability_level')::smallint, 0) else profile.disability_level end,
      ztp_p_holder = case when d ? 'ztp_p_holder' then coalesce((d->>'ztp_p_holder')::boolean, false) else profile.ztp_p_holder end,
      pension_recipient = case when d ? 'pension_recipient' then coalesce((d->>'pension_recipient')::boolean, false) else profile.pension_recipient end,
      pension_type = coalesce(nullif(d->>'pension_type',''), profile.pension_type),
      emergency_contact_name = coalesce(nullif(d->>'emergency_contact_name',''), profile.emergency_contact_name),
      emergency_contact_phone = coalesce(nullif(d->>'emergency_contact_phone',''), profile.emergency_contact_phone),
      data_verified_at = now(), data_verified_by = v_actor, updated_by = v_actor
    where profile.employee_id = v_submission.employee_id;
  end if;

  update public.payroll_employee_self_service_submissions
  set status = p_decision, reviewed_at = now(), reviewed_by = v_actor, review_note = nullif(btrim(coalesce(p_note,'')), '')
  where id = p_submission_id returning * into v_submission;
  return v_submission;
end;
$$;

create or replace function public.payroll_list_employee_profile_submissions()
returns setof public.payroll_employee_self_service_submissions
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.has_payroll_card_access() then raise exception 'Nemáte oprávnění ke čtení návrhů mzdových údajů.'; end if;
  return query
    select submission.* from public.payroll_employee_self_service_submissions submission
    order by submission.created_at desc;
end;
$$;

revoke all on function public.payroll_onboarding_allowed_data(jsonb) from public;
revoke all on function public.payroll_onboarding_missing_fields(jsonb) from public;
revoke all on function public.payroll_get_my_profile_onboarding() from public;
revoke all on function public.payroll_save_my_profile_onboarding(jsonb,boolean) from public;
revoke all on function public.payroll_review_employee_profile_submission(uuid,text,text) from public;
revoke all on function public.payroll_list_employee_profile_submissions() from public;
grant execute on function public.payroll_get_my_profile_onboarding() to authenticated;
grant execute on function public.payroll_save_my_profile_onboarding(jsonb,boolean) to authenticated;
grant execute on function public.payroll_review_employee_profile_submission(uuid,text,text) to authenticated;
grant execute on function public.payroll_list_employee_profile_submissions() to authenticated;

comment on table public.payroll_employee_self_service_submissions is
  'Employee-entered payroll profile proposals. Canonical payroll data changes only after authorised review.';

commit;
