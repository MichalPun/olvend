-- OLVEND payroll employee cards v21
-- One person can have multiple concurrent employment relationships.

begin;

create extension if not exists pgcrypto;

create or replace function public.has_payroll_card_access()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.employees employee
    where employee.auth_user_id = auth.uid()
      and employee.active is not false
      and (
        lower(coalesce(employee.role, '')) = 'admin'
        or coalesce((employee.permissions->>'payroll')::boolean, false)
      )
  );
$$;

revoke all on function public.has_payroll_card_access() from public;
grant execute on function public.has_payroll_card_access() to authenticated;

create table if not exists public.payroll_employee_profiles (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  birth_surname text,
  personal_number text,
  birth_date date,
  national_id text,
  citizenship_code text not null default 'CZ',
  tax_residency_code text not null default 'CZ',
  street text,
  city text,
  postal_code text,
  country_code text not null default 'CZ',
  bank_account_prefix text,
  bank_account_number text,
  bank_code text,
  iban text,
  payment_method text not null default 'bank' check (payment_method in ('bank','cash')),
  health_insurer_code text,
  health_insurance_minimum_exemption boolean not null default false,
  health_insurance_exemption_reason text,
  disability_level smallint not null default 0 check (disability_level between 0 and 3),
  pension_recipient boolean not null default false,
  foreigner_identifier text,
  emergency_contact_name text,
  emergency_contact_phone text,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null
);

create unique index if not exists payroll_employee_profiles_personal_number_uidx
  on public.payroll_employee_profiles(lower(personal_number)) where personal_number is not null;

create table if not exists public.payroll_employment_contracts (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  contract_code text,
  employment_kind text not null check (employment_kind in ('hpp','dpp','dpc','executive','other')),
  job_title text not null default '',
  department text,
  workplace text,
  cz_isco_code text,
  valid_from date,
  valid_to date,
  signed_on date,
  status text not null default 'draft' check (status in ('draft','active','ended')),
  weekly_hours numeric(5,2) check (weekly_hours is null or (weekly_hours >= 0 and weekly_hours <= 40)),
  work_pattern text not null default 'regular' check (work_pattern in ('regular','irregular','individual')),
  pay_type text not null default 'monthly' check (pay_type in ('monthly','hourly','task')),
  base_amount numeric(14,2) check (base_amount is null or base_amount >= 0),
  payday_day smallint check (payday_day is null or payday_day between 1 and 31),
  vacation_hours numeric(8,2) check (vacation_hours is null or vacation_hours >= 0),
  probation_until date,
  social_insurance_participation boolean,
  health_insurance_participation boolean,
  small_scale_employment boolean not null default false,
  primary_contract boolean not null default false,
  attendance_tracking boolean not null default true,
  route_bonus_eligible boolean not null default false,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null,
  check (valid_to is null or valid_from is null or valid_to >= valid_from)
);

create unique index if not exists payroll_employment_contracts_code_uidx
  on public.payroll_employment_contracts(lower(contract_code)) where contract_code is not null;
create index if not exists payroll_employment_contracts_employee_idx
  on public.payroll_employment_contracts(employee_id, status, valid_from desc nulls last);

create table if not exists public.payroll_tax_declarations (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  tax_year integer not null check (tax_year between 2000 and 2100),
  signed boolean not null default false,
  signed_on date,
  signed_until date,
  basic_taxpayer_credit boolean not null default false,
  student_credit boolean not null default false,
  disability_credit_level smallint not null default 0 check (disability_credit_level between 0 and 3),
  spouse_credit boolean not null default false,
  annual_settlement_requested boolean not null default false,
  annual_settlement_requested_on date,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null,
  unique(employee_id, tax_year),
  check (signed_until is null or signed_on is null or signed_until >= signed_on)
);

create table if not exists public.payroll_tax_dependents (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  full_name text not null,
  birth_date date,
  national_id text,
  relationship text not null default 'child',
  benefit_order smallint check (benefit_order is null or benefit_order between 1 and 10),
  ztp_p boolean not null default false,
  valid_from date,
  valid_to date,
  document_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null,
  check (valid_to is null or valid_from is null or valid_to >= valid_from)
);

create table if not exists public.payroll_recurring_components (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  contract_id uuid references public.payroll_employment_contracts(id) on delete cascade,
  component_type text not null check (component_type in ('earning','deduction','employer_benefit')),
  code text not null,
  title text not null,
  amount numeric(14,2) not null default 0 check (amount >= 0),
  calculation_type text not null default 'fixed' check (calculation_type in ('fixed','per_shift','per_hour','percent')),
  taxable boolean not null default true,
  social_insurance boolean not null default true,
  health_insurance boolean not null default true,
  valid_from date,
  valid_to date,
  active boolean not null default true,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null,
  check (valid_to is null or valid_from is null or valid_to >= valid_from)
);

