-- OLVEND electronic employment signing v24
-- Separates electronic contract conclusion under section 21 of the Labour Code
-- from documents that require the stricter delivery regime under sections 334–335.

begin;

alter table public.payroll_signing_requests
  add column if not exists document_regime text not null default 'other',
  add column if not exists delivery_email text,
  add column if not exists employer_signer_employee_id uuid references public.employees(id) on delete set null,
  add column if not exists employer_signer_name text,
  add column if not exists employer_signed_at timestamptz,
  add column if not exists employer_signature_evidence jsonb not null default '{}'::jsonb,
  add column if not exists delivery_status text not null default 'not_required',
  add column if not exists delivered_at timestamptz,
  add column if not exists delivery_provider_id text,
  add column if not exists withdrawal_deadline timestamptz,
  add column if not exists legal_notice text;

alter table public.payroll_signing_requests
  drop constraint if exists payroll_signing_requests_document_regime_check,
  add constraint payroll_signing_requests_document_regime_check
    check (document_regime in ('contract_conclusion','tax_declaration','restricted_delivery','other')),
  drop constraint if exists payroll_signing_requests_delivery_status_check,
  add constraint payroll_signing_requests_delivery_status_check
    check (delivery_status in ('not_required','pending','sent','failed'));

create index if not exists payroll_signing_requests_employee_status_idx
  on public.payroll_signing_requests(employee_id, status, created_at desc);

comment on column public.payroll_signing_requests.delivery_email is
  'Snapshot of the employee personal electronic address communicated for delivery under Labour Code section 21.';
comment on column public.payroll_signing_requests.employer_signature_evidence is
  'Audit evidence of the authenticated employer representative who approved the exact document version.';

commit;
