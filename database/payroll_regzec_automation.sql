begin;

create table if not exists public.payroll_regzec_automation (
  contract_id uuid not null,
  action text not null check (action in ('start', 'end')),
  draft_updated_at timestamptz not null,
  verified_fields jsonb not null,
  allow_send boolean not null default false,
  verified_by uuid not null references public.employees(id),
  verified_at timestamptz not null default now(),
  state text not null default 'queued' check (state in ('queued','waiting','ready','attention','sent','accepted')),
  note text not null default '',
  checked_at timestamptz,
  sent_event_date date,
  submission_id uuid unique references public.isds_outbox_submissions(id),
  protocol_message_id text check (protocol_message_id ~ '^[0-9]{1,22}$'),
  primary key (contract_id, action),
  foreign key (contract_id, action)
    references public.payroll_cssz_registration_drafts(contract_id, action) on delete cascade
);

alter table public.payroll_regzec_automation enable row level security;
revoke all on public.payroll_regzec_automation from public, anon, authenticated;
grant select, insert, update on public.payroll_regzec_automation to service_role;

create or replace function public.reserve_automatic_regzec(
  p_contract_id uuid, p_action text, p_draft_at timestamptz,
  p_contract_at timestamptz, p_profile_at timestamptz,
  p_request_id uuid, p_fingerprint text, p_today date, p_event_date date
)
returns uuid language plpgsql set search_path = public, pg_temp as $$
declare
  job public.payroll_regzec_automation%rowtype;
  relation public.payroll_employment_contracts%rowtype;
  draft public.payroll_cssz_registration_drafts%rowtype;
  profile_updated_at timestamptz;
  filing text := p_contract_id::text || ':' || p_action;
begin
  if p_event_date is null or p_today is distinct from (clock_timestamp() at time zone 'Europe/Prague')::date then return null; end if;
  select * into job from public.payroll_regzec_automation
    where contract_id=p_contract_id and action=p_action for update;
  if job.state is distinct from 'ready' or not job.allow_send or job.draft_updated_at is distinct from p_draft_at
     or job.submission_id is not null or not exists (
       select 1 from public.employees
       where id=job.verified_by and active is true and lower(role)='admin'
     ) then return null; end if;

  select * into draft from public.payroll_cssz_registration_drafts
    where contract_id=p_contract_id and action=p_action for share;
  select * into relation from public.payroll_employment_contracts where id=p_contract_id for share;
  select updated_at into profile_updated_at from public.payroll_employee_profiles
    where employee_id=relation.employee_id for share;
  if draft.updated_at is distinct from p_draft_at or draft.fields is distinct from job.verified_fields
     or relation.updated_at is distinct from p_contract_at
     or profile_updated_at is distinct from p_profile_at
     or not coalesce(relation.current_version and relation.record_state='locked', false)
     or (case when p_action='start' then draft.fields->>'eventDate' else relation.valid_to::text end)
         is distinct from p_event_date::text
     or (p_action='start' and p_event_date-p_today not between 1 and 8)
     or (p_action='end' and p_today-p_event_date not between 1 and 8)
     or exists (select 1 from public.isds_outbox_submissions where filing_key=filing)
  then return null; end if;

  insert into public.isds_outbox_submissions (id, employee_id, recipient, fingerprint, filing_key)
    values (p_request_id, job.verified_by, '5ffu6xk', p_fingerprint, filing);
  update public.payroll_regzec_automation set submission_id=p_request_id, sent_event_date=p_event_date
    where contract_id=p_contract_id and action=p_action;
  return p_request_id;
end;
$$;

revoke all on function public.reserve_automatic_regzec(uuid,text,timestamptz,timestamptz,timestamptz,uuid,text,date,date)
  from public, anon, authenticated;
grant execute on function public.reserve_automatic_regzec(uuid,text,timestamptz,timestamptz,timestamptz,uuid,text,date,date)
  to service_role;

create or replace function public.apply_automatic_regzec_protocol(
  p_submission_id uuid, p_protocol_message_id text, p_accepted boolean,
  p_national_id text, p_oic text, p_employment_id text
)
returns boolean language plpgsql set search_path = public, pg_temp as $$
declare
  job public.payroll_regzec_automation%rowtype;
  relation public.payroll_employment_contracts%rowtype;
  draft public.payroll_cssz_registration_drafts%rowtype;
  profile public.payroll_employee_profiles%rowtype;
