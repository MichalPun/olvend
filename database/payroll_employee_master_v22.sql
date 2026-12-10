-- OLVEND payroll employee master v22
-- Complete personnel file, immutable employment versions and signed document workflow.

begin;

alter table public.payroll_employee_profiles
  add column if not exists title_before text,
  add column if not exists title_after text,
  add column if not exists gender text check (gender is null or gender in ('male','female','other','unspecified')),
  add column if not exists place_of_birth text,
  add column if not exists country_of_birth_code text,
  add column if not exists personal_email text,
  add column if not exists personal_phone text,
  add column if not exists residence_street text,
  add column if not exists residence_city text,
  add column if not exists residence_postal_code text,
  add column if not exists residence_country_code text,
  add column if not exists correspondence_street text,
  add column if not exists correspondence_city text,
  add column if not exists correspondence_postal_code text,
  add column if not exists correspondence_country_code text,
  add column if not exists foreign_tax_id text,
  add column if not exists tax_residence_address text,
  add column if not exists marital_status text,
  add column if not exists ztp_p_holder boolean not null default false,
  add column if not exists student_status boolean not null default false,
  add column if not exists student_until date,
  add column if not exists pension_type text,
  add column if not exists data_verified_at timestamptz,
  add column if not exists data_verified_by uuid references public.employees(id) on delete set null;

alter table public.payroll_employment_contracts
  add column if not exists version_group_id uuid,
  add column if not exists version_no integer not null default 1,
  add column if not exists parent_contract_id uuid references public.payroll_employment_contracts(id) on delete set null,
  add column if not exists current_version boolean not null default true,
  add column if not exists record_state text not null default 'draft' check (record_state in ('draft','locked','superseded')),
  add column if not exists locked_at timestamptz,
  add column if not exists locked_by uuid references public.employees(id) on delete set null,
  add column if not exists contract_term text check (contract_term is null or contract_term in ('indefinite','fixed')),
  add column if not exists work_description text,
  add column if not exists work_location_type text check (work_location_type is null or work_location_type in ('fixed','multiple','remote','field')),
  add column if not exists schedule_hours_per_week numeric(5,2),
  add column if not exists schedule_days_per_week numeric(4,2),
  add column if not exists shift_pattern text,
  add column if not exists wage_effective_from date,
  add column if not exists payment_frequency text not null default 'monthly' check (payment_frequency in ('monthly','weekly','other')),
  add column if not exists notice_terms text,
  add column if not exists collective_agreement text,
  add column if not exists social_security_authority text,
  add column if not exists jmhz_employment_id text,
  add column if not exists insurer_registration_state text not null default 'pending' check (insurer_registration_state in ('pending','registered','not_applicable')),
  add column if not exists payroll_notes text;

update public.payroll_employment_contracts
set version_group_id = coalesce(version_group_id, id),
    schedule_hours_per_week = coalesce(schedule_hours_per_week, weekly_hours),
    wage_effective_from = coalesce(wage_effective_from, valid_from)
where version_group_id is null or schedule_hours_per_week is null or wage_effective_from is null;

create unique index if not exists payroll_contract_current_version_uidx
  on public.payroll_employment_contracts(version_group_id)
  where current_version and record_state <> 'superseded';

create table if not exists public.payroll_employee_addresses (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  address_type text not null check (address_type in ('permanent','residence','correspondence','foreign_tax')),
  street text,
  house_number text,
  city text,
  postal_code text,
  country_code text not null default 'CZ',
  valid_from date,
  valid_to date,
  primary_address boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null,
  check (valid_to is null or valid_from is null or valid_to >= valid_from)
);

create table if not exists public.payroll_identity_documents (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  document_type text not null check (document_type in ('id_card','passport','residence_permit','work_permit','other')),
  document_number text not null,
  issuing_country_code text,
  issued_on date,
  valid_until date,
  verified_at timestamptz,
  verified_by uuid references public.employees(id) on delete set null,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null
);

