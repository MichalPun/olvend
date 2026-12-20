begin;

-- The existing mobile finalizer records this method after all three signatures.
alter table public.payroll_employee_documents
  drop constraint if exists payroll_employee_documents_signature_method_check,
  add constraint payroll_employee_documents_signature_method_check
    check (signature_method is null or signature_method in (
      'paper_upload','portal_confirmation','qualified_electronic','external','drawn_signature_authenticated_portal'
    ));

-- Keep the signed approval case intact. Bind each reviewed PDF to its actual
-- appendix and to both versions of the minutes covered by the audit trail.
create table public.payroll_minutes_signature_releases (
  document_id uuid primary key references public.payroll_employee_documents(id) on delete restrict,
  case_id uuid not null references public.approval_cases_v71(id) on delete restrict,
  minutes_sha256 text not null check (minutes_sha256 ~ '^[0-9a-f]{64}$'),
  signed_pdf_sha256 text not null check (signed_pdf_sha256 ~ '^[0-9a-f]{64}$'),
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  appendix text not null check (btrim(appendix) <> ''),
  director_employee_id uuid not null references public.employees(id),
  prerequisite_document_id uuid references public.payroll_minutes_signature_releases(document_id),
  confirmed_by uuid not null references public.employees(id),
  confirmed_at timestamptz not null default now(),
  release_error text,
  unique (case_id, appendix),
  check (prerequisite_document_id is distinct from document_id)
);
alter table public.payroll_minutes_signature_releases enable row level security;
revoke all on public.payroll_minutes_signature_releases from public, anon, authenticated;
grant select on public.payroll_minutes_signature_releases to service_role;

create function public.payroll_is_verified_minutes(p_case_id uuid, p_source_sha256 text, p_signed_sha256 text)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.approval_cases_v71 c
    join public.approval_case_documents_v71 source on source.case_id = c.id and source.document_kind = 'primary'
    join public.approval_case_documents_v71 signed on signed.case_id = c.id and signed.document_kind = 'signed_bundle'
    where c.id = p_case_id and c.state = 'completed' and c.completed_at is not null
      and source.locked_at is not null and signed.locked_at is not null
      and source.mime_type = 'application/pdf' and signed.mime_type = 'application/pdf'
      and source.sha256 = p_source_sha256 and signed.sha256 = p_signed_sha256
      and p_source_sha256 is distinct from p_signed_sha256
      and c.metadata->>'signed_bundle_document_id' = signed.id::text
      and (
        select count(distinct s.assigned_employee_id)
        from public.approval_steps_v71 s
        join public.approval_signature_evidence_v72 evidence on evidence.id = s.signature_evidence_id
        where s.case_id = c.id and s.document_id = source.id and s.step_kind = 'sign' and s.status = 'signed'
          and s.acted_by_employee_id = s.assigned_employee_id and s.acted_at is not null
          and s.document_sha256_at_action = source.sha256 and evidence.document_sha256 = source.sha256
          and evidence.employee_id = s.assigned_employee_id and evidence.step_id = s.id
          and evidence.case_id = c.id and evidence.document_id = source.id
          and evidence.used_at is not null and evidence.revoked_at is null
      ) >= 2
      and not exists (
        select 1 from public.approval_steps_v71 s where s.case_id = c.id
          and (s.step_kind <> 'sign' or s.status <> 'signed' or s.signature_evidence_id is null)
      )
  );
$$;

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
  release public.payroll_minutes_signature_releases%rowtype;
  is_termination boolean;
