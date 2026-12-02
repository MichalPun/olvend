-- Jednorázová oprava prokazatelných rozdílů mezi hlavním plánogramem a
-- fyzickými vrstvami. Hlavní FRUC zůstává Broskev; opravuje se pouze skutečný
-- obsah pružiny. U dvou bagetových pozic se dokončuje schválené rozložení,
-- které předchozí synchronizace 1. 12. nezahrnula.
begin;

do $$
declare
  v_fruc_slot_id bigint;
  v_fruc_visit_id bigint;
  v_count integer;
begin
  select slot.id into v_fruc_slot_id
  from public.machine_planogram_slots slot
  join public.machines machine on machine.id=slot.machine_id
  where machine.evidence_number='99' and slot.slot_code='54' and slot.active
  for update;

  if v_fruc_slot_id is null then
    raise exception 'EV99 pozice 54 nebyla nalezena.';
  end if;

  if not exists(
    select 1 from public.machine_planogram_slots
    where id=v_fruc_slot_id
      and primary_product_sku='0025'
      and current_units=6
  ) then
    raise exception 'EV99/54 se od auditu změnila; oprava byla bezpečně zastavena.';
  end if;

  select item.visit_id into v_fruc_visit_id
  from public.route_machine_visit_items item
  where item.id=60340
    and item.planogram_slot_id=v_fruc_slot_id
    and item.actual_product_sku='0024'
    and item.final_quantity=6;

  if v_fruc_visit_id is null then
    raise exception 'Potvrzení EV99/54 #60340 už neodpovídá auditu.';
  end if;

  if not public.sync_food_visit_item_layers_v68(60340) then
    raise exception 'Fyzické vrstvy EV99/54 se nepodařilo bezpečně synchronizovat.';
  end if;

  -- Jediná pozice v celé aktivní potravinové síti, kde k 2. 12. neseděl
  -- ani součet vrstev: opravená návštěva potvrzuje 5 ks Mlska, vrstva měla 4.
  if not public.sync_food_visit_item_layers_v68(60231) then
    raise exception 'Fyzické vrstvy EV84/25 se nepodařilo bezpečně synchronizovat.';
  end if;

  -- EV90/43: při posledních návštěvách je cílovým druhem Debrecín.
  update public.machine_planogram_slots slot
  set primary_product_id=product.id,
      primary_product_sku=product.sku,
      primary_product_name=product.name,
      updated_at=now()
  from public.products product
  where slot.id=1853
    and slot.primary_product_sku='SIMPLY-MLSKA'
    and product.sku='SIMPLY-DEBRECIN'
    and product.active;
  get diagnostics v_count=row_count;
  if v_count<>1 then
    raise exception 'EV90/43 se od auditu změnila; aktualizováno % řádků.',v_count;
  end if;

  -- EV90/45: fyzicky potvrzený a dále požadovaný druh je Cestovatel.
  update public.machine_planogram_slots slot
  set primary_product_id=product.id,
      primary_product_sku=product.sku,
      primary_product_name=product.name,
      updated_at=now()
  from public.products product
  where slot.id=1810
    and slot.primary_product_sku='SIMPLY-MLSKA'
    and slot.product_sku='SIMPLY-CESTOVATEL-BBQ'
    and product.sku='SIMPLY-CESTOVATEL-BBQ'
    and product.active;
  get diagnostics v_count=row_count;
  if v_count<>1 then
    raise exception 'EV90/45 se od auditu změnila; aktualizováno % řádků.',v_count;
  end if;

  if exists(
    select 1
    from public.machine_planogram_slots slot
    join public.machines machine on machine.id=slot.machine_id
    where machine.evidence_number='99' and slot.slot_code='54'
      and (slot.primary_product_sku<>'0025' or slot.product_sku<>'0024')
  ) then
    raise exception 'FRUC kontrola selhala: hlavní musí být Broskev, fyzicky Lesní plody.';
  end if;

  if exists(
    select 1
    from public.machine_planogram_slots slot
    left join public.machine_planogram_slot_layers layer on layer.planogram_slot_id=slot.id
    where slot.id=1770
    group by slot.id
    having slot.current_units<>coalesce(sum(layer.quantity),0)
  ) then
    raise exception 'EV84/25 stále nemá shodný stav a součet fyzických vrstev.';
  end if;
end $$;

select machine.evidence_number,slot.slot_code,
       slot.primary_product_sku hlavni_plan,
       slot.product_sku fyzicky_vpredu,
       slot.current_units,
       coalesce(jsonb_agg(jsonb_build_object(
         'poradi',layer.layer_order,'sku',layer.product_sku,'ks',layer.quantity
       ) order by layer.layer_order) filter (where layer.id is not null),'[]'::jsonb) vrstvy
from public.machine_planogram_slots slot
join public.machines machine on machine.id=slot.machine_id
left join public.machine_planogram_slot_layers layer on layer.planogram_slot_id=slot.id
where slot.id in (1810,1853)
   or (machine.evidence_number='99' and slot.slot_code='54')
group by machine.evidence_number,slot.id
order by machine.evidence_number,slot.slot_code;

commit;
