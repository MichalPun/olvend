begin;

alter table public.payroll_employment_contracts
  add column if not exists generate_contract_draft boolean not null default false,
  add column if not exists dpp_max_hours integer check (dpp_max_hours between 1 and 300);

create table if not exists public.payroll_contract_document_numbers (
  contract_id uuid primary key references public.payroll_employment_contracts(id) on delete restrict,
  document_year integer not null,
  sequence_no integer not null check (sequence_no between 1 and 999),
  unique (document_year, sequence_no)
);
alter table public.payroll_contract_document_numbers enable row level security;
revoke all on public.payroll_contract_document_numbers from public, anon, authenticated;

-- One source for generation, review and release. Fields used only by payroll stay out of the PDF.
create or replace function public.payroll_contract_draft_source(p_contract_id uuid)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'employee_id', e.id, 'name', concat_ws(' ', e.name, e.surname),
    'birth_date', p.birth_date, 'street', p.street, 'postal_code', p.postal_code,
    'city', p.city, 'country_code', p.country_code,
    'kind', c.employment_kind, 'job_title', c.job_title, 'workplace', c.workplace,
    'work_description', c.work_description, 'valid_from', c.valid_from, 'valid_to', c.valid_to,
    'term', c.contract_term, 'weekly_hours', c.weekly_hours, 'work_pattern', c.work_pattern,
    'pay_type', c.pay_type, 'base_amount', c.base_amount, 'payday_day', c.payday_day,
    'wage_effective_from', c.wage_effective_from, 'dpp_max_hours', c.dpp_max_hours,
    'probation_until', c.probation_until, 'notice_terms', c.notice_terms
  )
  from public.payroll_employment_contracts c
  join public.employees e on e.id = c.employee_id
  left join public.payroll_employee_profiles p on p.employee_id = e.id
  where c.id = p_contract_id and c.generate_contract_draft and c.parent_contract_id is null
    and c.current_version and c.record_state in ('draft','locked') and c.signed_on is null
    and c.status <> 'ended' and c.employment_kind in ('hpp','dpp') and e.active is not false
$$;

create or replace function public.payroll_contract_draft_fingerprint(p_source jsonb)
returns text language sql immutable strict as $$
  select encode(sha256(convert_to(p_source::text, 'UTF8')), 'hex')
$$;

create or replace function public.payroll_contract_draft_snapshot(p_contract_id uuid)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select case when source is not null then jsonb_build_object(
      'source', source, 'fingerprint', public.payroll_contract_draft_fingerprint(source)
    ) end
  from (select public.payroll_contract_draft_source(p_contract_id) as source) snapshot
$$;

create or replace function public.payroll_reserve_contract_document_number(p_contract_id uuid)
returns text language plpgsql set search_path = public, pg_temp as $$
declare
  v_year integer := extract(year from now() at time zone 'Europe/Prague');
  v_number integer;
  v_existing_year integer;
begin
  perform pg_advisory_xact_lock(8401, v_year);
  select document_year, sequence_no into v_existing_year, v_number
  from public.payroll_contract_document_numbers where contract_id = p_contract_id;
  if found then
    return format('SML-%s-%s', v_existing_year, lpad(v_number::text, 3, '0'));
  end if;
  if public.payroll_contract_draft_source(p_contract_id) is null then
    raise exception 'Pracovní vztah není určen k přípravě nové smlouvy.';
  end if;
  -- The 16 December 2026 meeting register already assigned SML-2026-001 through 006.
  select greatest(
    case when v_year = 2026 then 6 else 0 end,
    coalesce((select max(sequence_no) from public.payroll_contract_document_numbers where document_year = v_year), 0),
    coalesce((
      select max(substring(contract_code from ('^SML-' || v_year || '-([0-9]{3})$'))::integer)
      from public.payroll_employment_contracts
    ), 0),
    coalesce((
      select max(substring(title from ('^SML-' || v_year || '-([0-9]{3})(?:[^0-9]|$)'))::integer)
      from public.payroll_employee_documents
    ), 0)
  ) + 1 into v_number;
  insert into public.payroll_contract_document_numbers (contract_id, document_year, sequence_no)
  values (p_contract_id, v_year, v_number)
  on conflict (contract_id) do nothing;
  select document_year, sequence_no into strict v_existing_year, v_number
  from public.payroll_contract_document_numbers where contract_id = p_contract_id;
  return format('SML-%s-%s', v_existing_year, lpad(v_number::text, 3, '0'));
end;
$$;

-- Keep a PDF available for review if a retry follows an uncertain response. Competing
-- generations for the same source cannot create multiple active review documents.
create unique index if not exists payroll_auto_contract_draft_source_uidx
  on public.payroll_employee_documents(contract_id, (generated_data->>'source_fingerprint'))
  where template_code = 'olmika_contract_v1'
    and lifecycle_state in ('draft','prepared','sent_for_signature','signed');

create or replace function public.payroll_check_contract_draft()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_source jsonb;
  v_contract public.payroll_employment_contracts%rowtype;
