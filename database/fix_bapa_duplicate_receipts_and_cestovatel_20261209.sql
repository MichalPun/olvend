begin;

do $block$
declare
  v_movements jsonb := '[]'::jsonb;
  v_row record;
  v_result jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('bapa-duplicate-receipts-20261209',0));

  if not exists (
    select 1 from public.purchase_orders
    where id=179 and status='received' and note ilike '%I757886%'
  ) or not exists (
    select 1 from public.purchase_orders
    where id=182 and status='received' and note ilike '%I758686%'
  ) then
    raise exception 'Původní správné objednávky I757886 nebo I758686 se změnily.';
  end if;

  if not exists (
    select 1 from public.purchase_orders
    where id=183 and status='received' and external_order_number='I757886'
  ) or not exists (
    select 1 from public.purchase_orders
    where id=184 and status='received' and external_order_number='I758686'
  ) then
    raise exception 'Duplicitní objednávky 183/184 už nejsou v očekávaném stavu.';
  end if;

  if (select count(*) from public.stock_movements_v13
      where reference_type='purchase_order' and reference_id in('183','184')
        and movement_type='receipt') <> 14 then
    raise exception 'Duplicitní objednávky nemají očekávaných 14 příjmových pohybů.';
  end if;

  if exists (
    select 1
    from public.stock_movements_v13 receipt
    join public.stock_movements_v13 other
      on other.batch_id=receipt.batch_id and other.id<>receipt.id
    where receipt.reference_type='purchase_order'
      and receipt.reference_id in('183','184')
      and receipt.movement_type='receipt'
  ) then
    raise exception 'Některá duplicitní šarže už byla použita; automatická oprava byla zastavena.';
  end if;

  for v_row in
    select movement.product_id,movement.batch_id,movement.to_stock_location_id,
           movement.quantity_base_units
    from public.stock_movements_v13 movement
    where movement.reference_type='purchase_order'
      and movement.reference_id in('183','184')
      and movement.movement_type='receipt'
    order by movement.id
  loop
    if not exists (
      select 1 from public.stock_location_balances balance
      where balance.stock_location_id=v_row.to_stock_location_id
        and balance.product_id=v_row.product_id
        and balance.batch_id=v_row.batch_id
        and balance.quantity_on_hand>=v_row.quantity_base_units
    ) then
      raise exception 'Duplicitní šarže % už nemá celé množství k vrácení.',v_row.batch_id;
    end if;

    v_movements := v_movements || jsonb_build_array(jsonb_build_object(
      'product_id',v_row.product_id,
      'batch_id',v_row.batch_id,
      'from_stock_location_id',v_row.to_stock_location_id,
      'to_stock_location_id',null,
      'movement_type','adjustment',
      'quantity_base_units',v_row.quantity_base_units,
      'reference_type','purchase_order_duplicate_reversal',
      'reference_id','bapa-legacy-duplicate-20261209',
      'note','Vrácení duplicitního příjmu starší BAPA objednávky po prvním nasazení e-mailové automatizace.'
    ));
  end loop;

  select public.apply_stock_movements_v13(v_movements) into v_result;
  if coalesce((v_result->>'inserted')::integer,0)<>14 then
    raise exception 'Vrácení duplicitních pohybů nebylo kompletní: %',v_result;
  end if;

  update public.purchase_order_items
  set received_quantity=0,
      note=concat_ws(' · ',nullif(note,''),'Duplicitní automatický příjem vrácen 9. 12. 2026.'),
      updated_at=now()
  where purchase_order_id in(183,184);

  update public.purchase_orders
  set status='cancelled',received_at=null,received_stock_location_id=null,
      external_order_number=null,source_message_id=null,
      auto_receive_at=null,auto_receive_stock_location_id=null,
      note=concat_ws(' · ',nullif(note,''),'Zrušeno jako duplicita dříve přijaté objednávky; skladový příjem vrácen 9. 12. 2026.'),
      updated_at=now()
  where id in(183,184);

  update public.purchase_orders
  set external_order_number=case id when 179 then 'I757886' when 182 then 'I758686' end,
      updated_at=now()
  where id in(179,182) and external_order_number is null;
end
$block$;

-- Ve ViaPharmě se Cestovatel fyzicky používá na pozici 48 už od 4. 12.;
-- hlavní plánogram stále nesprávně ukazoval druhý Debrecín.
update public.machine_planogram_slots
set product_sku='SIMPLY-CESTOVATEL-BBQ',
    product_name='Cestovatel bez kompromisů 240g',
    primary_product_id=282,
    primary_product_sku='SIMPLY-CESTOVATEL-BBQ',
    primary_product_name='Cestovatel bez kompromisů 240g',
    updated_at=now()
where id=1681 and machine_id=59 and slot_code='48';

-- Dnešní pevné minimum: 5 ks ViaPharma + 5 ks Sportisimo.
update public.route_plans
set route_payload=jsonb_set(
      coalesce(route_payload,'{}'::jsonb),
      '{fresh_load_minimums}',
      jsonb_build_object(
        'valid_for_date','2026-12-09',
        'source','management_minimum',
        'items',jsonb_build_array(jsonb_build_object(
          'product_id',282,
          'minimum_quantity',10,
          'destinations',jsonb_build_array(
            jsonb_build_object('location','ViaPharma','machine_id',59,'slot_code','48','quantity',5),
            jsonb_build_object('location','Sportisimo','machine_id',145,'slot_code','45','quantity',5)
          )
        ))
      ),
      true
    ),updated_at=now()
where id=258 and planning_date=date '2026-12-09';

insert into public.daily_instructions(
  title,message,target_type,target_employee_id,target_role,valid_from,valid_to,
  is_persistent,priority,requires_acknowledgement,is_active,created_by_employee_id,
  instruction_type,instruction_payload,source_reference
) values(
  'Cestovatel: 5 ks ViaPharma + 5 ks Sportisimo',
  'Vezmi minimálně 10 ks Cestovatele: 5 ks do ViaPharmy (EV 79, pozice 48) a 5 ks do Sportisima (EV 144, pozice 45). V dnešní ranní nakládce už máš evidováno 15 ks.',
  'employee','abad3293-29a0-4668-97c5-0c6fa08ece0f',null,
  date '2026-12-09',date '2026-12-09',false,'critical',true,true,
  'abad3293-29a0-4668-97c5-0c6fa08ece0f','general',
  jsonb_build_object('routeId',258,'product_id',282,'minimumQuantity',10,
    'destinations',jsonb_build_array(
      jsonb_build_object('location','ViaPharma','quantity',5),
      jsonb_build_object('location','Sportisimo','quantity',5)
    )),
  'bapa-cestovatel-minimum:2026-12-09:route:258'
)
on conflict (source_reference) where source_reference is not null do update set
  title=excluded.title,message=excluded.message,valid_from=excluded.valid_from,
  valid_to=excluded.valid_to,priority=excluded.priority,
  requires_acknowledgement=excluded.requires_acknowledgement,is_active=true,
  instruction_payload=excluded.instruction_payload,updated_at=now();

commit;
