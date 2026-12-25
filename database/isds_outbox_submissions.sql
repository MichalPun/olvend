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
  add column if not exists filing_key text check (filing_key ~ '^[0-9a-f-]{36}:(start|end)$'),
  add column if not exists parent_submission_id uuid references public.isds_outbox_submissions(id);

create unique index if not exists isds_outbox_current_filing_idx
  on public.isds_outbox_submissions(filing_key)
  where filing_key is not null and state in ('sending', 'sent');

create index if not exists isds_outbox_parent_idx
  on public.isds_outbox_submissions(parent_submission_id) where parent_submission_id is not null;

alter table public.isds_outbox_submissions enable row level security;
revoke all on public.isds_outbox_submissions from public, anon, authenticated;
grant select, insert, update on public.isds_outbox_submissions to service_role;

create or replace function public.reserve_isds_regzec_batch(
  p_id uuid, p_employee_id uuid, p_fingerprint text, p_filing_keys text[]
)
returns uuid
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if coalesce(cardinality(p_filing_keys), 0) not between 2 and 50
    or exists (
      select 1 from unnest(p_filing_keys) as item(filing_key)
      where item.filing_key is null or item.filing_key !~ '^[0-9a-f-]{36}:(start|end)$'
    ) then
    raise exception 'Neplatný seznam podání REGZEC.';
  end if;

  insert into public.isds_outbox_submissions(id, employee_id, recipient, fingerprint)
    values (p_id, p_employee_id, '5ffu6xk', p_fingerprint);

  insert into public.isds_outbox_submissions(id, employee_id, recipient, fingerprint, filing_key, parent_submission_id)
    select gen_random_uuid(), p_employee_id, '5ffu6xk', p_fingerprint, item.filing_key, p_id
    from unnest(p_filing_keys) as item(filing_key);
  return p_id;
end;
$$;

revoke all on function public.reserve_isds_regzec_batch(uuid, uuid, text, text[]) from public, anon, authenticated;
grant execute on function public.reserve_isds_regzec_batch(uuid, uuid, text, text[]) to service_role;

commit;
