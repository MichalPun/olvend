begin;
alter table public.payroll_signing_requests add column if not exists role_signing boolean not null default false;
create table if not exists public.payroll_signature_steps (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.payroll_signing_requests(id) on delete restrict,
  employee_id uuid not null references public.employees(id) on delete restrict,
  signer_role text not null check (signer_role in ('employee','employer_chair','employer_director')),
  opened_at timestamptz,
  signed_at timestamptz,
  signature_png text,
  evidence jsonb,
  unique (request_id,signer_role),
  check ((signed_at is null and signature_png is null and evidence is null)
    or (signed_at is not null and opened_at is not null and signature_png is not null and evidence is not null))
);
create index if not exists payroll_signature_steps_employee_idx on public.payroll_signature_steps(employee_id);
alter table public.payroll_signature_steps enable row level security;
revoke all on public.payroll_signature_steps from anon, authenticated;
grant select, insert, update on public.payroll_signature_steps to service_role;

create or replace function public.guard_payroll_role_signature_inputs()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if current_setting('olvend.payroll_role_internal', true) <> 'on' or current_setting('olvend.payroll_role_internal', true) is null then
    if tg_table_name = 'payroll_employee_documents' then
      if exists (select 1 from public.payroll_signing_requests r where r.document_id = old.id and r.role_signing) then
        raise exception 'Dokument s podpisovými kroky je uzamčen.';
      end if;
    elsif (tg_op <> 'INSERT' and old.role_signing) or (tg_op <> 'DELETE' and new.role_signing) then
      if tg_op <> 'UPDATE' then raise exception 'Podpisovou žádost spravuje pouze podpisová služba.'; end if;
      if old.status <> 'signed' or (to_jsonb(new) - array['delivery_status','delivered_at','delivery_provider_id','withdrawal_deadline','updated_at','updated_by','evidence'])
        is distinct from (to_jsonb(old) - array['delivery_status','delivered_at','delivery_provider_id','withdrawal_deadline','updated_at','updated_by','evidence'])
        or (new.evidence - 'delivery') is distinct from (old.evidence - 'delivery') then
        raise exception 'Podpisovou žádost spravuje pouze podpisová služba.';
      end if;
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists payroll_role_signature_doc_guard on public.payroll_employee_documents;
create trigger payroll_role_signature_doc_guard before update or delete on public.payroll_employee_documents
for each row execute function public.guard_payroll_role_signature_inputs();
drop trigger if exists payroll_role_signature_request_guard on public.payroll_signing_requests;
create trigger payroll_role_signature_request_guard before insert or update or delete on public.payroll_signing_requests
for each row execute function public.guard_payroll_role_signature_inputs();

