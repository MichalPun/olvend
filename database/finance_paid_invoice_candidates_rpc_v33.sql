begin;

create or replace function public.finance_paid_invoice_reconciliation_candidates_v4()
returns setof public.finance_paid_invoice_reconciliation_candidates_v3
language plpgsql
stable
security definer
set search_path = public, pg_temp
set statement_timeout = '5s'
as $$
begin
  if session_user not in ('postgres', 'supabase_admin', 'service_role')
     and not public.finance_can_manage_v1() then
    raise exception 'Přístup odepřen.' using errcode = '42501';
  end if;

  return query
  select candidate.*
  from public.finance_paid_invoice_reconciliation_candidates_v3 candidate
  order by candidate.confidence desc;
end;
$$;

revoke all on function public.finance_paid_invoice_reconciliation_candidates_v4() from public, anon;
grant execute on function public.finance_paid_invoice_reconciliation_candidates_v4() to authenticated, service_role;

comment on function public.finance_paid_invoice_reconciliation_candidates_v4() is
  'Vrací návrhy pro spárování již uhrazených Money faktur. Oprávnění ověří jednou a vlastní kandidátní dotaz provede pod vlastníkem funkce, aby RLS kontrola neběžela pro každou kombinaci platby a faktury.';

notify pgrst, 'reload schema';

commit;