create table if not exists public.payroll_card_audit (
  id bigint generated by default as identity primary key,
  employee_id uuid references public.employees(id) on delete set null,
  entity_type text not null,
  entity_id text not null,
  action text not null check (action in ('insert','update','delete')),
  changed_fields text[] not null default '{}',
  changed_at timestamptz not null default now(),
  changed_by uuid references public.employees(id) on delete set null
);

create table if not exists public.payroll_legislation_rules (
  id uuid primary key default gen_random_uuid(),
  code text not null,
  title text not null,
  description text not null,
  applies_to text not null default 'all' check (applies_to in ('all','person','hpp','dpp','dpc','filing')),
  severity text not null default 'warning' check (severity in ('info','warning','error')),
  valid_from date not null,
  valid_to date,
  parameters jsonb not null default '{}'::jsonb,
  authority_name text not null,
  authority_url text not null,
  source_version text,
  active boolean not null default true,
  reviewed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null,
  unique(code, valid_from),
  check (valid_to is null or valid_to >= valid_from)
);

create table if not exists public.payroll_contract_time_entries (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees(id) on delete cascade,
  contract_id uuid not null references public.payroll_employment_contracts(id) on delete cascade,
  work_date date not null,
  minutes integer not null check (minutes > 0 and minutes <= 1440),
  source_type text not null default 'manual' check (source_type in ('attendance','route','manual','import')),
  source_id text,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.employees(id) on delete set null,
  unique(contract_id, work_date, source_type, source_id)
);

create index if not exists payroll_contract_time_employee_year_idx
  on public.payroll_contract_time_entries(employee_id, work_date, contract_id);

create index if not exists payroll_card_audit_employee_idx
  on public.payroll_card_audit(employee_id, changed_at desc);

create or replace function public.touch_payroll_record()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.updated_at := now();
  select id into new.updated_by
  from public.employees
  where auth_user_id = auth.uid()
  limit 1;
  return new;
end;
$$;

create or replace function public.audit_payroll_card_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else to_jsonb(old) end;
  v_new jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  v_employee_id uuid := case when tg_op = 'DELETE' then old.employee_id else new.employee_id end;
  v_entity_id text := coalesce(v_new->>'id', v_new->>'employee_id', v_old->>'id', v_old->>'employee_id', '');
  v_fields text[];
  v_actor uuid;
begin
  select array_agg(key order by key) into v_fields
  from (
    select key from jsonb_object_keys(v_old || v_new) key
    where (v_old->key) is distinct from (v_new->key)
      and key not in ('created_at','updated_at','updated_by')
  ) changed;

  select id into v_actor from public.employees where auth_user_id = auth.uid() limit 1;
  insert into public.payroll_card_audit(employee_id, entity_type, entity_id, action, changed_fields, changed_by)
  values (v_employee_id, tg_table_name, v_entity_id, lower(tg_op), coalesce(v_fields, '{}'), v_actor);
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'payroll_employee_profiles',
    'payroll_employment_contracts',
    'payroll_tax_declarations',
    'payroll_tax_dependents',
    'payroll_recurring_components',
    'payroll_contract_time_entries'
  ] loop
    execute format('drop trigger if exists %I_touch on public.%I', v_table, v_table);
    execute format('create trigger %I_touch before update on public.%I for each row execute function public.touch_payroll_record()', v_table, v_table);
    execute format('drop trigger if exists %I_audit on public.%I', v_table, v_table);
    execute format('create trigger %I_audit after insert or update or delete on public.%I for each row execute function public.audit_payroll_card_change()', v_table, v_table);
  end loop;
end;
$$;

drop trigger if exists payroll_legislation_rules_touch on public.payroll_legislation_rules;
create trigger payroll_legislation_rules_touch
before update on public.payroll_legislation_rules
for each row execute function public.touch_payroll_record();

do $$
declare
  v_table text;