create or replace function public.payroll_prepare_role_signing(
  p_document_id uuid,p_contract_id uuid,p_actor uuid,p_director uuid,
  p_source_path text,p_source_sha256 text,p_effective_from date,p_title text,p_approval_reference text
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.payroll_employee_documents%rowtype; c public.payroll_employment_contracts%rowtype;
  chair_id uuid; new_request_id uuid; private_email text; work_email text;
begin
  if not exists (select 1 from public.employees e where e.id = p_actor and e.active is not false
      and (lower(e.role::text) = 'admin' or e.permissions->>'payroll' = 'true')) then
    raise exception 'Přístup k přípravě podpisu byl odepřen.';
  end if;
  select * into d from public.payroll_employee_documents where id = p_document_id for update;
  select * into c from public.payroll_employment_contracts where id = p_contract_id;
  if d.id is null or d.lifecycle_state <> 'prepared' or d.document_type not in ('other','amendment')
    or d.mime_type is distinct from 'application/pdf' or d.storage_bucket <> 'payroll-employee-documents'
    or d.storage_path is distinct from p_source_path or coalesce(p_source_sha256, '') !~ '^[0-9a-f]{64}$'
    or (d.file_sha256 is not null and d.file_sha256 <> p_source_sha256)
    or c.id is null or c.employee_id <> d.employee_id or c.employment_kind <> 'hpp'
    or c.parent_contract_id is null or c.valid_from is distinct from p_effective_from
    or nullif(btrim(p_title),'') is null or nullif(btrim(p_approval_reference),'') is null then
    raise exception 'Dodatek, jeho zdroj nebo datum účinnosti neodpovídají evidovanému HPP.';
  end if;
  if exists (select 1 from public.payroll_signing_requests where document_id = d.id
    and (role_signing or status in ('prepared','sent','opened','signed'))) then raise exception 'Podpisová žádost už existuje.'; end if;
  select a.employee_id into strict chair_id from public.approval_authorities_v71 a
    join public.employees e on e.id = a.employee_id
    where a.authority_role = 'chair' and a.active_to is null and e.active is not false and e.auth_user_id is not null;
  if chair_id = p_director or not exists (
    select 1 from public.approval_authorities_v71 a join public.employees e on e.id = a.employee_id
    where a.employee_id = p_director and a.authority_role = 'director' and a.active_to is null
      and e.active is not false and e.auth_user_id is not null
  ) then raise exception 'Vybraný jednatel nemá aktivní účet ani oprávnění k podpisu.'; end if;
  select lower(btrim(p.personal_email)), lower(btrim(e.email)) into private_email,work_email
    from public.employees e join public.payroll_employee_profiles p on p.employee_id = e.id
    where e.id = d.employee_id and e.active is not false and e.auth_user_id is not null;
  if coalesce(private_email,'') !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
    or private_email = work_email or split_part(private_email,'@',2) = 'olmika.cz' then
    raise exception 'Doplňte soukromou adresu zaměstnance pro doručení vyhotovení.';
  end if;
  update public.payroll_employee_documents set contract_id = c.id, document_type = 'amendment',
    title = btrim(p_title),effective_from = c.valid_from,file_sha256 = p_source_sha256,
    lifecycle_state = 'sent_for_signature',updated_by = p_actor where id = d.id;
  perform set_config('olvend.payroll_role_internal','on',true);
  insert into public.payroll_signing_requests (document_id,employee_id,status,expires_at,sent_at,
    document_regime,delivery_email,delivery_status,role_signing,evidence,updated_by)
  values (d.id,d.employee_id,'sent',now()+interval '14 days',now(),'contract_conclusion',
    private_email,'pending',true,jsonb_build_object('source_sha256',p_source_sha256,'approval_reference',btrim(p_approval_reference)),p_actor)
  returning id into new_request_id;
  insert into public.payroll_signature_steps (request_id,employee_id,signer_role) values
    (new_request_id,d.employee_id,'employee'),(new_request_id,chair_id,'employer_chair'),(new_request_id,p_director,'employer_director');
  return new_request_id;
end $$;

create or replace function public.payroll_accept_role_signature(
  p_step_id uuid,p_actor uuid,p_source_sha256 text,p_png text,p_evidence jsonb
) returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.payroll_signature_steps%rowtype; r public.payroll_signing_requests%rowtype;
begin
  select * into s from public.payroll_signature_steps where id = p_step_id and employee_id = p_actor;
  if s.id is null then raise exception 'Podpisový krok vám nebyl přiřazen.'; end if;
  select * into r from public.payroll_signing_requests where id = s.request_id and role_signing for update;
  select * into s from public.payroll_signature_steps where id = p_step_id;
  if r.id is null or (r.evidence->>'source_sha256') is distinct from p_source_sha256 then
    raise exception 'Kontrolní otisk dokumentu nesouhlasí.';
  end if;
  if s.signed_at is null then
    if r.status not in ('sent','opened') or r.expires_at <= now() or s.opened_at is null then
      raise exception 'Podpis vyžaduje otevření aktuálního dokumentu a platnou žádost.';
    end if;
    if s.signer_role <> 'employee' and not exists (
      select 1 from public.approval_authorities_v71 a where a.employee_id = p_actor and a.active_to is null
        and s.signer_role = 'employer_' || a.authority_role
    ) then raise exception 'Oprávnění jednat za zaměstnavatele již není aktivní.'; end if;
    if coalesce(length(p_png),0) not between 600 and 610000
      or coalesce(p_evidence->>'signature_sha256','') !~ '^[0-9a-f]{64}$' then raise exception 'Chybí platný podpisový záznam.'; end if;
    if exists (select 1 from public.payroll_signature_steps where request_id = r.id and employee_id = p_actor
        and evidence->>'signature_sha256' = p_evidence->>'signature_sha256') then raise exception 'Pro každou roli se podepište znovu.'; end if;
    update public.payroll_signature_steps set signed_at = now(),signature_png = p_png,
      evidence = p_evidence || jsonb_build_object('actor_employee_id',p_actor,'signer_role',s.signer_role,
        'document_sha256',p_source_sha256,'signed_at',now(),'step_id',s.id)
      where id = s.id;
  end if;
  return (select count(*)::int from public.payroll_signature_steps where request_id = r.id and signed_at is not null);
end $$;

create or replace function public.payroll_finalize_role_signing(p_request_id uuid,p_path text,p_sha256 text,p_file_name text)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.payroll_signing_requests%rowtype; d public.payroll_employee_documents%rowtype; evidence_rows jsonb;
begin
  select * into r from public.payroll_signing_requests where id = p_request_id and role_signing for update;
  if r.status = 'signed' then return false; end if;
  if r.id is null or r.status not in ('sent','opened') or coalesce(p_sha256,'') !~ '^[0-9a-f]{64}$'
    or coalesce(p_path,'') <> (r.employee_id::text || '/' || r.id::text || '-signed.pdf') then
    raise exception 'Neplatné dokončení podpisové žádosti.';
  end if;
  select jsonb_agg(evidence order by signer_role) into evidence_rows from public.payroll_signature_steps
    where request_id = r.id and signed_at is not null;
  if coalesce(jsonb_array_length(evidence_rows),0) <> 3 then raise exception 'Chybí podpis v některé z rolí.'; end if;
  select * into d from public.payroll_employee_documents where id = r.document_id for update;
  if d.lifecycle_state <> 'sent_for_signature' or d.file_sha256 is distinct from (r.evidence->>'source_sha256') then
    raise exception 'Podepisovaný dokument byl změněn.';
  end if;
  perform set_config('olvend.payroll_role_internal','on',true);
  update public.payroll_employee_documents set lifecycle_state = 'signed',storage_path = p_path,
    file_name = p_file_name,file_sha256 = p_sha256,signed_at = now(),signed_by_employee_id = r.employee_id,
    signature_method = 'drawn_signature_authenticated_portal',
    signature_evidence = jsonb_build_object('request_id',r.id,'source_path',d.storage_path,
      'source_sha256',d.file_sha256,'signatures',evidence_rows),locked_at = now() where id = d.id;
  update public.payroll_signing_requests set status = 'signed',completed_at = now(),
    evidence = evidence || jsonb_build_object('signatures',evidence_rows) where id = r.id;
  return true;
end $$;

revoke all on function public.payroll_prepare_role_signing(uuid,uuid,uuid,uuid,text,text,date,text,text),
  public.payroll_accept_role_signature(uuid,uuid,text,text,jsonb),public.payroll_finalize_role_signing(uuid,text,text,text)
  from public, anon, authenticated;
grant execute on function public.payroll_prepare_role_signing(uuid,uuid,uuid,uuid,text,text,date,text,text),
  public.payroll_accept_role_signature(uuid,uuid,text,text,jsonb),public.payroll_finalize_role_signing(uuid,text,text,text)
  to service_role;
commit;
