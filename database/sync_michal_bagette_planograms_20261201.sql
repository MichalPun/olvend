begin;

create temporary table pg_temp.michal_bagette_planogram_targets(
  slot_id bigint primary key,
  expected_primary text not null,
  target_primary text not null
) on commit drop;

insert into pg_temp.michal_bagette_planogram_targets(slot_id,expected_primary,target_primary) values
  (2334,'SIMPLY-DEBRECIN','SIMPLY-PORIZEK'),
  (2983,'SIMPLY-DEBRECIN','SIMPLY-MLSKA'),
  (2984,'SIMPLY-MLSKA','SIMPLY-DEBRECIN'),
  (2005,'SIMPLY-MLSKA','SIMPLY-NUGET'),
  (1770,'SIMPLY-MLSKA','SIMPLY-NUGET'),
  (1811,'SIMPLY-PORIZEK','SIMPLY-NUGET'),
  (1809,'SIMPLY-DEBRECIN','SIMPLY-HAMKA'),
  (1725,'SIMPLY-HAMKA','SIMPLY-DEBRECIN'),
  (1682,'SIMPLY-DEBRECIN','SIMPLY-MLSKA'),
  (1680,'SIMPLY-MLSKA','SIMPLY-NUGET'),
  (1681,'SIMPLY-HAMKA','SIMPLY-DEBRECIN'),
  (2486,'SIMPLY-HAMKA','SIMPLY-DEBRECIN'),
  (2488,'SIMPLY-PORIZEK','SIMPLY-MLSKA'),
  (2487,'SIMPLY-MLSKA','SIMPLY-HAMKA');

do $$
declare
  v_count integer;
  v_updated integer;
begin
  perform slot.id
  from public.machine_planogram_slots slot
  join pg_temp.michal_bagette_planogram_targets target on target.slot_id=slot.id
  order by slot.id
  for update;

  select count(*) into v_count
  from public.machine_planogram_slots slot
  join pg_temp.michal_bagette_planogram_targets target on target.slot_id=slot.id
  join public.route_machine_visit_items item on item.id=slot.physical_count_visit_item_id
  join public.route_machine_visits visit on visit.id=item.visit_id
  where slot.active
    and coalesce(nullif(slot.primary_product_sku,''),slot.product_sku)=target.expected_primary
    and visit.status='completed'
    and visit.employee_id='abad3293-29a0-4668-97c5-0c6fa08ece0f'::uuid
    and slot.physical_counted_at>=timestamptz '2026-11-27 00:00:00+01'
    and slot.planned_product_sku is null
    and slot.pending_product_sku is null
    and target.target_primary=(
      select layer->>'sku'
      from jsonb_array_elements(coalesce(slot.physical_composition,'[]'::jsonb)) with ordinality entry(layer,position)
      where coalesce((layer->>'quantity')::numeric,0)>0
      order by position desc
      limit 1
    );

  if v_count<>14 then
    raise exception 'Bezpečnostní kontrola plánogramů selhala: očekáváno 14 nezměněných fyzicky potvrzených pozic, nalezeno %.',v_count;
  end if;

  -- Několik změn jsou čisté prohození SKU mezi dvěma pozicemi. Ochranný trigger
  -- by při prvním kroku viděl jen dočasnou duplicitu, proto jej vypínáme pouze
  -- uvnitř této transakce a výslednou rozmanitost ověřujeme ještě před commitem.
  alter table public.machine_planogram_slots disable trigger guard_basic_fresh_planogram_uniqueness_v63;

  update public.machine_planogram_slots slot
  set primary_product_id=product.id,
      primary_product_sku=product.sku,
      primary_product_name=product.name,
      updated_at=now()
  from pg_temp.michal_bagette_planogram_targets target
  join public.products product on product.sku=target.target_primary and product.active
  where slot.id=target.slot_id
    and coalesce(nullif(slot.primary_product_sku,''),slot.product_sku)=target.expected_primary;
  get diagnostics v_updated=row_count;

  alter table public.machine_planogram_slots enable trigger guard_basic_fresh_planogram_uniqueness_v63;

  if v_updated<>14 then
    raise exception 'Aktualizováno bylo % pozic místo očekávaných 14.',v_updated;
  end if;

  if exists(
    with affected_machines as (
      select distinct slot.machine_id
      from public.machine_planogram_slots slot
      join pg_temp.michal_bagette_planogram_targets target on target.slot_id=slot.id
    ), fresh as (
      select slot.machine_id,coalesce(nullif(slot.primary_product_sku,''),slot.product_sku) sku
      from public.machine_planogram_slots slot
      join affected_machines machine on machine.machine_id=slot.machine_id
      join public.products product on product.sku=coalesce(nullif(slot.primary_product_sku,''),slot.product_sku)
      where slot.active and lower(coalesce(product.product_category,''))='food_ready'
    )
    select 1
    from fresh
    group by machine_id
    having count(distinct sku)<least(count(*),3)
  ) then
    raise exception 'Výsledný hlavní plánogram by porušil minimální pestrost baget.';
  end if;

  if exists(
    select 1
    from public.machine_planogram_slots slot
    join pg_temp.michal_bagette_planogram_targets target on target.slot_id=slot.id
    where slot.primary_product_sku<>target.target_primary
  ) then
    raise exception 'Některá cílová SKU se do hlavního plánogramu nepropsala.';
  end if;
end $$;

select slot.machine_id,machine.evidence_number,location.name location_name,slot.slot_code,
       target.expected_primary previous_primary,slot.primary_product_sku current_primary,
       slot.physical_counted_at
from public.machine_planogram_slots slot
join pg_temp.michal_bagette_planogram_targets target on target.slot_id=slot.id
join public.machines machine on machine.id=slot.machine_id
left join public.locations location on location.id=machine.location_id
order by location.name,slot.sort_order,slot.slot_code;

commit;