begin
  if not exists (select 1 from public.employees e where e.id = p_actor and e.active is not false
      and (lower(e.role::text) = 'admin' or e.permissions->>'payroll' = 'true')) then
    raise exception 'Přístup k přípravě podpisu byl odepřen.';
  end if;
  select * into d from public.payroll_employee_documents where id = p_document_id for update;
  select * into c from public.payroll_employment_contracts where id = p_contract_id for share;
  select * into release from public.payroll_minutes_signature_releases where document_id = d.id;
  is_termination := release.document_id is not null and d.document_type = 'termination';
  if d.id is null or d.lifecycle_state <> 'prepared' or d.mime_type is distinct from 'application/pdf'
    or d.storage_bucket <> 'payroll-employee-documents' or d.storage_path is distinct from p_source_path
    or coalesce(p_source_sha256, '') !~ '^[0-9a-f]{64}$' or (d.file_sha256 is not null and d.file_sha256 <> p_source_sha256)
    or c.id is null or c.employee_id <> d.employee_id or
    (case when is_termination then d.effective_to else c.valid_from end) is distinct from p_effective_from
    or nullif(btrim(p_title),'') is null then
    raise exception 'Dokument, jeho zdroj nebo datum účinnosti neodpovídají evidovanému pracovnímu vztahu.';
  end if;
  is_new := c.parent_contract_id is null;
  if release.document_id is not null then
    if release.source_sha256 <> p_source_sha256
      or release.director_employee_id is distinct from p_director
      or release.case_id::text is distinct from p_approval_reference
      or d.contract_id is distinct from c.id
      or not public.payroll_is_verified_minutes(release.case_id, release.minutes_sha256, release.signed_pdf_sha256)
      or not (
        (is_new and d.document_type = 'employment_contract' and c.employment_kind = 'hpp' and d.effective_from = c.valid_from)
        or (is_new and d.document_type = 'dpp' and c.employment_kind = 'dpp' and d.effective_from = c.valid_from)
        or (not is_new and d.document_type = 'amendment' and c.employment_kind = 'hpp' and d.effective_from = c.valid_from)
        or (is_termination and c.employment_kind = 'dpp' and d.effective_to is not null)
      )
    then raise exception 'Smlouva, zástupce nebo otisk neodpovídají schválené příloze zápisu valné hromady.'; end if;
    if release.prerequisite_document_id is not null and not exists (
      select 1 from public.payroll_signing_requests r
      join public.payroll_employee_documents prior on prior.id = r.document_id
      join public.payroll_minutes_signature_releases prior_release on prior_release.document_id = prior.id
      where prior.id = release.prerequisite_document_id and prior.employee_id = d.employee_id
        and prior.document_type = 'termination' and prior.lifecycle_state = 'signed' and r.role_signing
        and r.status = 'signed' and r.completed_at is not null
        and r.evidence->>'approval_case_id' = release.case_id::text
        and r.evidence->>'source_sha256' = prior_release.source_sha256
        and (select count(*) from public.payroll_signature_steps s where s.request_id = r.id and s.signed_at is not null) = 3
    ) then raise exception 'Nejdřív musí být podepsána dohoda o skončení původní DPP ve všech třech rolích.'; end if;
    approval_evidence := jsonb_build_object('approval_case_id',release.case_id,
      'approval_document_sha256',release.minutes_sha256,'signed_minutes_sha256',release.signed_pdf_sha256,
      'approval_appendix',release.appendix,'approval_confirmed_by',release.confirmed_by,
      'approval_confirmed_at',release.confirmed_at);
  elsif is_new then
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
  if (is_new or release.document_id is not null) and d.employee_id = p_director then
    raise exception 'Jako druhého jednatele vyberte jinou osobu než zaměstnance.';
  end if;
  select lower(btrim(p.personal_email)), lower(btrim(e.email)) into private_email,work_email
    from public.employees e join public.payroll_employee_profiles p on p.employee_id = e.id
    where e.id = d.employee_id and e.active is not false and e.auth_user_id is not null;
  if coalesce(private_email,'') !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
    or split_part(private_email,'@',2) = 'olmika.cz'
    or (private_email = work_email and (
      release.document_id is null or split_part(private_email,'@',2) not in
        ('gmail.com','seznam.cz','email.cz','post.cz','outlook.com','hotmail.com','icloud.com','me.com','centrum.cz','volny.cz')
    )) then
    raise exception 'Zkontrolujte aktivní účet a soukromou adresu zaměstnance pro doručení vyhotovení.';
  end if;
  update public.payroll_employee_documents set contract_id = c.id,
    document_type = case when is_new or is_termination then d.document_type else 'amendment' end,
    title = case when release.document_id is not null then d.title else btrim(p_title) end,
    effective_from = case when is_termination then d.effective_from else c.valid_from end,
    file_sha256 = p_source_sha256,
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

create or replace function public.guard_payroll_new_contract_signature_request()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not new.role_signing and new.status in ('prepared','sent','opened') and (
    exists (select 1 from public.payroll_minutes_signature_releases release where release.document_id = new.document_id)
    or exists (
      select 1 from public.payroll_employee_documents d where d.id = new.document_id
        and d.document_type in ('employment_contract','dpp')
        and public.payroll_board_member_has_signing_authority(d.employee_id)
    )
  ) then raise exception 'Dokument předejte přes tři podpisové role po schválení valnou hromadou.'; end if;
  return new;
end $$;

create function public.payroll_release_next_minutes_document()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare next_release record;
begin
  if new.status <> 'signed' or old.status = 'signed' or not new.role_signing then return new; end if;
  for next_release in
    select release.*, d.contract_id, d.storage_path, d.effective_from, d.title
    from public.payroll_minutes_signature_releases release
    join public.payroll_employee_documents d on d.id = release.document_id
    where release.prerequisite_document_id = new.document_id and d.lifecycle_state = 'prepared'
  loop
    begin
      perform public.payroll_prepare_role_signing(
        next_release.document_id, next_release.contract_id, next_release.confirmed_by,
        next_release.director_employee_id, next_release.storage_path, next_release.source_sha256,
        next_release.effective_from, next_release.title, next_release.case_id::text);
      update public.payroll_minutes_signature_releases set release_error = null where document_id = next_release.document_id;
    exception when others then
      -- A failure to start the next agreement must not unwind the signed agreement.
      update public.payroll_minutes_signature_releases
      set release_error = sqlstate || ': ' || sqlerrm where document_id = next_release.document_id;
    end;
  end loop;
  return new;
end $$;

create trigger payroll_release_next_minutes_document
after update of status on public.payroll_signing_requests
for each row execute function public.payroll_release_next_minutes_document();

revoke all on function public.payroll_is_verified_minutes(uuid,text,text),
  public.payroll_release_next_minutes_document() from public, anon, authenticated;
grant execute on function public.payroll_is_verified_minutes(uuid,text,text) to service_role;

commit;
