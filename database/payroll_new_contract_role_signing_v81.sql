begin;

create or replace function public.payroll_board_member_has_signing_authority(p_employee uuid)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.approval_authorities_v71 a
    where a.employee_id = p_employee and a.active_from <= current_date
      and (a.active_to is null or a.active_to >= current_date)
  )
$$;

create or replace view public.payroll_completed_board_approvals with (security_invoker = true) as
select c.id, c.case_number, c.title, c.completed_at, c.subject_employee_id, d.sha256
from public.approval_cases_v71 c
join public.approval_case_documents_v71 d on d.case_id = c.id and d.document_kind = 'primary'
where c.case_type = 'board_contract' and c.policy_code = 'board_contract'
  and c.state = 'completed' and c.completed_at is not null
  and d.mime_type = 'application/pdf' and d.locked_at is not null and d.sha256 ~ '^[0-9a-f]{64}$'
  and exists (select 1 from public.approval_steps_v71 s where s.case_id = c.id and s.document_id = d.id)
  and not exists (
    select 1 from public.approval_steps_v71 s where s.case_id = c.id
      and (s.status not in ('signed','approved') or s.acted_at is null
        or s.acted_by_employee_id is distinct from s.assigned_employee_id
        or s.document_id is distinct from d.id or s.document_sha256_at_action is distinct from d.sha256)
  );
revoke all on public.payroll_completed_board_approvals from public, anon, authenticated;
grant select on public.payroll_completed_board_approvals to service_role;

create or replace function public.guard_payroll_new_contract_signature_request()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not new.role_signing and new.status in ('prepared','sent','opened') and exists (
    select 1 from public.payroll_employee_documents d where d.id = new.document_id
      and d.document_type in ('employment_contract','dpp')
      and public.payroll_board_member_has_signing_authority(d.employee_id)
  ) then raise exception 'Smlouvu člena sboru jednatelů předejte přes tři podpisové role po schválení valnou hromadou.'; end if;
  return new;
end $$;
revoke all on function public.guard_payroll_new_contract_signature_request() from public, anon, authenticated;
drop trigger if exists payroll_new_contract_signature_request_guard on public.payroll_signing_requests;
create trigger payroll_new_contract_signature_request_guard
before insert or update of status, document_id, role_signing on public.payroll_signing_requests
for each row execute function public.guard_payroll_new_contract_signature_request();

