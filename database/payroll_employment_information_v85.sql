begin;

alter table public.payroll_employment_contracts
  add column if not exists information_expected_weekly_hours numeric
    check (information_expected_weekly_hours > 0 and information_expected_weekly_hours <= 40),
  add column if not exists information_averaging_weeks integer
    check (information_averaging_weeks between 1 and 52),
  add column if not exists information_development text;

create or replace function public.payroll_contract_draft_terms(p_contract_id uuid)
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
    and c.current_version and c.record_state in ('draft','locked')
    and c.status <> 'ended' and c.employment_kind in ('hpp','dpp') and e.active is not false
$$;

-- Keep the existing contract snapshot byte-for-byte compatible. Employment
-- information can still be completed after the linked contract has been signed.
create or replace function public.payroll_contract_draft_source(p_contract_id uuid)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select public.payroll_contract_draft_terms(c.id)
  from public.payroll_employment_contracts c where c.id = p_contract_id and c.signed_on is null
$$;

create or replace function public.payroll_employment_information_source(p_contract_id uuid)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select public.payroll_contract_draft_terms(c.id) || jsonb_build_object(
    'weekly_hours', case when c.employment_kind = 'hpp' then c.weekly_hours end,
    'expected_weekly_hours', case when c.employment_kind = 'dpp' then c.information_expected_weekly_hours end,
    'averaging_weeks', case when c.employment_kind = 'hpp' and c.work_pattern = 'irregular' then c.information_averaging_weeks end,
    'development', c.information_development, 'collective_agreement', c.collective_agreement,
    'social_security_authority', c.social_security_authority,
    'vacation_hours', case when c.employment_kind = 'hpp' then c.vacation_hours end,
    'payment_method', p.payment_method
  )
  from public.payroll_employment_contracts c
  left join public.payroll_employee_profiles p on p.employee_id = c.employee_id
  where c.id = p_contract_id
$$;

create or replace function public.payroll_employment_information_snapshot(p_contract_id uuid)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  select case when source is not null then jsonb_build_object(
      'source', source, 'fingerprint', public.payroll_contract_draft_fingerprint(source)
    ) end
  from (select public.payroll_employment_information_source(p_contract_id) as source) snapshot
$$;