begin
  foreach v_table in array array[
    'payroll_employee_profiles',
    'payroll_employment_contracts',
    'payroll_tax_declarations',
    'payroll_tax_dependents',
    'payroll_recurring_components',
    'payroll_legislation_rules',
    'payroll_contract_time_entries'
  ] loop
    execute format('alter table public.%I enable row level security', v_table);
    execute format('grant select, insert, update, delete on public.%I to authenticated', v_table);
    execute format('drop policy if exists "Payroll administrators manage %s" on public.%I', v_table, v_table);
    execute format('create policy "Payroll administrators manage %s" on public.%I for all to authenticated using (public.has_payroll_card_access()) with check (public.has_payroll_card_access())', v_table, v_table);
  end loop;
end;
$$;

alter table public.payroll_card_audit enable row level security;
grant select on public.payroll_card_audit to authenticated;
revoke insert, update, delete on public.payroll_card_audit from authenticated;
drop policy if exists "Payroll administrators read payroll audit" on public.payroll_card_audit;
create policy "Payroll administrators read payroll audit"
  on public.payroll_card_audit for select to authenticated
  using (public.has_payroll_card_access());

grant usage, select on sequence public.payroll_card_audit_id_seq to authenticated;

insert into public.payroll_legislation_rules
  (code, title, description, applies_to, severity, valid_from, parameters, authority_name, authority_url, source_version)
values
  (
    'DPP_ANNUAL_HOURS',
    'Roční limit práce na DPP',
    'Odpracované hodiny ze všech DPP jedné osoby u stejného zaměstnavatele se v kalendářním roce sčítají.',
    'dpp', 'error', date '2024-01-01', '{"max_hours":300}'::jsonb,
    'MPSV', 'https://mpsv.gov.cz/mam-praci-obcane-eu-pracovnepravni-vztahy', 'ověřeno 2026-12-10'
  ),
  (
    'DPP_VACATION',
    'Vznik nároku na dovolenou u dohod',
    'Systém hlídá trvání vztahu a odpracovanou dobu rozhodnou pro vznik nároku na dovolenou.',
    'dpp', 'warning', date '2024-01-01', '{"minimum_calendar_days":28,"minimum_hours":80}'::jsonb,
    'MPSV', 'https://mpsv.gov.cz/slovnik-pojmu-dohoda-o-provedeni-prace', 'ověřeno 2026-12-10'
  ),
  (
    'DPC_AVERAGE_HOURS',
    'Průměrný rozsah práce na DPČ',
    'Průměrná pracovní doba se kontroluje za sjednané období, nejdéle za 52 týdnů.',
    'dpc', 'error', date '2024-01-01', '{"max_average_weekly_hours":20,"maximum_assessment_weeks":52}'::jsonb,
    'MPSV', 'https://mpsv.gov.cz/mam-praci-obcane-eu-pracovnepravni-vztahy', 'ověřeno 2026-12-10'
  ),
  (
    'HEALTH_INSURANCE_ELECTRONIC',
    'Elektronická podání zdravotním pojišťovnám',
    'Přehled o platbě pojistného a oznámení zaměstnavatele se podávají elektronicky a odděleně od JMHZ.',
    'filing', 'error', date '2026-01-01', '{"monthly_due_day":20,"separate_from_jmhz":true}'::jsonb,
    'VZP ČR', 'https://www.vzp.cz/o-nas/tiskove-centrum/otazky-tydne/podani-prehledu-o-platbe-pojistneho-a-hromadne-oznameni-zamestnavatele', 'ověřeno 2026-12-10'
  ),
  (
    'JMHZ_SCHEMA_2027',
    'Datové rozhraní JMHZ pro rok 2027',
    'Export se musí validovat proti verzi datového slovníku a XSD platné pro vykazované období.',
    'filing', 'error', date '2027-01-01', '{"schema_version":"1.5.0.3"}'::jsonb,
    'ČSSZ', 'https://www-in.cssz.cz/web/cz/pro-vyvojare-jmhz', 'NV2027 / ověřeno 2026-12-10'
  )
