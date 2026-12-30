begin;

-- Keep the status server-only. One notice per employment contract, even when
-- two requests generate the same PDFs at the same time.
create table public.employee_hiring_review_notices (
  contract_id uuid primary key references public.payroll_employment_contracts(id) on delete cascade,
  invitation_id uuid not null references public.employee_hiring_invites(id) on delete cascade,
  claim_id uuid,
  lease_until timestamptz,
  sent_at timestamptz,
  provider_id text,
  last_error text
);

alter table public.employee_hiring_review_notices enable row level security;
revoke all on public.employee_hiring_review_notices from public, anon, authenticated;
grant select, update on public.employee_hiring_review_notices to service_role;

create function public.employee_hiring_claim_review_notice(
  p_contract_id uuid, p_agreement_id uuid, p_information_id uuid, p_claim_id uuid
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare recipient record;
declare claimed_contract uuid;
begin
  select i.id as invitation_id, c.employee_id, c.employment_kind,
         e.name, e.surname, u.email
    into recipient
  from public.payroll_employment_contracts c
  join public.employees e on e.id = c.employee_id and e.active is true
  join public.employee_hiring_invites i on i.employee_id = e.id and i.cancelled_at is null
  join auth.users u on u.id = i.owner_auth_id
    and nullif(u.email, '') is not null and u.email_confirmed_at is not null
    and (u.banned_until is null or u.banned_until <= now())
  join public.employees reviewer on reviewer.auth_user_id = u.id and reviewer.active is true
    and (lower(reviewer.role) = 'admin' or reviewer.permissions->>'payroll' = 'true')
  join public.payroll_employee_documents agreement on agreement.id = p_agreement_id
    and agreement.contract_id = c.id and agreement.employee_id = e.id
    and agreement.template_code = 'olmika_contract_v1'
    and agreement.lifecycle_state in ('draft', 'prepared') and agreement.storage_path is not null
  join public.payroll_employee_documents information on information.id = p_information_id
    and information.contract_id = c.id and information.employee_id = e.id
    and information.template_code = 'olmika_employment_info_v1'
    and information.lifecycle_state in ('draft', 'prepared') and information.storage_path is not null
  where c.id = p_contract_id and p_claim_id is not null and i.submitted_at is not null
    and c.employment_kind in ('hpp', 'dpp') and c.current_version
    and c.record_state in ('draft', 'locked') and c.signed_on is null and c.status <> 'ended'
    and (agreement.lifecycle_state = 'draft' or information.lifecycle_state = 'draft')
    and agreement.generated_data->>'source_fingerprint' =
      public.payroll_contract_draft_fingerprint(public.payroll_contract_draft_source(c.id))
    and information.generated_data->>'source_fingerprint' =
      public.payroll_contract_draft_fingerprint(public.payroll_employment_information_source(c.id));

  if not found then return null; end if;

  insert into public.employee_hiring_review_notices(contract_id, invitation_id, claim_id, lease_until)
  values (p_contract_id, recipient.invitation_id, p_claim_id, now() + interval '2 minutes')
  on conflict (contract_id) do update
    set claim_id = excluded.claim_id, lease_until = excluded.lease_until, last_error = null
    where employee_hiring_review_notices.sent_at is null
      and (employee_hiring_review_notices.lease_until is null or employee_hiring_review_notices.lease_until <= now())
  returning contract_id into claimed_contract;

  if claimed_contract is null then return null; end if;
  return to_jsonb(recipient) - 'invitation_id';
end $$;

revoke all on function public.employee_hiring_claim_review_notice(uuid,uuid,uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.employee_hiring_claim_review_notice(uuid,uuid,uuid,uuid) to service_role;

notify pgrst, 'reload schema';
commit;
