begin;

create or replace function public.payroll_regzec_status()
returns table (contract_id uuid, action text, state text, message_id text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select distinct on (s.filing_key)
    split_part(s.filing_key, ':', 1)::uuid, split_part(s.filing_key, ':', 2), s.state, s.message_id
  from public.isds_outbox_submissions s
  where s.recipient = '5ffu6xk' and s.filing_key is not null
    and (select public.security_active_employee()) and (select public.has_payroll_card_access())
  order by s.filing_key, (s.state in ('sending', 'sent')) desc, s.created_at desc, s.id desc;
$$;

revoke all on function public.payroll_regzec_status() from public, anon, authenticated;
grant execute on function public.payroll_regzec_status() to authenticated;

commit;
