-- OLVEND: handwritten signature evidence for approval cases.
-- A drawn signature is an additional evidence layer; every signature remains bound
-- to the authenticated employee and the exact SHA-256 of the source document.
begin;

create table if not exists public.approval_signature_evidence_v72 (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.approval_cases_v71(id) on delete cascade,
  step_id uuid not null references public.approval_steps_v71(id) on delete cascade,
  document_id uuid not null references public.approval_case_documents_v71(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete restrict,
  auth_user_id uuid not null,
  typed_name text not null,
  consent_text text not null,
  consent_version text not null default 'approval-signature-v72',
  document_sha256 text not null check (length(document_sha256)=64),
  signature_storage_path text not null unique,
  signature_sha256 text not null check (length(signature_sha256)=64),
  signer_ip inet,
  signer_user_agent text,
  device_info jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  used_at timestamptz,
  revoked_at timestamptz,
  check (length(btrim(typed_name)) >= 5),
  check (length(btrim(consent_text)) >= 20)
);

alter table public.approval_steps_v71
  add column if not exists signature_evidence_id uuid
    references public.approval_signature_evidence_v72(id) on delete restrict;

create index if not exists approval_signature_evidence_v72_case_idx
  on public.approval_signature_evidence_v72(case_id,created_at desc);
create index if not exists approval_signature_evidence_v72_step_idx
  on public.approval_signature_evidence_v72(step_id,created_at desc);

create or replace function public.require_signature_evidence_v72()
returns trigger
language plpgsql
security definer
set search_path=public
as $$
begin
  if old.status='pending' and new.status='signed' and new.signature_evidence_id is null then
    raise exception 'Podpis vyzaduje rucni podpis a dukazni zaznam v mobilni aplikaci.';
  end if;
  return new;
end $$;

drop trigger if exists require_signature_evidence_v72 on public.approval_steps_v71;
create trigger require_signature_evidence_v72
before update of status on public.approval_steps_v71
for each row execute function public.require_signature_evidence_v72();

create or replace function public.act_signature_step_v72(
  p_step_id uuid,
  p_evidence_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path=public
as $$
declare
  v_employee uuid:=public.current_employee_id();
  v_step public.approval_steps_v71%rowtype;
  v_evidence public.approval_signature_evidence_v72%rowtype;
  v_hash text;
  v_next_state text;
begin
  perform public.security_assert_active_employee();
  select * into v_step from public.approval_steps_v71 where id=p_step_id for update;
  if not found then raise exception 'Podpisovy krok nebyl nalezen.'; end if;
  if v_step.assigned_employee_id<>v_employee then
    raise exception 'Tento podpisovy krok patri jine osobe.' using errcode='42501';
  end if;
  if v_step.status<>'pending' then raise exception 'Podpisovy krok uz byl dokoncen.'; end if;

  select * into v_evidence
  from public.approval_signature_evidence_v72
  where id=p_evidence_id
  for update;
  if not found then raise exception 'Dukazni zaznam podpisu nebyl nalezen.'; end if;
  if v_evidence.step_id<>v_step.id
     or v_evidence.case_id<>v_step.case_id
     or v_evidence.document_id<>v_step.document_id
     or v_evidence.employee_id<>v_employee
     or v_evidence.auth_user_id<>auth.uid() then
    raise exception 'Dukazni zaznam nepatri tomuto podpisu.' using errcode='42501';
  end if;
  if v_evidence.used_at is not null or v_evidence.revoked_at is not null then
    raise exception 'Dukazni zaznam uz byl pouzit nebo zneplatnen.';
  end if;
  if now()-v_evidence.created_at>interval '10 minutes' then
    raise exception 'Pripraveny podpis vyprsel. Podepiste se znovu.';
  end if;

  select sha256 into v_hash
  from public.approval_case_documents_v71
  where id=v_step.document_id and document_kind='primary';
  if v_hash is null or v_hash<>v_evidence.document_sha256 then
    raise exception 'Dokument se od pripravy podpisu zmenil.';
  end if;
  if exists(
    select 1 from public.approval_steps_v71 s
    where s.case_id=v_step.case_id and s.sequence_no<v_step.sequence_no
      and s.status not in ('signed','approved')
  ) then raise exception 'Predchozi schvalovaci stupen jeste neni dokoncen.'; end if;

  update public.approval_signature_evidence_v72
  set used_at=now()
  where id=v_evidence.id;

  update public.approval_steps_v71 set
    status='signed',
    acted_by_employee_id=v_employee,
    acted_at=now(),
    document_sha256_at_action=v_hash,
    signature_method='drawn_signature_authenticated_olvend',
    signature_evidence_id=v_evidence.id,
    note='Rucni podpis v mobilni aplikaci: ' || v_evidence.typed_name
  where id=v_step.id;

  insert into public.approval_events_v71(
    case_id,step_id,event_type,actor_employee_id,document_sha256,note,metadata
  ) values (
    v_step.case_id,v_step.id,'document_signed',v_employee,v_hash,
    'Dokument byl podepsan rucnim podpisem v mobilni aplikaci.',
    jsonb_build_object(
      'signature_evidence_id',v_evidence.id,
      'signature_sha256',v_evidence.signature_sha256,
      'consent_version',v_evidence.consent_version,
      'signature_method','drawn_signature_authenticated_olvend'
    )
  );

  if not exists(
    select 1 from public.approval_steps_v71
    where case_id=v_step.case_id and status='pending'
  ) then
    update public.approval_cases_v71
    set state='completed',completed_at=now(),updated_at=now()
    where id=v_step.case_id;
    insert into public.approval_events_v71(
      case_id,event_type,actor_employee_id,document_sha256,note
    ) values (
      v_step.case_id,'case_completed',v_employee,v_hash,
      'Vsechny pozadovane rucni podpisy byly dokonceny.'
    );
    v_next_state:='completed';
  else
    update public.approval_cases_v71 set updated_at=now() where id=v_step.case_id;
    v_next_state:='waiting_signature';
  end if;

  return jsonb_build_object(
    'case_id',v_step.case_id,
    'state',v_next_state,
    'document_sha256',v_hash,
    'signature_evidence_id',v_evidence.id
  );
end $$;

alter table public.approval_signature_evidence_v72 enable row level security;
drop policy if exists approval_signature_evidence_v72_read on public.approval_signature_evidence_v72;
create policy approval_signature_evidence_v72_read
on public.approval_signature_evidence_v72 for select to authenticated
using(public.approval_can_read_case_v71(case_id));

revoke all on public.approval_signature_evidence_v72 from anon;
grant select on public.approval_signature_evidence_v72 to authenticated;
revoke all on function public.act_signature_step_v72(uuid,uuid) from public,anon;
grant execute on function public.act_signature_step_v72(uuid,uuid) to authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('approval-signatures','approval-signatures',false,524288,array['image/png'])
on conflict(id) do update set
  public=false,
  file_size_limit=excluded.file_size_limit,
  allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists approval_signatures_storage_select_v72 on storage.objects;
create policy approval_signatures_storage_select_v72
on storage.objects for select to authenticated
using(
  bucket_id='approval-signatures' and exists(
    select 1 from public.approval_signature_evidence_v72 e
    where e.signature_storage_path=name and public.approval_can_read_case_v71(e.case_id)
  )
);

commit;