create or replace function public.payroll_prepare_role_signing(
  p_document_id uuid,p_contract_id uuid,p_actor uuid,p_director uuid,
  p_source_path text,p_source_sha256 text,p_effective_from date,p_title text,p_approval_reference text
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  d public.payroll_employee_documents%rowtype;
  c public.payroll_employment_contracts%rowtype;
  board_approval public.payroll_completed_board_approvals%rowtype;
  chair_id uuid;
  new_request_id uuid;
  private_email text;
  work_email text;
  is_new boolean;
  approval_evidence jsonb;
begin
  if not exists (select 1 from public.employees e where e.id = p_actor and e.active is not false
      and (lower(e.role::text) = 'admin' or e.permissions->>'payroll' = 'true')) then
    raise exception 'Přístup k přípravě podpisu byl odepřen.';
  end if;
  select * into d from public.payroll_employee_documents where id = p_document_id for update;
  select * into c from public.payroll_employment_contracts where id = p_contract_id for share;
  if d.id is null or d.lifecycle_state <> 'prepared' or d.mime_type is distinct from 'application/pdf'
    or d.storage_bucket <> 'payroll-employee-documents' or d.storage_path is distinct from p_source_path
    or coalesce(p_source_sha256, '') !~ '^[0-9a-f]{64}$' or (d.file_sha256 is not null and d.file_sha256 <> p_source_sha256)
    or c.id is null or c.employee_id <> d.employee_id or c.valid_from is distinct from p_effective_from
    or nullif(btrim(p_title),'') is null then
    raise exception 'Dokument, jeho zdroj nebo datum účinnosti neodpovídají evidovanému pracovnímu vztahu.';
  end if;
  is_new := c.parent_contract_id is null;
  if is_new then
    if d.contract_id is distinct from c.id or d.effective_from is distinct from c.valid_from
      or not ((d.document_type = 'employment_contract' and c.employment_kind = 'hpp') or
              (d.document_type = 'dpp' and c.employment_kind = 'dpp')) then
      raise exception 'PDF není přiřazeno ke správné pracovní smlouvě nebo dohodě.';
    end if;
    if public.payroll_board_member_has_signing_authority(d.employee_id) then
      select * into board_approval from public.payroll_completed_board_approvals a
        where a.id::text = p_approval_reference
          and (a.subject_employee_id is null or a.subject_employee_id = d.employee_id);
      if not found then raise exception 'Vyberte dokončený spis valné hromady s podepsaným zápisem k této smlouvě.'; end if;
      approval_evidence := jsonb_build_object('approval_case_id',board_approval.id,
        'approval_case_number',board_approval.case_number,'approval_document_sha256',board_approval.sha256,
        'approval_confirmed_by',p_actor,'approval_confirmed_at',now());
    end if;
  elsif c.employment_kind <> 'hpp' or d.document_type not in ('other','amendment')
      or nullif(btrim(p_approval_reference),'') is null then
    raise exception 'Dodatek nebo schvalovací podklad neodpovídá evidovanému HPP.';
  end if;
  if exists (select 1 from public.payroll_signing_requests where document_id = d.id
    and (role_signing or status in ('prepared','sent','opened','signed'))) then
    raise exception 'Podpisová žádost už existuje.';
  end if;
  select a.employee_id into strict chair_id from public.approval_authorities_v71 a
    join public.employees e on e.id = a.employee_id
    where a.authority_role = 'chair' and public.payroll_board_member_has_signing_authority(a.employee_id)
      and e.active is not false and e.auth_user_id is not null;
  if chair_id = p_director or not exists (
    select 1 from public.approval_authorities_v71 a join public.employees e on e.id = a.employee_id
    where a.employee_id = p_director and a.authority_role = 'director'
      and public.payroll_board_member_has_signing_authority(a.employee_id)
      and e.active is not false and e.auth_user_id is not null
  ) then raise exception 'Vybraný jednatel nemá aktivní účet ani oprávnění k podpisu.'; end if;
  if is_new and d.employee_id = p_director then
    raise exception 'Jako druhého jednatele vyberte jinou osobu než zaměstnance.';
  end if;
  select lower(btrim(p.personal_email)), lower(btrim(e.email)) into private_email,work_email
    from public.employees e join public.payroll_employee_profiles p on p.employee_id = e.id
    where e.id = d.employee_id and e.active is not false and e.auth_user_id is not null;
  if coalesce(private_email,'') !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
    or private_email = work_email or split_part(private_email,'@',2) = 'olmika.cz' then
    raise exception 'Zkontrolujte aktivní účet a soukromou adresu zaměstnance pro doručení vyhotovení.';
  end if;
  update public.payroll_employee_documents set contract_id = c.id,
    document_type = case when is_new then d.document_type else 'amendment' end,
    title = btrim(p_title),effective_from = c.valid_from,file_sha256 = p_source_sha256,
    lifecycle_state = 'sent_for_signature',updated_by = p_actor where id = d.id;
  perform set_config('olvend.payroll_role_internal','on',true);
  insert into public.payroll_signing_requests (document_id,employee_id,status,expires_at,sent_at,
    document_regime,delivery_email,delivery_status,role_signing,evidence,updated_by)
  values (d.id,d.employee_id,'sent',now()+interval '14 days',now(),'contract_conclusion',
    private_email,'pending',true,jsonb_build_object('source_sha256',p_source_sha256,
      'approval_reference',nullif(btrim(p_approval_reference),'')) || coalesce(approval_evidence,'{}'::jsonb),p_actor)
  returning id into new_request_id;
  insert into public.payroll_signature_steps (request_id,employee_id,signer_role) values
    (new_request_id,d.employee_id,'employee'),(new_request_id,chair_id,'employer_chair'),(new_request_id,p_director,'employer_director');
  return new_request_id;
end $$;
revoke all on function public.payroll_prepare_role_signing(uuid,uuid,uuid,uuid,text,text,date,text,text),
  public.payroll_board_member_has_signing_authority(uuid) from public, anon, authenticated;
grant execute on function public.payroll_prepare_role_signing(uuid,uuid,uuid,uuid,text,text,date,text,text),
  public.payroll_board_member_has_signing_authority(uuid) to service_role;

commit;
