begin;

alter table public.payroll_employment_contracts
  add column if not exists employer_director_id uuid references public.employees(id);

create or replace function public.payroll_employer_signer_choices(p_employee_id uuid)
returns table (role text, id uuid, name text)
language sql stable set search_path = public, pg_temp as $$
  select a.authority_role::text, e.id, concat_ws(' ', e.name, e.surname)
  from public.approval_authorities_v71 a
  join public.employees e on e.id = a.employee_id
  where a.active_from <= current_date and (a.active_to is null or a.active_to >= current_date)
    and e.active is not false and e.auth_user_id is not null
    and nullif(btrim(concat_ws(' ', e.name, e.surname)), '') is not null
    and (a.authority_role = 'chair' or (a.authority_role = 'director' and e.id <> p_employee_id))
  order by a.authority_role, e.surname, e.name, e.id
$$;

create or replace function public.payroll_contract_representatives(p_employee_id uuid, p_director_id uuid)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  with eligible as (select * from public.payroll_employer_signer_choices(p_employee_id)),
    chair as (select * from eligible where role = 'chair' and (select count(*) from eligible where role = 'chair') = 1)
  select jsonb_build_object('employer_chair', jsonb_build_object('id', c.id, 'name', c.name),
    'employer_director', jsonb_build_object('id', d.id, 'name', d.name))
  from chair c cross join eligible d where d.role = 'director' and d.id = p_director_id
$$;

revoke all on function public.payroll_employer_signer_choices(uuid),
  public.payroll_contract_representatives(uuid,uuid) from public, anon, authenticated;
grant execute on function public.payroll_employer_signer_choices(uuid),
  public.payroll_contract_representatives(uuid,uuid) to service_role;

-- Include the chosen pair in the existing snapshot checks during review and sending.
-- Old documents without a stored choice retain their original fingerprint.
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
  ) || case when c.employer_director_id is null then '{}'::jsonb
    else jsonb_build_object('employer_representatives',
      public.payroll_contract_representatives(c.employee_id, c.employer_director_id))
    end
  from public.payroll_employment_contracts c
  join public.employees e on e.id = c.employee_id
  left join public.payroll_employee_profiles p on p.employee_id = e.id
  where c.id = p_contract_id and c.generate_contract_draft and c.parent_contract_id is null
    and c.current_version and c.record_state in ('draft','locked')
    and c.status <> 'ended' and c.employment_kind in ('hpp','dpp') and e.active is not false
$$;

create or replace function public.payroll_check_named_representatives()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  representatives jsonb;
  director_id uuid;
begin
  if new.template_code not in ('olmika_contract_v1', 'olmika_employment_info_v1')
    or new.template_code is null or new.lifecycle_state not in ('draft','prepared','sent_for_signature') then
    return new;
  end if;
  select c.employer_director_id into director_id
    from public.payroll_employment_contracts c where c.id = new.contract_id for share;
  if director_id is null and not (coalesce(new.generated_data, '{}'::jsonb) ? 'employer_representatives') then return new; end if;
  representatives := public.payroll_contract_representatives(new.employee_id, director_id);
  if representatives is null or (new.generated_data->'employer_representatives') is distinct from representatives then
    raise exception 'Zástupci zaměstnavatele v PDF neodpovídají výběru v úvazku. Připravte nové PDF.';
  end if;
  return new;
end $$;

drop trigger if exists payroll_named_representatives_guard on public.payroll_employee_documents;
create trigger payroll_named_representatives_guard
before insert or update of lifecycle_state on public.payroll_employee_documents
for each row execute function public.payroll_check_named_representatives();

create or replace function public.payroll_guard_named_signature_request()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not new.role_signing and new.status in ('prepared','sent','opened') and exists (
    select 1 from public.payroll_employee_documents d where d.id = new.document_id
      and d.template_code = 'olmika_contract_v1' and d.generated_data ? 'employer_representatives'
  ) then raise exception 'Smlouvu předejte jmenovitě uvedeným zástupcům přes tři podpisové role.'; end if;
  return new;
end $$;

drop trigger if exists payroll_named_signature_request_guard on public.payroll_signing_requests;
create trigger payroll_named_signature_request_guard
before insert or update of document_id, role_signing, status on public.payroll_signing_requests
for each row execute function public.payroll_guard_named_signature_request();

create or replace function public.payroll_guard_named_signature_step()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  representatives jsonb;
begin
  if new.signer_role not in ('employer_chair', 'employer_director') then return new; end if;
  select d.generated_data->'employer_representatives' into representatives
    from public.payroll_signing_requests r
    join public.payroll_employee_documents d on d.id = r.document_id where r.id = new.request_id;
  if representatives is not null
    and (representatives->new.signer_role->>'id') is distinct from new.employee_id::text then
    raise exception 'Podpisující jednatel musí odpovídat jménu uvedenému v PDF.';
  end if;
  return new;
end $$;

drop trigger if exists payroll_named_signature_step_guard on public.payroll_signature_steps;
create trigger payroll_named_signature_step_guard
before insert or update of employee_id, request_id, signer_role on public.payroll_signature_steps
for each row execute function public.payroll_guard_named_signature_step();

revoke all on function public.payroll_check_named_representatives(),
 public.payroll_guard_named_signature_request(), public.payroll_guard_named_signature_step()
 from public, anon, authenticated;

notify pgrst, 'reload schema';

commit;
