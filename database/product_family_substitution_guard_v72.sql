-- Jediný zdroj pravdy pro uzavřené náhradové skupiny RawBar a FRUC Ice Tea.
-- Zabraňuje tomu, aby import, změna plánogramu nebo ruční editace znovu
-- nastavily exact / cizí rodinu / neúplný seznam schválených variant.

begin;

create or replace function public.canonical_family_substitution_list_v72(p_group text)
returns text
language sql
immutable
as $$
  select case lower(trim(coalesce(p_group,'')))
    when 'rawbar' then 'SKU SOCO-RAWBAR-APPLE, SKU SOCO-RAWBAR-CRANBERRY, SKU SOCO-RAWBAR-PEANUTS'
    when 'fruc_ice_tea' then 'SKU 0024, SKU 0025'
    else null
  end
$$;

create or replace function public.enforce_family_substitution_guard_v72()
returns trigger
language plpgsql
security invoker
set search_path=public
as $$
declare
  v_anchor_sku text := upper(coalesce(nullif(new.primary_product_sku,''),new.product_sku,''));
begin
  if not coalesce(new.active,true) then
    return new;
  end if;

  if v_anchor_sku like 'SOCO-RAWBAR-%' then
    new.product_family := 'RawBar';
    new.substitution_policy := 'same_family';
    new.allowed_substitutes := public.canonical_family_substitution_list_v72('rawbar');
  elsif v_anchor_sku in ('0024','0025') then
    new.product_family := 'FRUC Ice Tea';
    new.substitution_policy := 'approved_list';
    new.allowed_substitutes := public.canonical_family_substitution_list_v72('fruc_ice_tea');
  end if;

  return new;
end
$$;

drop trigger if exists machine_planogram_family_substitution_guard_v72 on public.machine_planogram_slots;
create trigger machine_planogram_family_substitution_guard_v72
before insert or update
on public.machine_planogram_slots
for each row
execute function public.enforce_family_substitution_guard_v72();

update public.machine_planogram_slots
set product_family='RawBar',
    substitution_policy='same_family',
    allowed_substitutes=public.canonical_family_substitution_list_v72('rawbar'),
    updated_at=now()
where active
  and upper(coalesce(nullif(primary_product_sku,''),product_sku,'')) like 'SOCO-RAWBAR-%'
  and (
    product_family is distinct from 'RawBar'
    or substitution_policy is distinct from 'same_family'
    or allowed_substitutes is distinct from public.canonical_family_substitution_list_v72('rawbar')
  );

update public.machine_planogram_slots
set product_family='FRUC Ice Tea',
    substitution_policy='approved_list',
    allowed_substitutes=public.canonical_family_substitution_list_v72('fruc_ice_tea'),
    updated_at=now()
where active
  and upper(coalesce(nullif(primary_product_sku,''),product_sku,'')) in ('0024','0025')
  and (
    product_family is distinct from 'FRUC Ice Tea'
    or substitution_policy is distinct from 'approved_list'
    or allowed_substitutes is distinct from public.canonical_family_substitution_list_v72('fruc_ice_tea')
  );

do $verify$
begin
  if exists (
    select 1 from public.machine_planogram_slots
    where active
      and upper(coalesce(nullif(primary_product_sku,''),product_sku,'')) like 'SOCO-RAWBAR-%'
      and (
        product_family is distinct from 'RawBar'
        or substitution_policy is distinct from 'same_family'
        or allowed_substitutes is distinct from public.canonical_family_substitution_list_v72('rawbar')
      )
  ) then
    raise exception 'RawBar pozice nejsou po v72 sjednocené.';
  end if;

  if exists (
    select 1 from public.machine_planogram_slots
    where active
      and upper(coalesce(nullif(primary_product_sku,''),product_sku,'')) in ('0024','0025')
      and (
        product_family is distinct from 'FRUC Ice Tea'
        or substitution_policy is distinct from 'approved_list'
        or allowed_substitutes is distinct from public.canonical_family_substitution_list_v72('fruc_ice_tea')
      )
  ) then
    raise exception 'FRUC Ice Tea pozice nejsou po v72 sjednocené.';
  end if;
end
$verify$;

commit;

select jsonb_build_object(
  'rawbar_slots',(select count(*) from public.machine_planogram_slots where active and upper(coalesce(nullif(primary_product_sku,''),product_sku,'')) like 'SOCO-RAWBAR-%'),
  'fruc_ice_tea_slots',(select count(*) from public.machine_planogram_slots where active and upper(coalesce(nullif(primary_product_sku,''),product_sku,'')) in ('0024','0025')),
  'rawbar_rule',public.canonical_family_substitution_list_v72('rawbar'),
  'fruc_ice_tea_rule',public.canonical_family_substitution_list_v72('fruc_ice_tea')
) as verification;
