begin;

-- Invitations are server-only. Browser sessions can use only the two existing
-- self-service operations for the specific employee associated with the invite.
create table public.employee_hiring_invites (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  owner_auth_id uuid not null references auth.users(id),
  owner_email text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  cancelled_at timestamptz,
  first_name text,
  last_name text,
  email text,
  submitted_at timestamptz,
  auth_user_id uuid unique references auth.users(id) on delete set null,
  employee_id uuid unique references public.employees(id) on delete cascade,
  first_login_at timestamptz,
  activation_link text,
  activation_claimed_until timestamptz,
  activation_sent_at timestamptz,
  manager_notice_sent_at timestamptz,
  profile_notice_sent_at timestamptz,
  delivery_error text
);

alter table public.employee_hiring_invites enable row level security;
revoke all on public.employee_hiring_invites from public, anon, authenticated;
grant select, insert, update on public.employee_hiring_invites to service_role;
create unique index employee_hiring_email_unique on public.employee_hiring_invites(email)
  where submitted_at is not null and cancelled_at is null;

create function public.employee_hiring_claim(p_hash text, p_first text, p_last text, p_email text)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare invitation public.employee_hiring_invites;
begin
  select * into invitation from public.employee_hiring_invites
    where token_hash = p_hash and cancelled_at is null for update;
  if not found or invitation.expires_at <= now() then
    raise exception 'Pozvánka vypršela nebo byla zrušena.' using errcode = '22023';
  end if;
  if invitation.submitted_at is not null then
    if invitation.email = p_email and invitation.first_name = p_first and invitation.last_name = p_last then
      return to_jsonb(invitation);
    end if;
    raise exception 'Pozvánka už byla použita.' using errcode = '22023';
  end if;
  if exists (select from public.employees where lower(email) = p_email)
    or exists (select from auth.users where lower(email) = p_email) then
    raise exception 'Pro tento e-mail nelze založit nový účet. Obraťte se na OLMIKU.' using errcode = '22023';
  end if;
  update public.employee_hiring_invites
     set first_name = p_first, last_name = p_last, email = p_email, submitted_at = now()
   where id = invitation.id returning * into invitation;
  return to_jsonb(invitation);
exception when unique_violation then
  raise exception 'Pro tento e-mail nelze založit nový účet. Obraťte se na OLMIKU.' using errcode = '22023';
end $$;

create function public.employee_hiring_owned_auth(p_id uuid)
returns uuid language sql stable security definer set search_path = pg_catalog, public as $$
  select u.id from auth.users u
  join public.employee_hiring_invites i on i.email = lower(u.email)
  where i.id = p_id and i.cancelled_at is null
    and u.raw_app_meta_data->>'olvend_hiring_id' = i.id::text;
$$;

create function public.employee_hiring_attach(p_id uuid, p_auth_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare invitation public.employee_hiring_invites;
declare person_id uuid;
begin
  select * into invitation from public.employee_hiring_invites where id = p_id for update;
  if not found or public.employee_hiring_owned_auth(p_id) is distinct from p_auth_id or p_auth_id is null then
    raise exception 'Účet nelze spojit s pozvánkou.' using errcode = '42501';
  end if;
  if invitation.employee_id is not null then return to_jsonb(invitation); end if;
  insert into public.employees (name, surname, email, role, permissions, active, created_by, auth_user_id)
  values (invitation.first_name, invitation.last_name, invitation.email, 'onboarding', '{}'::jsonb, true, invitation.owner_auth_id, null)
  returning id into person_id;
  update public.employee_hiring_invites set auth_user_id = p_auth_id, employee_id = person_id
    where id = p_id returning * into invitation;
  return to_jsonb(invitation);
end $$;

-- Temporary users are deliberately unlinked from employees.auth_user_id.
-- Existing operational Edge Functions and RLS still treat them as guests.
create function public.employee_hiring_profile_id()
returns uuid language sql stable security definer set search_path = pg_catalog, public as $$
  select e.id from public.employee_hiring_invites i
    join public.employees e on e.id = i.employee_id
   where i.auth_user_id = auth.uid() and i.cancelled_at is null
     and e.auth_user_id is null and e.active is true and e.role = 'onboarding';
$$;

-- Preserve the existing gateway and make a narrow exception for the bounded
-- self-service flow. It still cannot use the underlying tables or storage.
create or replace function public.security_check_request()
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if auth.role() = 'service_role' then return; end if;
  if current_setting('request.path', true) in ('/rpc/get_public_machine_by_qr','/rpc/submit_public_service_request') then return; end if;
  if public.security_active_employee() then return; end if;
  if current_setting('request.path', true) = '/rpc/employee_hiring_profile_id' and auth.role() = 'authenticated' then return; end if;
  if current_setting('request.path', true) in ('/rpc/payroll_get_my_profile_onboarding','/rpc/payroll_save_my_profile_onboarding')
     and public.employee_hiring_profile_id() is not null then return; end if;
  raise exception 'Přístup vyžaduje aktivní zaměstnanecký účet.' using errcode = '42501';
end $$;

-- Only an existing manager can enable the operational account. The same
-- payroll card and employee ID move forward with the existing Auth account.
create function public.employee_hiring_enable_access(p_id uuid, p_role text)
returns void language plpgsql security definer set search_path = pg_catalog, public as $$
declare invitation public.employee_hiring_invites;
begin
  if not public.has_manager_access() or not public.has_payroll_card_access() then
    raise exception 'Přístup odepřen.' using errcode = '42501';
  end if;
  if p_role is null or p_role not in ('operator','technician','sales') then
    raise exception 'Vyberte provozní roli.' using errcode = '22023';
  end if;
  select * into invitation from public.employee_hiring_invites where id = p_id and cancelled_at is null for update;
  if not found or invitation.auth_user_id is null or invitation.first_login_at is null then
    raise exception 'Nejdřív musí zaměstnanec aktivovat účet.' using errcode = '22023';
  end if;
  update public.employees set auth_user_id = invitation.auth_user_id, role = p_role
    where id = invitation.employee_id and auth_user_id is null and active is true and role = 'onboarding';
  if not found then raise exception 'Provozní přístup už byl vyřízen nebo je zaměstnanec neaktivní.' using errcode = '22023'; end if;
end $$;

revoke all on function public.employee_hiring_claim(text,text,text,text),
  public.employee_hiring_owned_auth(uuid), public.employee_hiring_attach(uuid,uuid),
  public.employee_hiring_profile_id(), public.employee_hiring_enable_access(uuid,text)
  from public, anon, authenticated;
grant execute on function public.employee_hiring_claim(text,text,text,text),
  public.employee_hiring_owned_auth(uuid), public.employee_hiring_attach(uuid,uuid) to service_role;
grant execute on function public.employee_hiring_profile_id(),
  public.employee_hiring_enable_access(uuid,text) to authenticated;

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
  where employee.active is not false and (
    employee.auth_user_id = auth.uid() or employee.id = public.employee_hiring_profile_id()
  ) limit 1;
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
    'personal_email', coalesce(v_profile.personal_email, case when v_employee.role = 'onboarding' then v_employee.email end),
    'personal_phone', v_profile.personal_phone,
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
  where employee.active is not false and (
    employee.auth_user_id = auth.uid() or employee.id = public.employee_hiring_profile_id()
  ) limit 1;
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

notify pgrst,'reload schema';
commit;
