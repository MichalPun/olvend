-- Jedinečný pokus o odeslání z firemní datové schránky.
-- Záznam neuchovává obálku, text zprávy ani přílohy.
begin;

create table if not exists public.isds_outbox_submissions (
  id uuid primary key,
  employee_id uuid not null references public.employees(id),
  recipient text not null check (recipient ~ '^[a-z0-9]{7}$'),
  fingerprint text not null check (fingerprint ~ '^[a-f0-9]{64}$'),
  state text not null default 'sending' check (state in ('sending', 'sent', 'rejected')),
  message_id text check (message_id ~ '^[0-9]{1,22}$'),
  created_at timestamptz not null default now(),
  check ((state = 'sent') = (message_id is not null))
);

alter table public.isds_outbox_submissions
  add column if not exists filing_key text check (filing_key ~ '^[0-9a-f-]{36}:(start|end)$');

create unique index if not exists isds_outbox_current_filing_idx
  on public.isds_outbox_submissions(filing_key)
  where filing_key is not null and state in ('sending', 'sent');

alter table public.isds_outbox_submissions enable row level security;
revoke all on public.isds_outbox_submissions from public, anon, authenticated;
grant select, insert, update on public.isds_outbox_submissions to service_role;

commit;
