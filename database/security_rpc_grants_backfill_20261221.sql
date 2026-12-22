-- Restore the public RPC allowlist without removing existing application access.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';

do $$
declare
  target record;
  repaired integer := 0;
begin
  for target in
    select p.oid::regprocedure as signature,
      has_function_privilege('authenticated', p.oid, 'execute') as authenticated_allowed,
      has_function_privilege('service_role', p.oid, 'execute') as service_allowed
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f'
      and has_function_privilege('anon', p.oid, 'execute')
      and p.oid not in (
        'public.get_public_machine_by_qr(text)'::regprocedure,
        'public.submit_public_service_request(text,text,text,text)'::regprocedure,
        'public.security_check_request()'::regprocedure
      )
    order by p.oid
  loop
    -- Some existing roles receive execute only through the default PUBLIC grant.
    if target.authenticated_allowed then
      execute format('grant execute on function %s to authenticated', target.signature);
    end if;
    if target.service_allowed then
      execute format('grant execute on function %s to service_role', target.signature);
    end if;
    execute format('revoke execute on function %s from anon, public', target.signature);
    if has_function_privilege('anon', target.signature, 'execute') then
      raise exception 'An inherited anonymous grant still applies to %', target.signature;
    end if;
    repaired := repaired + 1;
  end loop;
  raise notice 'Restored anonymous RPC allowlist for % functions', repaired;
end
$$;

commit;