on conflict (code, valid_from) do update set
  title = excluded.title,
  description = excluded.description,
  parameters = excluded.parameters,
  authority_name = excluded.authority_name,
  authority_url = excluded.authority_url,
  source_version = excluded.source_version,
  reviewed_at = now(),
  active = true;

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
         'Chybí datum narození nebo identifikátor zaměstnance.'
  from public.employees employee
  left join public.payroll_employee_profiles profile on profile.employee_id = employee.id
  where public.has_payroll_card_access()
    and employee.active is not false
    and (profile.birth_date is null or nullif(profile.national_id, '') is null)
  union all
  select employee.id, null::uuid, 'error', 'HEALTH_INSURER',
         'Chybí zdravotní pojišťovna.'
  from public.employees employee
  left join public.payroll_employee_profiles profile on profile.employee_id = employee.id
  where public.has_payroll_card_access()
    and employee.active is not false
    and nullif(profile.health_insurer_code, '') is null
  union all
  select employee.id, null::uuid, 'error', 'NO_CONTRACT',
         'Aktivní zaměstnanec nemá založený pracovní vztah.'
  from public.employees employee
  where public.has_payroll_card_access()
    and employee.active is not false
    and not exists (
      select 1 from public.payroll_employment_contracts contract
      where contract.employee_id = employee.id
        and contract.status <> 'ended'
    )
  union all
  select contract.employee_id, contract.id, 'error', 'CONTRACT_REQUIRED',
         'Pracovní vztah nemá datum začátku, pozici nebo základ odměny.'
  from public.payroll_employment_contracts contract
  join public.employees employee on employee.id = contract.employee_id
  where public.has_payroll_card_access()
    and employee.active is not false
    and contract.status <> 'ended'
    and (contract.valid_from is null or nullif(contract.job_title, '') is null or contract.base_amount is null)
  union all
  select contract.employee_id, null::uuid, 'error', 'DPP_ANNUAL_HOURS',
         format('DPP překročila roční limit: %s hodin.', round(sum(entry.minutes)::numeric / 60, 2))
  from public.payroll_employment_contracts contract
  join public.employees employee on employee.id = contract.employee_id
  join public.payroll_contract_time_entries entry on entry.contract_id = contract.id
  where public.has_payroll_card_access()
    and employee.active is not false
    and contract.employment_kind = 'dpp'
    and extract(year from entry.work_date)::integer = p_year
  group by contract.employee_id
  having sum(entry.minutes) > 300 * 60;
$$;

revoke all on function public.payroll_card_compliance_issues(integer) from public;
grant execute on function public.payroll_card_compliance_issues(integer) to authenticated;

-- Convert the one legacy employee relationship into the first versioned contract.
insert into public.payroll_employment_contracts (
  employee_id, employment_kind, job_title, valid_from, valid_to, status,
  weekly_hours, primary_contract, route_bonus_eligible, note
)
select
  employee.id,
  case lower(coalesce(employee.employment_type, ''))
    when 'hpp' then 'hpp'
    when 'dpp' then 'dpp'
    when 'dpc' then 'dpc'
    else 'other'
  end,
  coalesce(employee.position, ''),
  employee.employment_start_date,
  employee.employment_end_date,
  case
    when employee.employment_end_date is not null and employee.employment_end_date < current_date then 'ended'
    when employee.employment_start_date is null then 'draft'
    else 'active'
  end,
  employee.contracted_weekly_hours,
  true,
  coalesce(employee.bonus_eligible, false),
  'Převedeno z původní karty zaměstnance.'
from public.employees employee
where coalesce(employee.employment_type, '') <> ''
  and not exists (
    select 1 from public.payroll_employment_contracts contract
    where contract.employee_id = employee.id
  );

-- Confirmed setup: Michal has HPP as sales director and a separate DPP as operator.
update public.payroll_employment_contracts contract
set job_title = 'Obchodní ředitel', updated_at = now()
from public.employees employee
where employee.id = contract.employee_id
  and lower(employee.name) = 'michal'
  and lower(employee.surname) = 'punčochář'
  and contract.employment_kind = 'hpp'
  and contract.status <> 'ended';

insert into public.payroll_employment_contracts (
  employee_id, employment_kind, job_title, status, pay_type,
  attendance_tracking, route_bonus_eligible, primary_contract, note
)
select employee.id, 'dpp', 'Operátor', 'draft', 'hourly', true, true, false,
       'Založeno podle potvrzeného souběhu HPP a DPP; doplnit datum a sazbu.'
from public.employees employee
where employee.active is not false
  and lower(employee.name) = 'michal'
  and lower(employee.surname) = 'punčochář'
  and not exists (
    select 1 from public.payroll_employment_contracts contract
    where contract.employee_id = employee.id
      and contract.employment_kind = 'dpp'
      and lower(contract.job_title) = 'operátor'
      and contract.status <> 'ended'
  );

comment on table public.payroll_employee_profiles is
  'Citlivá personální část mzdové karty. Přístup má pouze mzdová role.';
comment on table public.payroll_employment_contracts is
  'Verzované pracovní vztahy. Jedna osoba může mít souběžně více HPP, DPP, DPČ či jiných smluv.';
comment on table public.payroll_card_audit is
  'Audit změn bez ukládání původních citlivých hodnot; evidují se pouze názvy změněných polí.';

commit;
