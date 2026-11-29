-- BAPA delivery for 30 November 2026.
-- Creates the new Cestovatel product card, price-safe substitutions,
-- exact route allocations, operator instructions and a gated 01:00 receipt.

begin;

do $block$
declare
  v_order_id bigint;
  v_cestovatel_id bigint;
  v_substitution_slots integer;
  v_sportisimo_slots integer;
  v_marker constant text := '[BAPA-20261130-AUTO-RECEIPT-V1]';
begin
  perform pg_advisory_xact_lock(hashtextextended('bapa-20261130-auto-receipt', 0));

  if not exists (
    select 1 from public.purchase_suppliers
    where id = 17 and active and name = 'BAPA s.r.o.'
  ) then
    raise exception 'Aktivní dodavatel BAPA s.r.o. (ID 17) se změnil.';
  end if;

  insert into public.products (
    sku, name, product_category, usage_type, base_unit, vat_rate,
    purchase_price, sale_price, shelf_life_days, expiry_tracking_mode,
    expiry_warning_days, requires_batch_tracking, can_be_sold_directly,
    active, note, image_path, image_updated_at
  ) values (
    'SIMPLY-CESTOVATEL-BBQ',
    'Cestovatel bez kompromisů 240g',
    'food_ready', 'direct_sale', 'ks', 12,
    33.90, 60, 5, 'use_by',
    2, true, true, true,
    'BAPA 40000084 · Simply Fresh · trhané maso s barbecue · pilot Sportisimo.',
    'static:./assets/product-images/sku-simply-cestovatel-bbq.png', now()
  )
  on conflict (sku) do update set
    name = excluded.name,
    product_category = excluded.product_category,
    usage_type = excluded.usage_type,
    base_unit = excluded.base_unit,
    vat_rate = excluded.vat_rate,
    purchase_price = excluded.purchase_price,
    sale_price = excluded.sale_price,
    shelf_life_days = excluded.shelf_life_days,
    expiry_tracking_mode = excluded.expiry_tracking_mode,
    expiry_warning_days = excluded.expiry_warning_days,
    requires_batch_tracking = excluded.requires_batch_tracking,
    can_be_sold_directly = excluded.can_be_sold_directly,
    active = true,
    note = excluded.note,
    image_path = excluded.image_path,
    image_updated_at = now(),
    updated_at = now()
  returning id into v_cestovatel_id;

  insert into public.supplier_product_mappings (
    supplier_id, product_id, supplier_item_code, supplier_item_name,
    invoice_unit_code, base_units_per_invoice_unit, last_unit_price,
    last_seen_at, active
  ) values (
    17, v_cestovatel_id, '40000084', 'Cestovatel bez kompromisů 240g',
    'KS', 1, 33.90, now(), true
  )
  on conflict (supplier_id, supplier_item_code) do update set
    product_id = excluded.product_id,
    supplier_item_name = excluded.supplier_item_name,
    invoice_unit_code = excluded.invoice_unit_code,
    base_units_per_invoice_unit = excluded.base_units_per_invoice_unit,
    last_unit_price = excluded.last_unit_price,
    last_seen_at = excluded.last_seen_at,
    active = true,
    updated_at = now();

  -- The product is visible in purchasing, but it must not create a standing order.
  insert into public.purchase_product_profiles (
    supplier_id, product_id, pilot_scope, active, reorder_enabled,
    order_weekdays, delivery_weekdays, lead_time_days,
    base_order_quantity, min_order_quantity, order_multiple_quantity,
    safety_stock_quantity, target_cover_days, target_stock_quantity,
    package_quantity, note
  ) values (
    17, v_cestovatel_id, 'bagette', true, false,
    '{}'::smallint[], '{}'::smallint[], 0,
    0, 0, 1, 0, 2, 0, 1,
    'Novinka Cestovatel · bez automatické stálé objednávky · pilot Sportisimo.'
  )
  on conflict (supplier_id, product_id, pilot_scope) do update set
    active = true,
    reorder_enabled = false,
    order_weekdays = '{}'::smallint[],
    delivery_weekdays = '{}'::smallint[],
    base_order_quantity = 0,
    note = excluded.note,
    updated_at = now();

  -- Cestovatel costs more than the standard assortment. It is therefore
  -- enabled only on public positions with a customer price of at least CZK 50.
  update public.machine_planogram_slots slot
  set product_family = 'HAMÉ chlazený sortiment',
      substitution_policy = 'approved_list',
      allowed_substitutes = case
        when nullif(trim(slot.allowed_substitutes), '') is null
          then 'SKU SIMPLY-CESTOVATEL-BBQ'
        else slot.allowed_substitutes || ', SKU SIMPLY-CESTOVATEL-BBQ'
      end,
      updated_at = now()
  from public.machines machine
  where machine.id = slot.machine_id
    and machine.active is true
    and slot.active is true
    and coalesce(
      slot.pending_price_czk, slot.planned_price_czk,
      slot.customer_price_czk, slot.price_czk, slot.dex_price_czk
    ) >= 50
    and (
      slot.product_family = 'HAMÉ chlazený sortiment'
      or coalesce(slot.pending_product_sku, slot.planned_product_sku, slot.product_sku) in (
        'SIMPLY-DEBRECIN', 'SIMPLY-HAMKA', 'SIMPLY-MLSKA',
        'SIMPLY-PORIZEK', 'SIMPLY-NUGET', 'HAME-KURECI-STRIPS'
      )
    )
    and position('SKU SIMPLY-CESTOVATEL-BBQ' in coalesce(slot.allowed_substitutes, '')) = 0;

  select count(*) into v_substitution_slots
  from public.machine_planogram_slots slot
  join public.machines machine on machine.id = slot.machine_id
  where machine.active and slot.active
    and position('SKU SIMPLY-CESTOVATEL-BBQ' in coalesce(slot.allowed_substitutes, '')) > 0;

  select count(*) into v_sportisimo_slots
  from public.machine_planogram_slots slot
  join public.machines machine on machine.id = slot.machine_id
  where machine.active and slot.active
    and machine.evidence_number in (90, 99)
    and position('SKU SIMPLY-CESTOVATEL-BBQ' in coalesce(slot.allowed_substitutes, '')) > 0;

  if v_substitution_slots = 0 or v_sportisimo_slots = 0 then
    raise exception 'Náhrady Cestovatele nejsou aktivní na cenově bezpečných pozicích Sportisimo.';
  end if;

  select id into v_order_id
  from public.purchase_orders
  where note like '%' || v_marker || '%'
  order by id desc limit 1;

  if v_order_id is null then
    if exists (
      select 1 from public.purchase_orders
      where supplier_id = 17
        and delivery_date = date '2026-11-30'
        and status <> 'cancelled'
    ) then
      raise exception 'Pro 30. 11. 2026 už existuje jiná aktivní objednávka BAPA.';
    end if;

    insert into public.purchase_orders (
      supplier_id, order_scope, status, order_date, delivery_date, note
    ) values (
      17, 'bagette_pilot', 'ordered', date '2026-11-29', date '2026-11-30',
      'BAPA · dodávka 30. 11. 2026 · 289 ks · 8 957,23 Kč včetně DPH · automatický příjem od 01:00 Europe/Prague. ' || v_marker
    ) returning id into v_order_id;

    insert into public.purchase_order_items (
      purchase_order_id, product_id, ordered_quantity, received_quantity, unit_cost, note
    ) values
      (v_order_id, 239, 35, 0, 33.90, 'BAPA 40100625 · Chicken Strips 224 g'),
      (v_order_id, 236, 65, 0, 25.99, 'BAPA 40300017 · Snack Debrecín 140 g'),
      (v_order_id, 254, 25, 0, 27.30, 'BAPA 40300014 · Snack Hamka 146 g'),
      (v_order_id, 238, 59, 0, 23.90, 'BAPA 40300001 · Snack Mlska 144 g'),
      (v_order_id, 237, 65, 0, 28.40, 'BAPA 40300002 · Snack Pořízek 136 g'),
      (v_order_id, 266, 35, 0, 28.95, 'BAPA 40100614 · Nuget 185 g'),
      (v_order_id, v_cestovatel_id, 5, 0, 33.90, 'BAPA 40000084 · Cestovatel bez kompromisů 240 g');
  end if;

  if (select count(*) from public.purchase_order_items where purchase_order_id = v_order_id) <> 7
     or (select sum(ordered_quantity) from public.purchase_order_items where purchase_order_id = v_order_id) <> 289
     or exists (
       select 1 from public.purchase_order_items
       where purchase_order_id = v_order_id and received_quantity <> 0
     ) then
    raise exception 'Objednávka pro 30. 11. 2026 už neodpovídá schváleným 289 ks.';
  end if;

  if exists (
    select 1
    from (values
      (242::bigint, '9133f82b-89a6-4581-955c-d2138b947a8d'::uuid, 3::bigint, 696::bigint),
      (243::bigint, 'ba6be55d-1b4c-4c59-a995-274157d61306'::uuid, 5::bigint, 695::bigint),
      (244::bigint, 'abad3293-29a0-4668-97c5-0c6fa08ece0f'::uuid, 6::bigint, 694::bigint)
    ) expected(route_id, employee_id, vehicle_id, request_id)
    left join public.route_plans route on route.id = expected.route_id
    left join public.mobile_stock_requests request on request.id = expected.request_id
    where route.id is null
       or route.planning_date <> date '2026-11-30'
       or route.execution_status <> 'assigned'
       or route.planned_employee_id <> expected.employee_id
       or route.vehicle_id <> expected.vehicle_id
       or request.route_plan_id <> expected.route_id
       or request.employee_id <> expected.employee_id
       or request.vehicle_id <> expected.vehicle_id
       or request.requested_for_date <> date '2026-11-30'
       or request.status not in ('requested', 'picking', 'ready', 'confirmed')
  ) then
    raise exception 'Zítřejší trasa, operátor, vozidlo nebo ranní nakládka se změnila.';
  end if;

  update public.route_plans route
  set route_payload = jsonb_set(
        coalesce(route.route_payload, '{}'::jsonb),
        '{fresh_load_recommendation_override}',
        case route.id
          when 242 then jsonb_build_object(
            'valid_for_date', '2026-11-30', 'source', 'approved_allocation',
            'purchase_order_id', v_order_id, 'warehouse_quantity', 73,
            'items', jsonb_build_array(
              jsonb_build_object('product_id', 239, 'quantity', 8),
              jsonb_build_object('product_id', 236, 'quantity', 18),
              jsonb_build_object('product_id', 254, 'quantity', 8),
              jsonb_build_object('product_id', 238, 'quantity', 12),
              jsonb_build_object('product_id', 237, 'quantity', 13),
              jsonb_build_object('product_id', 266, 'quantity', 14)
            )
          )
          when 243 then jsonb_build_object(
            'valid_for_date', '2026-11-30', 'source', 'approved_allocation',
            'purchase_order_id', v_order_id, 'warehouse_quantity', 28,
            'items', jsonb_build_array(
              jsonb_build_object('product_id', 237, 'quantity', 15),
              jsonb_build_object('product_id', 238, 'quantity', 7),
              jsonb_build_object('product_id', 254, 'quantity', 6)
            )
          )
          when 244 then jsonb_build_object(
            'valid_for_date', '2026-11-30', 'source', 'approved_allocation',
            'purchase_order_id', v_order_id, 'warehouse_quantity', 188,
            'items', jsonb_build_array(
              jsonb_build_object('product_id', 239, 'quantity', 27),
              jsonb_build_object('product_id', 236, 'quantity', 47),
              jsonb_build_object('product_id', 254, 'quantity', 11),
              jsonb_build_object('product_id', 238, 'quantity', 40),
              jsonb_build_object('product_id', 237, 'quantity', 37),
              jsonb_build_object('product_id', 266, 'quantity', 21),
              jsonb_build_object('product_id', v_cestovatel_id, 'quantity', 5, 'destination', 'Sportisimo')
            )
          )
        end,
        true
      ),
      updated_at = now()
  where route.id in (242, 243, 244)
    and route.planning_date = date '2026-11-30'
    and route.execution_status = 'assigned';

  insert into public.daily_instructions (
    title, message, target_type, target_employee_id, target_role,
    valid_from, valid_to, is_persistent, priority, requires_acknowledgement,
    is_active, created_by_employee_id, instruction_type,
    instruction_payload, source_reference
  ) values
  (
    'Bagety na trasu – 73 ks',
    E'Při ranní nakládce v BLUČINĚ vezmi celkem 73 ks:\n\n8 ks – Kuřecí Strips 224 g\n18 ks – Debrecín 140 g\n8 ks – Hamka 146 g\n12 ks – Mlska 144 g\n13 ks – Pořízek 136 g\n14 ks – Nuget 185 g\n\nBagety při převzetí přepočítej a potvrď.',
    'employee', '9133f82b-89a6-4581-955c-d2138b947a8d', null,
    date '2026-11-30', date '2026-11-30', false, 'critical', true, true,
    'abad3293-29a0-4668-97c5-0c6fa08ece0f', 'general',
    jsonb_build_object(
      'routeId', 242, 'requestId', 696, 'purchaseOrderId', v_order_id,
      'totalQuantity', 73,
      'items', jsonb_build_array(
        jsonb_build_object('product_id', 239, 'product', 'Kuřecí Strips', 'quantity', 8),
        jsonb_build_object('product_id', 236, 'product', 'Debrecín', 'quantity', 18),
        jsonb_build_object('product_id', 254, 'product', 'Hamka', 'quantity', 8),
        jsonb_build_object('product_id', 238, 'product', 'Mlska', 'quantity', 12),
        jsonb_build_object('product_id', 237, 'product', 'Pořízek', 'quantity', 13),
        jsonb_build_object('product_id', 266, 'product', 'Nuget', 'quantity', 14)
      )
    ),
    'bapa-20261130:employee:9133f82b-89a6-4581-955c-d2138b947a8d'
  ),
  (
    'Bagety na trasu – 28 ks',
    E'Při ranní nakládce v BLUČINĚ vezmi celkem 28 ks:\n\n15 ks – Pořízek 136 g\n7 ks – Mlska 144 g\n6 ks – Hamka 146 g\n\nBagety při převzetí přepočítej a potvrď.',
    'employee', 'ba6be55d-1b4c-4c59-a995-274157d61306', null,
    date '2026-11-30', date '2026-11-30', false, 'critical', true, true,
    'abad3293-29a0-4668-97c5-0c6fa08ece0f', 'general',
    jsonb_build_object(
      'routeId', 243, 'requestId', 695, 'purchaseOrderId', v_order_id,
      'totalQuantity', 28,
      'items', jsonb_build_array(
        jsonb_build_object('product_id', 237, 'product', 'Pořízek', 'quantity', 15),
        jsonb_build_object('product_id', 238, 'product', 'Mlska', 'quantity', 7),
        jsonb_build_object('product_id', 254, 'product', 'Hamka', 'quantity', 6)
      )
    ),
    'bapa-20261130:employee:ba6be55d-1b4c-4c59-a995-274157d61306'
  ),
  (
    'Bagety na trasu – 188 ks',
    E'Při ranní nakládce v BLUČINĚ vezmi celkem 188 ks:\n\n27 ks – Kuřecí Strips 224 g\n47 ks – Debrecín 140 g\n11 ks – Hamka 146 g\n40 ks – Mlska 144 g\n37 ks – Pořízek 136 g\n21 ks – Nuget 185 g\n5 ks – Cestovatel bez kompromisů 240 g (NOVINKA PRO SPORTISIMO)\n\nBagety při převzetí přepočítej a potvrď.',
    'employee', 'abad3293-29a0-4668-97c5-0c6fa08ece0f', null,
    date '2026-11-30', date '2026-11-30', false, 'critical', true, true,
    'abad3293-29a0-4668-97c5-0c6fa08ece0f', 'general',
    jsonb_build_object(
      'routeId', 244, 'requestId', 694, 'purchaseOrderId', v_order_id,
      'totalQuantity', 188,
      'items', jsonb_build_array(
        jsonb_build_object('product_id', 239, 'product', 'Kuřecí Strips', 'quantity', 27),
        jsonb_build_object('product_id', 236, 'product', 'Debrecín', 'quantity', 47),
        jsonb_build_object('product_id', 254, 'product', 'Hamka', 'quantity', 11),
        jsonb_build_object('product_id', 238, 'product', 'Mlska', 'quantity', 40),
        jsonb_build_object('product_id', 237, 'product', 'Pořízek', 'quantity', 37),
        jsonb_build_object('product_id', 266, 'product', 'Nuget', 'quantity', 21),
        jsonb_build_object('product_id', v_cestovatel_id, 'product', 'Cestovatel bez kompromisů', 'quantity', 5, 'destination', 'Sportisimo')
      )
    ),
    'bapa-20261130:employee:abad3293-29a0-4668-97c5-0c6fa08ece0f'
  )
  on conflict (source_reference) where source_reference is not null do update
  set title = excluded.title,
      message = excluded.message,
      valid_from = excluded.valid_from,
      valid_to = excluded.valid_to,
      priority = excluded.priority,
      requires_acknowledgement = excluded.requires_acknowledgement,
      is_active = true,
      instruction_payload = excluded.instruction_payload,
      updated_at = now();
