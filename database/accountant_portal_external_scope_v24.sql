begin;

-- Externí účetní není zaměstnanec. Její explicitní záznam v portálu proto
-- vyhodnotíme dříve než interní zaměstnaneckou roli. Tím se neoslabují
-- oprávnění: bez aktivního finance_portal_users záznamu se nikam nedostane.
create or replace function public.finance_portal_scope_v1()
returns text
language sql
stable
security definer
set search_path=public,pg_temp
as $$
  select case
    when exists (
      select 1
      from public.finance_portal_users p
      where p.auth_user_id=auth.uid()
        and p.active
        and (p.access_from is null or p.access_from<=current_date)
        and (p.access_until is null or p.access_until>=current_date)
    ) then 'accountant'
    when public.finance_can_manage_v1() then 'internal'
    else null
  end;
$$;

revoke all on function public.finance_portal_scope_v1() from public,anon;
grant execute on function public.finance_portal_scope_v1() to authenticated,service_role;

comment on function public.finance_portal_scope_v1() is
  'Vrací accountant pro aktivní externí portálový účet a internal pro oprávněného zaměstnance.';

commit;
