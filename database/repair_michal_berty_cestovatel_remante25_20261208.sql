-- Oprava fyzické skutečnosti potvrzené Michalem Punčochářem 8. 12. 2026.
-- 1) Bertyčky: ráno nebyly připravené, operátor fyzicky vzal 18 ks ze skladu,
--    na trase doplnil 17 ks a ve vozidle mu správně zbývá 1 ks. Evidence před
--    opravou nesla 24 historických virtuálních kusů a ukazovala 7 ks.
-- 2) Cestovatel: 5 ks bylo 7. 12. vloženo v Remante EV6 do pozice 25.
--    Záměna v mobilu nešla uložit, proto se 5 následných telemetrických prodejů
--    připsalo Pořízkovi a 5 Cestovatelů zůstalo virtuálně ve vozidle.

begin;

do $repair$
declare
  v_reference constant text := 'repair-michal-berty-cestovatel-remante25-20261208';
  v_actor constant uuid := 'abad3293-29a0-4668-97c5-0c6fa08ece0f'::uuid;
  v_reason constant text := 'Oprava skutečnosti 8. 12. 2026: Bertyčky fyzicky 18 ks sklad → vozidlo, po doplnění zůstatek 1 ks; Remante EV6 pozice 25 fyzicky doplněna 5 ks Cestovatele, které se následně prodaly, ale telemetrie je chybně přiřadila Pořízkovi.';
  v_cest_composition jsonb := jsonb_build_array(jsonb_build_object(
    'product_id', 282,
    'sku', 'SIMPLY-CESTOVATEL-BBQ',
    'name', 'Cestovatel bez kompromisů 240g',
    'quantity', 5,
    'expiry_date', '2026-12-12',
    'source', 'operator_correction'
  ));
  v_before jsonb;
  v_after jsonb;
  v_result jsonb;
  v_audit_id bigint;
  v_changed integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(v_reference, 0));

  if exists (
    select 1 from public.stock_movements_v13
    where reference_type = 'data_repair'
      and reference_id like v_reference || '%'
  ) then
    if coalesce((select sum(quantity_on_hand) from public.stock_location_balances where stock_location_id = 93 and product_id = 267), 0) <> 1
       or coalesce((select sum(quantity_on_hand) from public.stock_location_balances where stock_location_id = 93 and product_id = 282), 0) <> 0
       or (select count(*) from public.telemetry_sales_events where id in (5705135,5788563,5796245,5810749) and product_sku = 'SIMPLY-CESTOVATEL-BBQ') <> 4 then
      raise exception 'Oprava už byla částečně spuštěna, ale konečný stav nesouhlasí; je nutná ruční kontrola.';
    end if;
    raise notice 'Oprava už byla kompletně provedena; opakované spuštění nic nemění.';
    return;
  end if;

  if not exists (
    select 1 from public.stock_locations sl
    join public.vehicles v on v.id = sl.vehicle_id
    where sl.id = 93 and sl.location_type = 'vehicle' and sl.active
      and v.id = 6 and replace(v.plate, ' ', '') = '3BU9736'
  ) then raise exception 'Zdrojové vozidlo Fiat Doblò 3BU9736 se změnilo.'; end if;

  if not exists (
    select 1 from public.stock_locations
    where id = 1 and location_type = 'warehouse' and active and name = 'BLUČINA'
  ) then raise exception 'Sklad BLUČINA se změnil.'; end if;

  if not exists (
    select 1 from public.stock_locations
    where id = 22 and location_type = 'machine' and active and machine_id = 4
  ) then raise exception 'Skladová lokalita Remante EV6 se změnila.'; end if;

  if not exists (select 1 from public.products where id = 267 and sku = '200001' and name = 'Bertyčky sýrové 90g' and active)
     or not exists (select 1 from public.products where id = 282 and sku = 'SIMPLY-CESTOVATEL-BBQ' and name = 'Cestovatel bez kompromisů 240g' and active)
     or not exists (select 1 from public.products where id = 237 and sku = 'SIMPLY-PORIZEK' and active) then
    raise exception 'Karta Bertyček, Cestovatele nebo Pořízka se změnila.';
  end if;

  perform 1 from public.stock_location_balances
  where (stock_location_id, product_id) in ((1,267),(22,282),(93,267),(93,282))
  order by id for update;

  if coalesce((select sum(quantity_on_hand) from public.stock_location_balances where stock_location_id = 1 and product_id = 267), 0) <> 48
     or coalesce((select sum(quantity_on_hand) from public.stock_location_balances where stock_location_id = 93 and product_id = 267), 0) <> 7
     or coalesce((select sum(quantity_on_hand) from public.stock_location_balances where stock_location_id = 93 and product_id = 282 and batch_id = 1021), 0) <> 5
     or coalesce((select sum(quantity_on_hand) from public.stock_location_balances where stock_location_id = 22 and product_id = 282), 0) <> 0 then
    raise exception 'Zásoby Bertyček nebo Cestovatele se od kontroly změnily; oprava byla zastavena.';
  end if;

  perform 1 from public.route_machine_visits
  where id = 2211 and route_plan_id = 252 and machine_id = 4 and vehicle_id = 6
    and employee_id = v_actor and status = 'completed' and correction_revision = 0
  for update;
  if not found then raise exception 'Návštěva Remante #2211 už není v očekávaném stavu.'; end if;

  perform 1 from public.route_machine_visit_items
  where id = 62748 and visit_id = 2211 and machine_id = 4 and planogram_slot_id = 1222
    and physical_position_label = '25' and planned_product_id = 237 and actual_product_id = 237
    and actual_before_quantity = 0 and actual_add_quantity = 0 and final_quantity = 0
    and capacity_quantity = 6
  for update;
  if not found then raise exception 'Položka návštěvy Remante / pozice 25 se změnila.'; end if;

  if exists (select 1 from public.route_machine_visit_food_fills where visit_id = 2211 and planogram_slot_id = 1222) then
    raise exception 'Pozice 25 už má zapsané doplnění; oprava byla zastavena.';
  end if;

  perform 1 from public.machine_planogram_slots
  where id = 1222 and machine_id = 4 and slot_code = '25' and active
    and product_sku = 'SIMPLY-PORIZEK' and current_units = 0 and capacity_units = 6
  for update;
  if not found then raise exception 'Remante EV6 / pozice 25 už není prázdná nebo se změnil plánogram.'; end if;

  if (select count(*) from public.telemetry_sales_events where id in (5705135,5788563,5796245,5810749)
      and machine_id = 4 and planogram_slot_id = 1222 and selection_code = '25'
      and product_sku = 'SIMPLY-PORIZEK') <> 4
     or coalesce((select sum(quantity) from public.telemetry_sales_events where id in (5705135,5788563,5796245,5810749)), 0) <> 5 then
    raise exception 'Telemetrické prodeje pozice 25 se od kontroly změnily.';
  end if;

  if (select count(*) from public.stock_movements_v13 where id in (319975,319976,321531,321532,321866,321867,322690,322691)
      and product_id = 237 and ((movement_type = 'adjustment' and to_stock_location_id = 22) or (movement_type = 'sale' and from_stock_location_id = 22))) <> 8 then
    raise exception 'Rekonstrukční skladové pohyby prodejů pozice 25 se změnily.';
  end if;

  v_before := jsonb_build_object(
    'visit', (select to_jsonb(v) from public.route_machine_visits v where v.id = 2211),
    'item', (select to_jsonb(i) from public.route_machine_visit_items i where i.id = 62748),
    'slot', (select to_jsonb(s) from public.machine_planogram_slots s where s.id = 1222),
    'events', (select jsonb_agg(to_jsonb(t) order by t.id) from public.telemetry_sales_events t where t.id in (5705135,5788563,5796245,5810749)),
    'movements', (select jsonb_agg(to_jsonb(m) order by m.id) from public.stock_movements_v13 m where m.id in (319975,319976,321531,321532,321866,321867,322690,322691)),
    'balances', jsonb_build_object(
      'warehouse_berty', (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances where stock_location_id=1 and product_id=267),
      'vehicle_berty', (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances where stock_location_id=93 and product_id=267),
      'vehicle_cestovatel', (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances where stock_location_id=93 and product_id=282),
      'machine_cestovatel', (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances where stock_location_id=22 and product_id=282)
    )
  );

  insert into public.route_visit_corrections (visit_id, actor_id, reason, before_data, after_data)
  values (2211, v_actor, v_reason, v_before, '{}'::jsonb)
  returning id into v_audit_id;

  perform set_config('olvend.route_correction', 'on', true);

  select public.apply_stock_movements_v13(jsonb_build_array(
    jsonb_build_object(
      'product_id',267,'batch_id',null,
      'from_stock_location_id',1,'to_stock_location_id',93,
      'movement_type','load_vehicle','quantity_base_units',18,
      'reference_type','data_repair','reference_id',v_reference || '-berty-manual-load',
      'created_by',v_actor,'note',v_reason || ' Ruční odběr Bertyček: 18 ks.'
    ),
    jsonb_build_object(
      'product_id',267,'batch_id',null,
      'from_stock_location_id',93,'to_stock_location_id',null,
      'movement_type','adjustment','quantity_base_units',24,
      'reference_type','data_repair','reference_id',v_reference || '-berty-stale-carryover',
      'created_by',v_actor,'note',v_reason || ' Odstranění 24 historických virtuálních kusů ve vozidle.'
    ),
    jsonb_build_object(
      'product_id',282,'batch_id',1021,
      'from_stock_location_id',93,'to_stock_location_id',22,
      'movement_type','fill_machine','quantity_base_units',5,
      'reference_type','data_repair','reference_id',v_reference || '-remante25-fill',
      'created_by',v_actor,'note',v_reason || ' Skutečné doplnění Remante EV6 / pozice 25.'
    ),
    jsonb_build_object(
      'product_id',282,'batch_id',1021,
      'from_stock_location_id',22,'to_stock_location_id',null,
      'movement_type','adjustment','quantity_base_units',5,
      'reference_type','data_repair','reference_id',v_reference || '-remante25-already-sold',
      'created_by',v_actor,'note',v_reason || ' Vyrovnání pěti kusů, které už byly prodány telemetrickými událostmi.'
    )
  )) into v_result;

  if coalesce((v_result ->> 'inserted')::integer, 0) <> 4 then
    raise exception 'Skladová oprava nebyla zapsána kompletně: %', v_result;
  end if;

  update public.telemetry_sales_events
  set product_sku = 'SIMPLY-CESTOVATEL-BBQ',
      product_name = 'Cestovatel bez kompromisů 240g'
  where id in (5705135,5788563,5796245,5810749)
    and machine_id = 4 and planogram_slot_id = 1222 and product_sku = 'SIMPLY-PORIZEK';
  get diagnostics v_changed = row_count;
  if v_changed <> 4 then raise exception 'Nepodařilo se překlasifikovat všechny čtyři telemetrické události.'; end if;

  -- Původní rekonstrukční páry mají čistý skladový dopad nula. Přepis produktu
  -- proto pouze opraví produktovou analytiku a nemění žádný zůstatek.
  update public.stock_movements_v13
  set product_id = 282,
      batch_id = 1021,
      note = concat_ws(' · ', nullif(note,''), 'Reklasifikováno 8. 12. 2026: skutečně prodán Cestovatel z Remante pozice 25; původně chybně přiřazen Pořízek.')
  where id in (319975,319976,321531,321532,321866,321867,322690,322691)
    and product_id = 237;
  get diagnostics v_changed = row_count;
  if v_changed <> 8 then raise exception 'Nepodařilo se překlasifikovat všech osm rekonstrukčních skladových pohybů.'; end if;

  update public.route_machine_visit_items
  set actual_product_id = 282,
      actual_product_sku = 'SIMPLY-CESTOVATEL-BBQ',
      actual_product_name = 'Cestovatel bez kompromisů 240g',
      sale_price_czk = 50,
      actual_add_quantity = 5,
      final_quantity = 5,
      stock_composition = v_cest_composition,
      issue_type = 'substitution',
      substitution_reason = 'Operátor fyzicky vložil 5 ks Cestovatele místo Pořízka; původní mobilní aplikace záměnu neuložila.',
      operator_note = 'Doplnění: 5 ks · SKU SIMPLY-CESTOVATEL-BBQ · Cestovatel bez kompromisů 240g · oprava skutečnosti 8. 12. 2026.',
      updated_at = now()
  where id = 62748;
  get diagnostics v_changed = row_count;
  if v_changed <> 1 then raise exception 'Položku návštěvy Remante / pozice 25 se nepodařilo opravit.'; end if;

  insert into public.route_machine_visit_food_fills (
    visit_id, visit_item_id, machine_id, planogram_slot_id,
    product_id, product_sku, product_name, quantity, expiry_date,
    sale_price_czk, load_order, stock_reference_id, correction_sources
  ) values (
    2211, 62748, 4, 1222,
    282, 'SIMPLY-CESTOVATEL-BBQ', 'Cestovatel bez kompromisů 240g', 5, '2026-12-12',
    50, 0, v_reference || '-remante25-fill',
    jsonb_build_array(jsonb_build_object('product_id',282,'batch_id',1021,'quantity',5))
  );

  update public.route_machine_visits
  set food_preparation = coalesce(food_preparation, '{}'::jsonb) || jsonb_build_object(
        '1222', coalesce(food_preparation -> '1222', '{}'::jsonb) || jsonb_build_object(
          'selectedProductId', 282,
          'fillItems', jsonb_build_array(jsonb_build_object('productId',282,'quantity',5,'batchId',1021,'expiryDate','2026-12-12')),
          'pickedQuantity', 5,
          'preparedQuantity', 5,
          'basePreparedQuantity', 5,
          'actualAdd', 5,
          'picked', true,
          'skipped', false,
          'skipReason', '',
          'manualProductChoice', true,
          'pickConfirmed', true,
          'accepted', true
        )
      ),
      operator_note = concat_ws(' · ', nullif(operator_note,''), 'Oprava pozice 25: vloženo 5 ks Cestovatele, následně prodáno.'),
      correction_revision = correction_revision + 1,
      synced_at = now(),
      updated_at = now()
  where id = 2211;

  update public.machine_planogram_slots
  set note = concat_ws(' · ', nullif(note,''), 'Historická oprava návštěvy 7. 12. 2026: pozice 25 byla jednorázově doplněna 5 ks Cestovatele; všech 5 ks je již prodáno.'),
      updated_at = now()
  where id = 1222;

  v_after := jsonb_build_object(
    'visit', (select to_jsonb(v) from public.route_machine_visits v where v.id = 2211),
    'item', (select to_jsonb(i) from public.route_machine_visit_items i where i.id = 62748),
    'fill', (select to_jsonb(f) from public.route_machine_visit_food_fills f where f.visit_id=2211 and f.planogram_slot_id=1222),
    'slot', (select to_jsonb(s) from public.machine_planogram_slots s where s.id = 1222),
    'events', (select jsonb_agg(to_jsonb(t) order by t.id) from public.telemetry_sales_events t where t.id in (5705135,5788563,5796245,5810749)),
    'balances', jsonb_build_object(
      'warehouse_berty', (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances where stock_location_id=1 and product_id=267),
      'vehicle_berty', (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances where stock_location_id=93 and product_id=267),
      'vehicle_cestovatel', (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances where stock_location_id=93 and product_id=282),
      'machine_cestovatel', (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances where stock_location_id=22 and product_id=282)
    ),
    'repair_movements', (select jsonb_agg(to_jsonb(m) order by m.id) from public.stock_movements_v13 m where m.reference_type='data_repair' and m.reference_id like v_reference || '%')
  );

  update public.route_visit_corrections set after_data = v_after where id = v_audit_id;
  perform set_config('olvend.route_correction', 'off', true);

  if coalesce((select sum(quantity_on_hand) from public.stock_location_balances where stock_location_id = 1 and product_id = 267), 0) <> 30
     or coalesce((select sum(quantity_on_hand) from public.stock_location_balances where stock_location_id = 93 and product_id = 267), 0) <> 1
     or coalesce((select sum(quantity_on_hand) from public.stock_location_balances where stock_location_id = 93 and product_id = 282), 0) <> 0
     or coalesce((select sum(quantity_on_hand) from public.stock_location_balances where stock_location_id = 22 and product_id = 282), 0) <> 0 then
    raise exception 'Konečné zásoby Bertyček nebo Cestovatele nesouhlasí s fyzickou skutečností.';
  end if;

  if not exists (
    select 1 from public.route_machine_visit_items i
    join public.route_machine_visit_food_fills f on f.visit_item_id = i.id
    where i.id = 62748 and i.planogram_slot_id = 1222 and i.physical_position_label = '25'
      and i.actual_product_id = 282 and i.actual_add_quantity = 5 and i.final_quantity = 5
      and f.product_id = 282 and f.quantity = 5
  ) then raise exception 'Historie návštěvy Remante / pozice 25 není po opravě sjednocená.'; end if;

  if (select count(*) from public.telemetry_sales_events where id in (5705135,5788563,5796245,5810749)
      and product_sku = 'SIMPLY-CESTOVATEL-BBQ') <> 4
     or (select count(*) from public.stock_movements_v13 where id in (319975,319976,321531,321532,321866,321867,322690,322691)
      and product_id = 282 and batch_id = 1021) <> 8 then
    raise exception 'Prodejní historie pozice 25 není po opravě jednotně vedená na Cestovatele.';
  end if;

  if not exists (
    select 1 from public.machine_planogram_slots
    where id = 1222 and machine_id = 4 and slot_code = '25'
      and product_sku = 'SIMPLY-PORIZEK' and current_units = 0 and capacity_units = 6
  ) then raise exception 'Oprava neměla měnit základní plánogram ani dnešní prázdný stav pozice 25.'; end if;
end
$repair$;

commit;

select jsonb_pretty(jsonb_build_object(
  'result', 'APPLIED',
  'remante_slot', (select slot_code from public.machine_planogram_slots where id = 1222),
  'remante_current_units', (select current_units from public.machine_planogram_slots where id = 1222),
  'remante_historical_fill', (select jsonb_build_object('product',product_name,'quantity',quantity) from public.route_machine_visit_food_fills where visit_id=2211 and planogram_slot_id=1222),
  'cestovatel_sales', (select coalesce(sum(quantity),0) from public.telemetry_sales_events where id in (5705135,5788563,5796245,5810749) and product_sku='SIMPLY-CESTOVATEL-BBQ'),
  'vehicle_cestovatel', (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances where stock_location_id=93 and product_id=282),
  'vehicle_berty', (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances where stock_location_id=93 and product_id=267),
  'warehouse_berty', (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances where stock_location_id=1 and product_id=267)
)) as verification;