end
$block$;

create or replace function public.receive_bapa_order_20261130_0100()
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, cron
as $function$
declare
  v_prague_now timestamp := timezone('Europe/Prague', clock_timestamp());
  v_order public.purchase_orders%rowtype;
  v_item record;
  v_batch_id bigint;
  v_cestovatel_id bigint;
  v_movements jsonb := '[]'::jsonb;
  v_result jsonb;
  v_job_id bigint;
  v_actual_items jsonb;
  v_expected_items jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('bapa-20261130-auto-receipt', 0));

  if v_prague_now < timestamp '2026-11-30 01:00:00' then
    return jsonb_build_object('status', 'not_due', 'due_at', '2026-11-30 01:00 Europe/Prague');
  end if;

  select id into strict v_cestovatel_id
  from public.products where sku = 'SIMPLY-CESTOVATEL-BBQ' and active;

  v_expected_items := jsonb_build_object(
    '236', 65, '237', 65, '238', 59, '239', 35,
    '254', 25, '266', 35, v_cestovatel_id::text, 5
  );

  select * into v_order
  from public.purchase_orders
  where note like '%[BAPA-20261130-AUTO-RECEIPT-V1]%'
  order by id desc limit 1
  for update;

  if not found then raise exception 'Objednávka BAPA pro 30. 11. 2026 neexistuje.'; end if;

  if v_order.status = 'received' then
    select jobid into v_job_id from cron.job
    where jobname = 'bapa-20261130-0100-receipt' limit 1;
    if v_job_id is not null then perform cron.unschedule(v_job_id); end if;
    return jsonb_build_object('status', 'already_received', 'order_id', v_order.id);
  end if;

  select jsonb_object_agg(product_id::text, ordered_quantity order by product_id)
  into v_actual_items
  from public.purchase_order_items
  where purchase_order_id = v_order.id;

  if v_order.supplier_id <> 17
     or v_order.status <> 'ordered'
     or v_order.delivery_date <> date '2026-11-30'
     or v_order.received_stock_location_id is not null
     or v_actual_items is distinct from v_expected_items
     or exists (
       select 1 from public.purchase_order_items
       where purchase_order_id = v_order.id and received_quantity <> 0
     ) then
    raise exception 'Objednávka už neodpovídá schválenému automatickému příjmu 289 ks.';
  end if;

  if exists (
    select 1 from public.stock_movements_v13
    where reference_type = 'purchase_order'
      and reference_id = v_order.id::text
      and movement_type = 'receipt'
  ) then
    raise exception 'Objednávka má skladové pohyby, ale není označena jako přijatá.';
  end if;

  for v_item in
    select item.*, product.shelf_life_days, supplier.name supplier_name,
           mapping.supplier_item_code
    from public.purchase_order_items item
    join public.products product on product.id = item.product_id
    join public.purchase_suppliers supplier on supplier.id = v_order.supplier_id
    left join public.supplier_product_mappings mapping
      on mapping.supplier_id = v_order.supplier_id
     and mapping.product_id = item.product_id
     and mapping.active
    where item.purchase_order_id = v_order.id
    order by item.id
  loop
    insert into public.inventory_batches (
      product_id, lot_code, use_by_date, received_at, supplier_name, note
    ) values (
      v_item.product_id,
      'BAPA-ORDER-' || v_order.id || '-20261130-' || coalesce(v_item.supplier_item_code, v_item.product_id::text),
      date '2026-11-30' + greatest(coalesce(v_item.shelf_life_days, 0), 0),
      clock_timestamp(), v_item.supplier_name,
      'Automatický příjem dodávky 30. 11. 2026.'
    ) returning id into v_batch_id;

    v_movements := v_movements || jsonb_build_array(jsonb_build_object(
      'product_id', v_item.product_id,
      'batch_id', v_batch_id,
      'from_stock_location_id', null,
      'to_stock_location_id', 1,
      'movement_type', 'receipt',
      'quantity_base_units', v_item.ordered_quantity,
      'unit_price', v_item.unit_cost,
      'reference_type', 'purchase_order',
      'reference_id', v_order.id::text,
      'note', 'BAPA objednávka #' || v_order.id || ' · automatický příjem 30. 11. 2026'
    ));
  end loop;

  select public.apply_stock_movements_v13(v_movements) into v_result;
  if coalesce((v_result ->> 'inserted')::integer, 0) <> 7 then
    raise exception 'Skladové pohyby příjmu nebyly kompletní: %', v_result;
  end if;

  update public.purchase_order_items
  set received_quantity = ordered_quantity,
      note = concat_ws(' · ', nullif(note, ''), 'Automaticky přijato 30. 11. 2026.'),
      updated_at = now()
  where purchase_order_id = v_order.id;

  update public.purchase_orders
  set status = 'received',
      received_at = clock_timestamp(),
      received_stock_location_id = 1,
      note = concat_ws(' · ', nullif(note, ''), 'Přijato automaticky do skladu BLUČINA.'),
      updated_at = now()
  where id = v_order.id;

  select jobid into v_job_id from cron.job
  where jobname = 'bapa-20261130-0100-receipt' limit 1;
  if v_job_id is not null then perform cron.unschedule(v_job_id); end if;

  return jsonb_build_object(
    'status', 'received', 'order_id', v_order.id,
    'received_quantity', 289, 'stock_location_id', 1
  );
