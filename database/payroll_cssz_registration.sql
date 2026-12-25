begin;

alter table public.payroll_employee_profiles
  add column if not exists cssz_oic text check (cssz_oic ~ '^[0-9]{10}$');

create table if not exists public.payroll_cssz_registration_drafts (
  contract_id uuid not null references public.payroll_employment_contracts(id) on delete cascade,
  action text not null check (action in ('start', 'end')),
  fields jsonb not null check (jsonb_typeof(fields) = 'object' and octet_length(fields::text) <= 8192),
  updated_at timestamptz not null default now(),
  primary key (contract_id, action)
);

alter table public.payroll_cssz_registration_drafts enable row level security;
drop policy if exists security_active_employee_gate on public.payroll_cssz_registration_drafts;
create policy security_active_employee_gate on public.payroll_cssz_registration_drafts
  as restrictive for all to authenticated
  using ((select public.security_active_employee()))
  with check ((select public.security_active_employee()));
revoke all on public.payroll_cssz_registration_drafts from public, anon, authenticated;
grant select, insert, update on public.payroll_cssz_registration_drafts to authenticated;
drop policy if exists payroll_manage_cssz_drafts on public.payroll_cssz_registration_drafts;
create policy payroll_manage_cssz_drafts on public.payroll_cssz_registration_drafts
  for all to authenticated
  using (public.has_payroll_card_access())
  with check (public.has_payroll_card_access());

create table if not exists public.payroll_isds_submissions (
  token text primary key check (token ~ '^[0-9]{20}$'),
  employee_id uuid not null references public.employees(id),
  mode text not null check (mode in ('test', 'production')),
  state text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  callback_id text,
  concept_id text,
  message_id text check (message_id ~ '^[0-9]{1,22}$'),
  payload text
);

alter table public.payroll_isds_submissions
  add column if not exists transport text not null default 'gateway',
  drop constraint if exists payroll_isds_submissions_state_check,
  drop constraint if exists payroll_isds_submissions_transport_check,
  drop constraint if exists payroll_isds_submissions_mobile_check_guard;

alter table public.payroll_isds_submissions
  add constraint payroll_isds_submissions_state_check
    check (state in ('login', 'confirming', 'concept', 'sending', 'sent', 'declined', 'failed', 'unconfirmed', 'verified')),
  add constraint payroll_isds_submissions_transport_check
    check (transport in ('gateway', 'mobile-test', 'mobile-check')),
  add constraint payroll_isds_submissions_mobile_check_guard check (
    (transport <> 'mobile-check' and state <> 'verified') or
    (transport = 'mobile-check' and mode = 'production'
      and state in ('login', 'confirming', 'verified', 'declined', 'failed')
      and message_id is null and concept_id is null and callback_id is null
      and (state in ('login', 'confirming') or payload is null))
  );

alter table public.payroll_isds_submissions enable row level security;
drop policy if exists security_active_employee_gate on public.payroll_isds_submissions;
create policy security_active_employee_gate on public.payroll_isds_submissions
  as restrictive for all to authenticated
  using ((select public.security_active_employee()))
  with check ((select public.security_active_employee()));
revoke all on public.payroll_isds_submissions from public, anon, authenticated;
grant select, insert, update on public.payroll_isds_submissions to service_role;
create index if not exists payroll_isds_by_employee on public.payroll_isds_submissions(employee_id, created_at desc);
create unique index if not exists payroll_isds_one_open_per_actor
  on public.payroll_isds_submissions(employee_id, mode)
  where state in ('login', 'confirming', 'concept', 'sending');


create or replace function public.payroll_import_cssz_employment(
  p_contract_id uuid, p_national_id text, p_cssz_start date, p_activity text, p_employment_id text, p_oic text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  employee_key uuid;
  card public.payroll_employee_profiles%rowtype;
  relation public.payroll_employment_contracts%rowtype;
  original_start date;
  draft_start date;
  draft_activity text;
begin
  if not public.has_payroll_card_access() then
    raise exception 'Import identifikátorů je dostupný jen mzdové roli.' using errcode = '42501';
  end if;

  if p_employment_id is null or p_employment_id !~ '^[0-9]{1,22}$'
     or p_oic is null or p_oic !~ '^[0-9]{10}$'
     or p_national_id is null or p_national_id !~ '^[0-9]{9,10}$' or p_cssz_start is null then
    raise exception 'Chybí platné identifikátory nebo datum z evidence ČSSZ.';
  end if;

  select employee_id into employee_key from public.payroll_employment_contracts where id = p_contract_id;
  select * into card from public.payroll_employee_profiles where employee_id = employee_key for update;
  select * into relation from public.payroll_employment_contracts where id = p_contract_id for update;

  if relation.id is null or not relation.current_version or relation.record_state <> 'locked'
     or card.employee_id is null or p_national_id is distinct from regexp_replace(card.national_id, '[[:space:]/]', '', 'g') then
    raise exception 'Záznam ČSSZ neodpovídá aktuálnímu uzamčenému vztahu a mzdové kartě.';
  end if;

  if not coalesce(case relation.employment_kind
    when 'hpp' then p_activity ~ '^[1-9]$'
    when 'dpp' then p_activity ~ '^([T-Z]|Z[A-C])$'
    when 'dpc' then p_activity ~ '^[A-J]$'
    when 'executive' then p_activity = 'S'
    else false
  end, false) then
    raise exception 'Druh činnosti ČSSZ neodpovídá typu vztahu v OLVENDU.';
  end if;

  select min(valid_from) into original_start
  from public.payroll_employment_contracts
  where id = relation.id or version_group_id = relation.version_group_id;

  select nullif(fields->>'eventDate','')::date, fields->>'activity' into draft_start, draft_activity
  from public.payroll_cssz_registration_drafts
  where contract_id = p_contract_id and action = 'start';
  if p_cssz_start is distinct from coalesce(draft_start, original_start)
     or (draft_activity is not null and draft_activity <> '' and draft_activity <> p_activity) then
    raise exception 'Nástup nebo druh činnosti neodpovídá evidenci vztahu v OLVENDU.';
  end if;

  if (relation.jmhz_employment_id is not null and relation.jmhz_employment_id <> p_employment_id)
     or (card.cssz_oic is not null and card.cssz_oic <> p_oic) then
    raise exception 'Import by přepsal jiný identifikátor v OLVENDU. Nejdřív ověřte evidenci ČSSZ.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('payroll-cssz-employment:' || p_employment_id, 0));
  if exists (
    select 1 from public.payroll_employment_contracts
    where jmhz_employment_id = p_employment_id and id <> relation.id
      and (employee_id <> employee_key or relation.version_group_id is null
           or version_group_id is distinct from relation.version_group_id)
  ) then
    raise exception 'Toto ID ČSSZ je již přiřazené jinému vztahu.';
  end if;

  if relation.jmhz_employment_id is null then
    perform set_config('olvend.payroll_internal', 'on', true);
    update public.payroll_employment_contracts set jmhz_employment_id = p_employment_id
    where id = p_contract_id;
    perform set_config('olvend.payroll_internal', 'off', true);
  end if;
  update public.payroll_employee_profiles set cssz_oic = p_oic
  where employee_id = employee_key and cssz_oic is distinct from p_oic;
end;
$$;

revoke all on function public.payroll_import_cssz_employment(uuid, text, date, text, text, text) from public, anon, authenticated;
grant execute on function public.payroll_import_cssz_employment(uuid, text, date, text, text, text) to authenticated;

commit;
