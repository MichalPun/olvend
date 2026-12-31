begin;

alter table public.isds_outbox_submissions
  add column if not exists cssz_result text check (cssz_result in ('accepted','rejected')),
  add column if not exists cssz_protocol_message_id text check (cssz_protocol_message_id ~ '^[0-9]{1,22}$');

create unique index if not exists isds_outbox_unresolved_filing_idx
  on public.isds_outbox_submissions(filing_key)
  where filing_key is not null and state in ('sending','sent') and cssz_result is distinct from 'rejected';

drop index if exists public.isds_outbox_current_filing_idx;

create or replace function public.payroll_regzec_status()
returns table (contract_id uuid, action text, state text, message_id text)
language sql stable security definer set search_path = public, pg_temp
as $$
  select distinct on (s.filing_key)
    split_part(s.filing_key, ':', 1)::uuid, split_part(s.filing_key, ':', 2),
    case when s.cssz_result='rejected' then 'cssz_rejected'
         when s.cssz_result='accepted' then 'cssz_accepted'
         else s.state end,
    s.message_id
  from public.isds_outbox_submissions s
  where s.recipient='5ffu6xk' and s.filing_key is not null
    and (select public.security_active_employee()) and (select public.has_payroll_card_access())
  order by s.filing_key,
    (s.state in ('sending','sent') and s.cssz_result is distinct from 'rejected') desc,
    s.created_at desc, s.id desc;
$$;

revoke all on function public.payroll_regzec_status() from public, anon, authenticated;
grant execute on function public.payroll_regzec_status() to authenticated;

commit;