end
$function$;

revoke all on function public.receive_bapa_order_20261130_0100() from public, anon, authenticated;

do $block$
declare
  v_job_id bigint;
begin
  select jobid into v_job_id from cron.job
  where jobname = 'bapa-20261130-0100-receipt' limit 1;
  if v_job_id is not null then perform cron.unschedule(v_job_id); end if;

  perform cron.schedule(
    'bapa-20261130-0100-receipt',
    '*/5 * * * *',
    'select public.receive_bapa_order_20261130_0100();'
  );
end
$block$;

commit;

select jsonb_build_object(
  'product', (
    select jsonb_build_object(
      'id', product.id, 'sku', product.sku, 'name', product.name,
      'image_path', product.image_path, 'purchase_price', product.purchase_price,
      'sale_price', product.sale_price
    ) from public.products product where product.sku = 'SIMPLY-CESTOVATEL-BBQ'
  ),
  'order', (
    select jsonb_build_object(
      'id', order_row.id, 'status', order_row.status,
      'delivery_date', order_row.delivery_date,
      'quantity', (select sum(ordered_quantity) from public.purchase_order_items where purchase_order_id = order_row.id)
    )
    from public.purchase_orders order_row
    where order_row.note like '%[BAPA-20261130-AUTO-RECEIPT-V1]%'
    order by order_row.id desc limit 1
  ),
  'routes', (
    select jsonb_agg(jsonb_build_object(
      'route_id', route.id,
      'operator', concat_ws(' ', employee.name, employee.surname),
      'quantity', route.route_payload -> 'fresh_load_recommendation_override' ->> 'warehouse_quantity',
      'items', route.route_payload -> 'fresh_load_recommendation_override' -> 'items'
    ) order by route.id)
    from public.route_plans route
    join public.employees employee on employee.id = route.planned_employee_id
    where route.id in (242, 243, 244)
  ),
  'instructions', (
    select count(*) from public.daily_instructions
    where source_reference like 'bapa-20261130:employee:%' and is_active
  ),
  'substitution_slots', (
    select count(*) from public.machine_planogram_slots
    where active and position('SKU SIMPLY-CESTOVATEL-BBQ' in coalesce(allowed_substitutes, '')) > 0
  ),
  'cron', (
    select jsonb_build_object('jobid', jobid, 'schedule', schedule, 'active', active)
    from cron.job where jobname = 'bapa-20261130-0100-receipt'
  ),
  'gate', public.receive_bapa_order_20261130_0100()
) verification;