-- These particulars inform the employee and do not amend the agreed terms.
create or replace function public.payroll_save_employment_information_details(
  p_contract_id uuid, p_expected_weekly_hours numeric, p_averaging_weeks integer,
  p_collective_agreement text, p_social_security_authority text, p_development text
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c public.payroll_employment_contracts%rowtype;
  v_previous text := coalesce(current_setting('olvend.payroll_internal', true), '');
begin
  if not public.has_payroll_card_access() then raise exception 'Přístup odepřen.'; end if;
  select * into c from public.payroll_employment_contracts where id = p_contract_id for update;
  if c.id is null or public.payroll_employment_information_source(c.id) is null then
    raise exception 'Úvazek není určen k automatické přípravě písemné informace.';
  end if;
  perform set_config('olvend.payroll_internal', 'on', true);
  update public.payroll_employment_contracts set
    information_expected_weekly_hours = case when c.employment_kind = 'dpp' then p_expected_weekly_hours end,
    information_averaging_weeks = case when c.employment_kind = 'hpp' then p_averaging_weeks end,
    collective_agreement = nullif(btrim(p_collective_agreement), ''),
    social_security_authority = nullif(btrim(p_social_security_authority), ''),
    information_development = nullif(btrim(p_development), '')
  where id = c.id;
  perform set_config('olvend.payroll_internal', v_previous, true);
end;
$$;

create unique index if not exists payroll_auto_employment_info_source_uidx
  on public.payroll_employee_documents(contract_id, (generated_data->>'source_fingerprint'))
  where template_code = 'olmika_employment_info_v1' and lifecycle_state in ('draft','prepared');

create or replace function public.payroll_check_employment_information()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_source jsonb;
  v_contract public.payroll_employment_contracts%rowtype;
begin
  if new.template_code is distinct from 'olmika_employment_info_v1' then
    if tg_op = 'UPDATE' and old.template_code = 'olmika_employment_info_v1' then
      raise exception 'Zdroj písemné informace nelze přepsat.';
    end if;
    return new;
  end if;
  if new.document_type is distinct from 'other' or new.lifecycle_state not in ('draft','prepared','superseded','archived') then
    raise exception 'Písemná informace nepodléhá podpisu pracovní smlouvy. Po kontrole ji zaměstnanci samostatně předejte.';
  end if;
  if tg_op = 'INSERT' and new.lifecycle_state <> 'draft' then raise exception 'Nejprve připravte návrh písemné informace.'; end if;
  if tg_op = 'UPDATE' then
    if row(new.template_code, new.contract_id, new.employee_id, new.generated_data, new.storage_path,
        new.file_sha256, new.effective_from, new.effective_to, new.version_no)
       is distinct from row(old.template_code, old.contract_id, old.employee_id, old.generated_data, old.storage_path,
        old.file_sha256, old.effective_from, old.effective_to, old.version_no) then
      raise exception 'Tuto verzi písemné informace nelze přepsat. Připravte nové PDF.';
    end if;
    if new.lifecycle_state is not distinct from old.lifecycle_state then return new; end if;
  end if;
  if new.lifecycle_state not in ('draft','prepared') then return new; end if;

  select * into v_contract from public.payroll_employment_contracts where id = new.contract_id for share;
  perform 1 from public.employees where id = new.employee_id for share;
  perform 1 from public.payroll_employee_profiles where employee_id = new.employee_id for share;
  v_source := public.payroll_employment_information_source(new.contract_id);
  if v_source is null or new.employee_id is distinct from v_contract.employee_id
     or new.effective_from is distinct from v_contract.valid_from
     or new.generated_data->>'source_fingerprint' is distinct from public.payroll_contract_draft_fingerprint(v_source) then
    raise exception 'Údaje pro písemnou informaci se změnily. Připravte nové PDF a zkontrolujte je.';
  end if;
  if new.lifecycle_state = 'prepared' and
     coalesce(current_setting('olvend.payroll_information_review', true), '') <> new.id::text then
    raise exception 'Písemnou informaci nejprve zkontrolujte v mzdové kartě.';
  end if;
  return new;
end;
$$;

drop trigger if exists payroll_employment_information_guard on public.payroll_employee_documents;
create trigger payroll_employment_information_guard
before insert or update on public.payroll_employee_documents
for each row execute function public.payroll_check_employment_information();

create or replace function public.payroll_review_employment_information(p_document_id uuid, p_sha256 text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  d public.payroll_employee_documents%rowtype;
begin
  if not public.has_payroll_card_access() then raise exception 'Přístup odepřen.'; end if;
  select * into d from public.payroll_employee_documents where id = p_document_id for update;
  if not found or d.template_code is distinct from 'olmika_employment_info_v1' or d.lifecycle_state <> 'draft'
     or d.storage_path is null or coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' or p_sha256 is distinct from d.file_sha256 then
    raise exception 'Návrh písemné informace nelze schválit. Otevřete aktuální PDF.';
  end if;
  perform set_config('olvend.payroll_information_review', d.id::text, true);
  update public.payroll_employee_documents set lifecycle_state = 'prepared',
    note = 'Obsah PDF zkontrolován. Předání zaměstnanci se provádí samostatně.',
    updated_by = (select id from public.employees where auth_user_id = auth.uid() limit 1)
  where id = d.id;
end;
$$;

drop policy if exists "Employment information stays with payroll" on public.payroll_employee_documents;
create policy "Employment information stays with payroll"
on public.payroll_employee_documents as restrictive for select to authenticated
using (template_code is distinct from 'olmika_employment_info_v1' or public.has_payroll_card_access());

create or replace function public.payroll_contract_draft_file_visible(p_path text)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select public.has_payroll_card_access() or not exists (
    select 1 from public.payroll_employee_documents
    where storage_path = p_path and storage_bucket = 'payroll-employee-documents'
      and (template_code = 'olmika_employment_info_v1' or
        (template_code = 'olmika_contract_v1' and lifecycle_state not in ('sent_for_signature','signed','rejected')))
  )
$$;

revoke all on function public.payroll_contract_draft_terms(uuid), public.payroll_employment_information_source(uuid),
  public.payroll_employment_information_snapshot(uuid), public.payroll_check_employment_information(),
  public.payroll_review_employment_information(uuid, text),
  public.payroll_save_employment_information_details(uuid, numeric, integer, text, text, text)
  from public, anon, authenticated;
grant execute on function public.payroll_contract_draft_terms(uuid), public.payroll_employment_information_source(uuid),
  public.payroll_employment_information_snapshot(uuid) to service_role;
grant execute on function public.payroll_review_employment_information(uuid, text),
  public.payroll_save_employment_information_details(uuid, numeric, integer, text, text, text) to authenticated;

commit;
