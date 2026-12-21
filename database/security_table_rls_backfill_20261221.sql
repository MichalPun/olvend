-- Restore the existing active-employee boundary on tables added since the audit.
-- Retain all grants, permissive policies and service-role access.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '30s';

do $$
declare
  target record;
  authenticated_role oid := 'authenticated'::regrole;
  enabled_count integer := 0;
  policy_count integer := 0;
begin
  if not exists (select 1 from pg_roles where rolname = 'service_role' and rolbypassrls) then
    raise exception 'Expected service_role to retain its existing RLS bypass';
  end if;

  for target in
    select c.oid, c.relname, c.relrowsecurity,
      p.oid is not null as has_gate
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    left join pg_policy p on p.polrelid = c.oid and p.polname = 'security_active_employee_gate'
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and (not c.relrowsecurity or p.oid is null)
    order by c.oid
  loop
    if not target.relrowsecurity then
      if has_table_privilege(authenticated_role, target.oid, 'select,insert,update,delete')
        or has_any_column_privilege(authenticated_role, target.oid, 'select,insert,update,references') then
        raise exception 'RLS on % would change an existing application grant; review it separately', target.relname;
      end if;
      execute format('alter table public.%I enable row level security', target.relname);
      enabled_count := enabled_count + 1;
    end if;
    if not target.has_gate then
      execute format(
        'create policy security_active_employee_gate on public.%I as restrictive for all to authenticated
         using ((select public.security_active_employee()))
         with check ((select public.security_active_employee()))',
        target.relname
      );
      policy_count := policy_count + 1;
    end if;
  end loop;

  if exists (
    select 1
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and (not c.relrowsecurity or not exists (
        select 1 from pg_policy p
        where p.polrelid = c.oid and p.polname = 'security_active_employee_gate'
          and not p.polpermissive and p.polcmd = '*' and authenticated_role = any(p.polroles)
          and pg_get_expr(p.polqual, c.oid) like '%security_active_employee()%'
          and pg_get_expr(p.polwithcheck, c.oid) like '%security_active_employee()%'
      ))
  ) then
    raise exception 'Some public tables still lack the active-employee boundary';
  end if;

  raise notice 'Enabled RLS on % tables and restored % active-employee policies', enabled_count, policy_count;
end
$$;

commit;