create table if not exists public.payroll_employee_documents (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  contract_id uuid references public.payroll_employment_contracts(id) on delete set null,
  document_type text not null check (document_type in (
    'employment_contract','dpp','dpc','amendment','wage_notice','termination',
    'tax_declaration','annual_settlement','identity','health_insurance','social_insurance',
    'student_confirmation','disability_confirmation','pension_confirmation','child_document','other'
  )),
  title text not null,
  tax_year integer,
  version_no integer not null default 1,
  lifecycle_state text not null default 'draft' check (lifecycle_state in ('draft','prepared','sent_for_signature','signed','rejected','superseded','archived')),
  effective_from date,
  effective_to date,
  storage_bucket text not null default 'payroll-employee-documents',
  storage_path text,
  mime_type text,
  file_name text,
  file_sha256 text,
  template_code text,
  template_version text,
  generated_data jsonb not null default '{}'::jsonb,
  signed_at timestamptz,
  signed_by_employee_id uuid references public.employees(id) on delete set null,
  signature_method text check (signature_method is null or signature_method in ('paper_upload','portal_confirmation','qualified_electronic','external')),
  signature_evidence jsonb not null default '{}'::jsonb,
  locked_at timestamptz,
  locked_by uuid references public.employees(id) on delete set null,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null,
  check (effective_to is null or effective_from is null or effective_to >= effective_from),
  check ((lifecycle_state <> 'signed') or (signed_at is not null and storage_path is not null and file_sha256 is not null))
);

create index if not exists payroll_employee_documents_employee_idx
  on public.payroll_employee_documents(employee_id, created_at desc);

create table if not exists public.payroll_tax_declaration_versions (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  document_id uuid references public.payroll_employee_documents(id) on delete set null,
  tax_year integer not null check (tax_year between 2000 and 2100),
  version_no integer not null default 1,
  form_code text not null default '25 5457',
  form_version text not null,
  declaration_type text not null default 'regular' check (declaration_type in ('regular','additional')),
  valid_from_month smallint check (valid_from_month is null or valid_from_month between 1 and 12),
  valid_to_month smallint check (valid_to_month is null or valid_to_month between 1 and 12),
  status text not null default 'draft' check (status in ('draft','prepared','sent_for_signature','signed','rejected','superseded')),
  taxpayer_credit boolean not null default false,
  disability_credit_level smallint not null default 0 check (disability_credit_level between 0 and 3),
  ztp_p_credit boolean not null default false,
  student_credit boolean not null default false,
  other_employer_declaration boolean not null default false,
  spouse_shared_household boolean,
  spouse_claims_child_credit boolean,
  spouse_employed boolean,
  spouse_employer_name text,
  spouse_employer_address text,
  statement_data jsonb not null default '{}'::jsonb,
  signed_at timestamptz,
  verified_at timestamptz,
  verified_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null,
  unique(employee_id, tax_year, version_no)
);