begin
  if new.template_code is distinct from 'olmika_contract_v1' then
    if tg_op = 'UPDATE' and old.template_code = 'olmika_contract_v1' then
      raise exception 'Zdroj automaticky připravené smlouvy nelze přepsat.';
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if row(new.template_code, new.contract_id, new.employee_id, new.generated_data)
       is distinct from row(old.template_code, old.contract_id, old.employee_id, old.generated_data) then
      raise exception 'Zdroj automaticky připravené smlouvy nelze přepsat.';
    end if;
    if new.lifecycle_state in ('draft','prepared','sent_for_signature') and
       row(new.storage_path, new.file_sha256, new.document_type, new.effective_from, new.effective_to, new.version_no)
       is distinct from row(old.storage_path, old.file_sha256, old.document_type, old.effective_from, old.effective_to, old.version_no) then
      raise exception 'Tuto verzi PDF nelze přepsat. Připravte novou verzi.';
    end if;
    if new.lifecycle_state is not distinct from old.lifecycle_state then return new; end if;
  end if;
  if tg_op = 'INSERT' and new.lifecycle_state <> 'draft' then
    raise exception 'Automaticky připravená smlouva musí nejprve projít kontrolou.';
  end if;
  if new.lifecycle_state not in ('draft','prepared','sent_for_signature') then return new; end if;

  select * into v_contract from public.payroll_employment_contracts where id = new.contract_id for share;
  perform 1 from public.employees where id = new.employee_id for share;
  perform 1 from public.payroll_employee_profiles where employee_id = new.employee_id for share;
  v_source := public.payroll_contract_draft_source(new.contract_id);
  if v_source is null or new.employee_id is distinct from v_contract.employee_id
     or new.effective_from is distinct from v_contract.valid_from
     or new.document_type is distinct from (case v_contract.employment_kind
       when 'hpp' then 'employment_contract' when 'dpp' then 'dpp' end)
     or new.generated_data->>'source_fingerprint' is distinct from public.payroll_contract_draft_fingerprint(v_source) then
    raise exception 'Údaje pro smlouvu se změnily. Připravte nové PDF a zkontrolujte je.';
  end if;
  if new.lifecycle_state = 'prepared' and
     (v_contract.record_state <> 'locked' or coalesce(current_setting('olvend.payroll_draft_review', true), '') <> new.id::text) then
    raise exception 'Smlouvu nejprve zkontrolujte a schvalte PDF v mzdové kartě.';
  end if;
  if new.lifecycle_state = 'sent_for_signature' and (tg_op <> 'UPDATE' or old.lifecycle_state <> 'prepared') then
    raise exception 'K podpisu lze předat pouze zkontrolovanou smlouvu.';
  end if;
  return new;
end;
$$;

drop trigger if exists payroll_contract_draft_guard on public.payroll_employee_documents;
create trigger payroll_contract_draft_guard
before insert or update on public.payroll_employee_documents
for each row execute function public.payroll_check_contract_draft();

create or replace function public.payroll_review_contract_draft(p_document_id uuid, p_sha256 text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_document public.payroll_employee_documents%rowtype;
  v_contract public.payroll_employment_contracts%rowtype;
begin
  if not public.has_payroll_card_access() then raise exception 'Přístup odepřen.'; end if;
  select * into v_document from public.payroll_employee_documents where id = p_document_id for update;
  if not found or v_document.template_code is distinct from 'olmika_contract_v1'
     or v_document.lifecycle_state <> 'draft' or v_document.storage_path is null
     or coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' or p_sha256 is distinct from v_document.file_sha256 then
    raise exception 'Návrh PDF nelze schválit. Otevřete aktuální verzi.';
  end if;
  select * into v_contract from public.payroll_employment_contracts
    where id = v_document.contract_id for update;
  if v_contract.record_state = 'draft' then perform public.payroll_approve_contract(v_contract.id); end if;
  perform set_config('olvend.payroll_draft_review', v_document.id::text, true);
  update public.payroll_employee_documents set lifecycle_state = 'prepared',
    note = 'Obsah PDF zkontrolován a schválen k předání k podpisu.',
    updated_by = (select id from public.employees where auth_user_id = auth.uid() limit 1)
  where id = v_document.id;
end;
$$;

-- Other employees may see the approved document only once the signing flow releases it.
drop policy if exists "Contract review before employee access" on public.payroll_employee_documents;
create policy "Contract review before employee access"
on public.payroll_employee_documents as restrictive for select to authenticated
using (
  template_code is distinct from 'olmika_contract_v1'
  or lifecycle_state in ('sent_for_signature','signed','rejected')
  or public.has_payroll_card_access()
);

create or replace function public.payroll_contract_draft_file_visible(p_path text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.has_payroll_card_access() or not exists (
    select 1 from public.payroll_employee_documents
    where storage_path = p_path and storage_bucket = 'payroll-employee-documents'
      and template_code = 'olmika_contract_v1'
      and lifecycle_state not in ('sent_for_signature','signed','rejected')
  )
$$;
revoke all on function public.payroll_contract_draft_file_visible(text) from public, anon, authenticated;
grant execute on function public.payroll_contract_draft_file_visible(text) to authenticated;

drop policy if exists "Contract review before employee file access" on storage.objects;
create policy "Contract review before employee file access"
on storage.objects as restrictive for select to authenticated
using (bucket_id <> 'payroll-employee-documents' or public.payroll_contract_draft_file_visible(name));

revoke all on function public.payroll_contract_draft_source(uuid),
  public.payroll_contract_draft_fingerprint(jsonb), public.payroll_contract_draft_snapshot(uuid),
  public.payroll_reserve_contract_document_number(uuid),
  public.payroll_check_contract_draft(), public.payroll_review_contract_draft(uuid, text)
  from public, anon, authenticated;
grant select, insert on public.payroll_contract_document_numbers to service_role;
grant execute on function public.payroll_contract_draft_source(uuid),
  public.payroll_contract_draft_fingerprint(jsonb), public.payroll_contract_draft_snapshot(uuid),
  public.payroll_reserve_contract_document_number(uuid) to service_role;
grant execute on function public.payroll_review_contract_draft(uuid, text) to authenticated;

commit;