begin
  if p_protocol_message_id is null or p_protocol_message_id !~ '^[0-9]{1,22}$' then return false; end if;
  select * into job from public.payroll_regzec_automation where submission_id=p_submission_id for update;
  if job.contract_id is null or job.state='accepted' or job.protocol_message_id=p_protocol_message_id
    or not exists (
      select 1 from public.isds_outbox_submissions
      where id=p_submission_id and state='sent' and recipient='5ffu6xk'
        and filing_key=job.contract_id::text || ':' || job.action
    ) then return false; end if;

  if not coalesce(p_accepted,false) then
    update public.payroll_regzec_automation
      set protocol_message_id=p_protocol_message_id, state='attention',
          note='Přišel protokol ČSSZ. Ověřte výsledek zpracování.'
      where submission_id=p_submission_id;
    return true;
  end if;

  select * into draft from public.payroll_cssz_registration_drafts
    where contract_id=job.contract_id and action=job.action for update;
  select * into relation from public.payroll_employment_contracts where id=job.contract_id for update;
  select * into profile from public.payroll_employee_profiles where employee_id=relation.employee_id for update;
  if not coalesce(relation.current_version and relation.record_state='locked', false)
    or job.draft_updated_at is distinct from draft.updated_at or draft.fields is distinct from job.verified_fields
    or job.sent_event_date is null or p_oic is null or p_oic !~ '^[0-9]{10}$'
    or p_employment_id is null or p_employment_id !~ '^[0-9]{1,22}$' then return false; end if;

  if job.action='start' then
    if draft.fields->>'eventDate' is distinct from job.sent_event_date::text
      or p_national_id is null or p_national_id !~ '^[0-9]{9,10}$'
      or p_national_id is distinct from regexp_replace(profile.national_id, '[[:space:]/]', '', 'g')
      or (profile.cssz_oic is not null and profile.cssz_oic <> p_oic)
      or (relation.jmhz_employment_id is not null and relation.jmhz_employment_id <> p_employment_id)
    then return false; end if;

    perform pg_advisory_xact_lock(hashtextextended('payroll-cssz-employment:' || p_employment_id, 0));
    if exists (
      select 1 from public.payroll_employment_contracts other where other.jmhz_employment_id=p_employment_id
        and other.id<>relation.id and (other.employee_id<>relation.employee_id or relation.version_group_id is null
          or other.version_group_id is distinct from relation.version_group_id)
    ) then return false; end if;
    perform set_config('olvend.payroll_internal','on',true);
    update public.payroll_employment_contracts set jmhz_employment_id=p_employment_id
      where id=relation.id and jmhz_employment_id is null;
    perform set_config('olvend.payroll_internal','off',true);
    update public.payroll_employee_profiles set cssz_oic=p_oic
      where employee_id=relation.employee_id and cssz_oic is null;
  else
    if relation.valid_to is distinct from job.sent_event_date
      or profile.cssz_oic is distinct from p_oic
      or relation.jmhz_employment_id is distinct from p_employment_id then return false; end if;
    update public.payroll_cssz_registration_drafts set updated_at=clock_timestamp(),
      fields=fields || jsonb_build_object('endConfirmation',
        jsonb_build_object('source','registry','endDate',job.sent_event_date,'protocolMessageId',p_protocol_message_id))
      where contract_id=job.contract_id and action=job.action;
  end if;

  update public.isds_outbox_submissions
    set cssz_result='accepted', cssz_protocol_message_id=p_protocol_message_id
    where id=p_submission_id;
  update public.payroll_regzec_automation set protocol_message_id=p_protocol_message_id,
    state='accepted', note='ČSSZ potvrdila zpracování podání.'
    where submission_id=p_submission_id;
  return true;
end;
$$;

revoke all on function public.apply_automatic_regzec_protocol(uuid,text,boolean,text,text,text)
  from public, anon, authenticated;
grant execute on function public.apply_automatic_regzec_protocol(uuid,text,boolean,text,text,text) to service_role;

commit;