create table if not exists public.payroll_tax_declaration_children (
  id uuid primary key default gen_random_uuid(),
  declaration_version_id uuid not null references public.payroll_tax_declaration_versions(id) on delete cascade,
  full_name text not null,
  national_id text,
  birth_date date,
  claim_order smallint check (claim_order is null or claim_order between 1 and 3),
  claimed boolean not null default true,
  ztp_p boolean not null default false,
  adult_child boolean not null default false,
  months smallint[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null
);

create table if not exists public.payroll_tax_declaration_changes (
  id uuid primary key default gen_random_uuid(),
  declaration_version_id uuid not null references public.payroll_tax_declaration_versions(id) on delete cascade,
  change_type text not null,
  effective_month smallint not null check (effective_month between 1 and 12),
  change_data jsonb not null default '{}'::jsonb,
  employee_reported_at timestamptz,
  employer_verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null
);

create table if not exists public.payroll_contract_versions (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  contract_id uuid not null references public.payroll_employment_contracts(id) on delete cascade,
  version_group_id uuid not null,
  version_no integer not null,
  effective_from date not null,
  effective_to date,
  snapshot jsonb not null,
  document_id uuid references public.payroll_employee_documents(id) on delete set null,
  approved_at timestamptz not null default now(),
  approved_by uuid references public.employees(id) on delete set null,
  unique(version_group_id, version_no),
  check (effective_to is null or effective_to >= effective_from)
);

create table if not exists public.payroll_signing_requests (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.payroll_employee_documents(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  signing_token_hash text,
  status text not null default 'prepared' check (status in ('prepared','sent','opened','signed','rejected','expired','cancelled')),
  expires_at timestamptz,
  sent_at timestamptz,
  opened_at timestamptz,
  completed_at timestamptz,
  signer_name text,
  signer_ip inet,
  signer_user_agent text,
  consent_text text,
  evidence jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null
);

-- Signed and locked records are immutable. Changes create a new version or amendment.
create or replace function public.guard_locked_payroll_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_setting('olvend.payroll_internal', true) = 'on' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' and coalesce(old.record_state, 'draft') <> 'draft' then
    raise exception 'Uzamčený pracovní vztah nelze smazat. Vytvořte ukončení nebo dodatek.';
  end if;
  if tg_op = 'UPDATE' and coalesce(old.record_state, 'draft') <> 'draft' then
    raise exception 'Uzamčený pracovní vztah nelze přepsat. Vytvořte dodatek.';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

drop trigger if exists payroll_employment_contracts_lock_guard on public.payroll_employment_contracts;
create trigger payroll_employment_contracts_lock_guard
before update or delete on public.payroll_employment_contracts
for each row execute function public.guard_locked_payroll_record();

create or replace function public.guard_locked_payroll_document()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if current_setting('olvend.payroll_internal', true) = 'on' then return new; end if;
  if old.lifecycle_state in ('signed','superseded','archived') then
    raise exception 'Podepsaný nebo archivovaný dokument nelze přepsat.';
  end if;
  return new;
end;
$$;

drop trigger if exists payroll_employee_documents_lock_guard on public.payroll_employee_documents;
create trigger payroll_employee_documents_lock_guard
before update on public.payroll_employee_documents
for each row execute function public.guard_locked_payroll_document();

create or replace function public.payroll_approve_contract(p_contract_id uuid)
returns public.payroll_employment_contracts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contract public.payroll_employment_contracts;
  v_actor uuid;
  v_group uuid;
begin
  if not public.has_payroll_card_access() then raise exception 'Přístup odepřen.'; end if;
  select * into v_contract from public.payroll_employment_contracts where id = p_contract_id for update;
  if v_contract.id is null then raise exception 'Pracovní vztah nebyl nalezen.'; end if;
  if v_contract.record_state <> 'draft' then raise exception 'Schválit lze pouze rozpracovaný vztah.'; end if;
  if v_contract.valid_from is null or nullif(v_contract.job_title,'') is null or
     nullif(v_contract.workplace,'') is null or v_contract.base_amount is null or
     (v_contract.employment_kind in ('hpp','dpc') and v_contract.weekly_hours is null) then
    raise exception 'Doplňte datum začátku, pozici, místo práce, odměnu a sjednaný rozsah.';
  end if;
  select id into v_actor from public.employees where auth_user_id = auth.uid() limit 1;
  v_group := coalesce(v_contract.version_group_id, v_contract.id);
  perform set_config('olvend.payroll_internal','on',true);
  update public.payroll_employment_contracts
  set current_version = false, record_state = 'superseded'
  where version_group_id = v_group and id <> p_contract_id and current_version;
  update public.payroll_employment_contracts
  set version_group_id = v_group, current_version = true, record_state = 'locked',
      locked_at = now(), locked_by = v_actor
  where id = p_contract_id returning * into v_contract;
  insert into public.payroll_contract_versions(
    employee_id, contract_id, version_group_id, version_no, effective_from, effective_to, snapshot, approved_by
  ) values (
    v_contract.employee_id, v_contract.id, v_group, v_contract.version_no,
    v_contract.valid_from, v_contract.valid_to, to_jsonb(v_contract), v_actor
  );
  return v_contract;
end;
$$;

create or replace function public.payroll_start_contract_amendment(p_contract_id uuid, p_effective_from date)
returns public.payroll_employment_contracts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.payroll_employment_contracts;
  v_new public.payroll_employment_contracts;
begin
  if not public.has_payroll_card_access() then raise exception 'Přístup odepřen.'; end if;
  select * into v_old from public.payroll_employment_contracts where id = p_contract_id;
  if v_old.id is null or v_old.record_state <> 'locked' then raise exception 'Dodatek lze vytvořit pouze k uzamčenému vztahu.'; end if;
  if p_effective_from is null or p_effective_from <= v_old.valid_from then raise exception 'Účinnost dodatku musí být po začátku původní verze.'; end if;
  insert into public.payroll_employment_contracts(
    employee_id, contract_code, employment_kind, job_title, department, workplace, cz_isco_code,
    valid_from, valid_to, signed_on, status, weekly_hours, work_pattern, pay_type, base_amount,
    payday_day, vacation_hours, probation_until, social_insurance_participation,
    health_insurance_participation, small_scale_employment, primary_contract,
    attendance_tracking, route_bonus_eligible, note, version_group_id, version_no,
    parent_contract_id, current_version, record_state, contract_term, work_description,
    work_location_type, schedule_hours_per_week, schedule_days_per_week, shift_pattern,
    wage_effective_from, payment_frequency, notice_terms, collective_agreement,
    social_security_authority, jmhz_employment_id, insurer_registration_state, payroll_notes
  ) values (
    v_old.employee_id, null, v_old.employment_kind, v_old.job_title, v_old.department, v_old.workplace, v_old.cz_isco_code,
    p_effective_from, v_old.valid_to, null, 'draft', v_old.weekly_hours, v_old.work_pattern, v_old.pay_type, v_old.base_amount,
    v_old.payday_day, v_old.vacation_hours, null, v_old.social_insurance_participation,
    v_old.health_insurance_participation, v_old.small_scale_employment, v_old.primary_contract,
    v_old.attendance_tracking, v_old.route_bonus_eligible, 'Rozpracovaný dodatek.', v_old.version_group_id, v_old.version_no + 1,
    v_old.id, false, 'draft', v_old.contract_term, v_old.work_description,
    v_old.work_location_type, v_old.schedule_hours_per_week, v_old.schedule_days_per_week, v_old.shift_pattern,
    p_effective_from, v_old.payment_frequency, v_old.notice_terms, v_old.collective_agreement,
    v_old.social_security_authority, v_old.jmhz_employment_id, v_old.insurer_registration_state, v_old.payroll_notes
  ) returning * into v_new;
  return v_new;
end;
$$;

revoke all on function public.payroll_approve_contract(uuid) from public;
revoke all on function public.payroll_start_contract_amendment(uuid,date) from public;
grant execute on function public.payroll_approve_contract(uuid) to authenticated;
grant execute on function public.payroll_start_contract_amendment(uuid,date) to authenticated;

do $$
declare v_table text;
begin
  foreach v_table in array array[
    'payroll_employee_addresses','payroll_identity_documents','payroll_employee_documents',
    'payroll_tax_declaration_versions','payroll_tax_declaration_children',
    'payroll_tax_declaration_changes','payroll_contract_versions','payroll_signing_requests'
  ] loop
    execute format('alter table public.%I enable row level security', v_table);
    execute format('grant select, insert, update, delete on public.%I to authenticated', v_table);
    execute format('drop policy if exists "Payroll administrators manage %s" on public.%I', v_table, v_table);
    execute format('create policy "Payroll administrators manage %s" on public.%I for all to authenticated using (public.has_payroll_card_access()) with check (public.has_payroll_card_access())', v_table, v_table);
  end loop;
end;
$$;

do $$
declare v_table text;
begin
  foreach v_table in array array[
    'payroll_employee_addresses','payroll_identity_documents','payroll_employee_documents',
    'payroll_tax_declaration_versions','payroll_tax_declaration_children',
    'payroll_tax_declaration_changes','payroll_signing_requests'
  ] loop
    execute format('drop trigger if exists %I_touch on public.%I', v_table, v_table);
    execute format('create trigger %I_touch before update on public.%I for each row execute function public.touch_payroll_record()', v_table, v_table);
  end loop;
end;
$$;

do $$
declare v_table text;
begin
  foreach v_table in array array[
    'payroll_employee_addresses','payroll_identity_documents','payroll_employee_documents',
    'payroll_tax_declaration_versions'
  ] loop
    execute format('drop trigger if exists %I_audit on public.%I', v_table, v_table);
    execute format('create trigger %I_audit after insert or update or delete on public.%I for each row execute function public.audit_payroll_card_change()', v_table, v_table);
  end loop;
end;
$$;

create or replace function public.payroll_card_compliance_issues(p_year integer default extract(year from current_date)::integer)
returns table (
  employee_id uuid,
  contract_id uuid,
  severity text,
  rule_code text,
  message text
)
language sql
stable
security definer
set search_path = public
as $$
  select employee.id, null::uuid, 'error', 'PERSONAL_DATA',
         'Chybí datum narození, rodné číslo / identifikátor nebo osobní číslo.'
  from public.employees employee
  left join public.payroll_employee_profiles profile on profile.employee_id = employee.id
  where public.has_payroll_card_access() and employee.active is not false
    and (profile.birth_date is null or nullif(profile.national_id, '') is null or nullif(profile.personal_number, '') is null)
  union all
  select employee.id, null::uuid, 'error', 'PERMANENT_ADDRESS',
         'Chybí úplná adresa zaměstnance pro smlouvy a zákonná hlášení.'
  from public.employees employee
  left join public.payroll_employee_profiles profile on profile.employee_id = employee.id
  where public.has_payroll_card_access() and employee.active is not false
    and (nullif(profile.street, '') is null or nullif(profile.city, '') is null or nullif(profile.postal_code, '') is null)
  union all
  select employee.id, null::uuid, 'error', 'HEALTH_INSURER', 'Chybí zdravotní pojišťovna.'
  from public.employees employee
  left join public.payroll_employee_profiles profile on profile.employee_id = employee.id
  where public.has_payroll_card_access() and employee.active is not false and nullif(profile.health_insurer_code, '') is null
  union all
  select employee.id, null::uuid, 'error', 'NO_CONTRACT', 'Aktivní zaměstnanec nemá založený pracovní vztah.'
  from public.employees employee
  where public.has_payroll_card_access() and employee.active is not false
    and not exists (
      select 1 from public.payroll_employment_contracts contract
      where contract.employee_id = employee.id and contract.current_version and contract.record_state <> 'superseded' and contract.status <> 'ended'
    )
  union all
  select contract.employee_id, contract.id, 'error', 'CONTRACT_REQUIRED',
         'Pracovní vztah nemá datum začátku, druh práce, místo výkonu, odměnu nebo datum účinnosti mzdy.'
  from public.payroll_employment_contracts contract
  join public.employees employee on employee.id = contract.employee_id
  where public.has_payroll_card_access() and employee.active is not false
    and contract.current_version and contract.record_state <> 'superseded' and contract.status <> 'ended'
    and (contract.valid_from is null or nullif(contract.job_title, '') is null or nullif(contract.workplace, '') is null or contract.base_amount is null or contract.wage_effective_from is null)
  union all
  select contract.employee_id, contract.id, 'warning', 'CONTRACT_DRAFT',
         'Pracovní vztah je rozpracovaný a není uzamčený schválenou verzí.'
  from public.payroll_employment_contracts contract
  join public.employees employee on employee.id = contract.employee_id
  where public.has_payroll_card_access() and employee.active is not false
    and contract.current_version and contract.record_state = 'draft' and contract.status <> 'ended'
  union all
  select employee.id, null::uuid, 'warning', 'TAX_DECLARATION',
         format('Pro rok %s není evidováno připravené nebo podepsané Prohlášení poplatníka.', p_year)
  from public.employees employee
  where public.has_payroll_card_access() and employee.active is not false
    and not exists (
      select 1 from public.payroll_tax_declaration_versions declaration
      where declaration.employee_id = employee.id and declaration.tax_year = p_year and declaration.status in ('prepared','sent_for_signature','signed')
    )
  union all
  select declaration.employee_id, null::uuid, 'error', 'TAX_DECLARATION_CONFLICT',
         'Zaměstnanec uvedl prohlášení za stejné období také u jiného plátce.'
  from public.payroll_tax_declaration_versions declaration
  join public.employees employee on employee.id = declaration.employee_id
  where public.has_payroll_card_access() and employee.active is not false
    and declaration.tax_year = p_year and declaration.other_employer_declaration
  union all
  select contract.employee_id, null::uuid, 'error', 'DPP_ANNUAL_HOURS',
         format('DPP překročila roční limit: %s hodin.', round(sum(entry.minutes)::numeric / 60, 2))
  from public.payroll_employment_contracts contract
  join public.employees employee on employee.id = contract.employee_id
  join public.payroll_contract_time_entries entry on entry.contract_id = contract.id
  where public.has_payroll_card_access() and employee.active is not false
    and contract.employment_kind = 'dpp' and extract(year from entry.work_date)::integer = p_year
  group by contract.employee_id
  having sum(entry.minutes) > 300 * 60;
$$;

revoke all on function public.payroll_card_compliance_issues(integer) from public;
grant execute on function public.payroll_card_compliance_issues(integer) to authenticated;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('payroll-employee-documents','payroll-employee-documents',false,15728640,array['application/pdf','image/jpeg','image/png'])
on conflict (id) do update set public=false, file_size_limit=15728640, allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists "Payroll administrators read employee documents" on storage.objects;
create policy "Payroll administrators read employee documents" on storage.objects for select to authenticated
using (bucket_id='payroll-employee-documents' and public.has_payroll_card_access());
drop policy if exists "Payroll administrators insert employee documents" on storage.objects;
create policy "Payroll administrators insert employee documents" on storage.objects for insert to authenticated
with check (bucket_id='payroll-employee-documents' and public.has_payroll_card_access());
drop policy if exists "Payroll administrators update employee documents" on storage.objects;
create policy "Payroll administrators update employee documents" on storage.objects for update to authenticated
using (bucket_id='payroll-employee-documents' and public.has_payroll_card_access())
with check (bucket_id='payroll-employee-documents' and public.has_payroll_card_access());

comment on table public.payroll_employee_documents is
  'Personální dokumenty. Podepsaná verze je neměnná; změna vytváří nový dokument nebo dodatek.';
comment on column public.payroll_employment_contracts.record_state is
  'Draft lze upravovat. Locked je schválený a mění se pouze dodatkem. Superseded je historická verze.';

commit;
