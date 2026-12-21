-- Dokončení fyzicky potvrzené ranní nakládky #756, kterou zablokovala
-- chybná ochrana proti zápornému stavu skladu. Zachovává šarže i expirace.

begin;

create table if not exists public.mobile_load_repair_audit_20261221 (
  repair_key text primary key,
  captured_at timestamptz not null default now(),
  payload jsonb not null
);

do $$
declare
  v_marker constant text := '[MOBILE-LOAD-756-REPAIR-20261221-V1]';
  v_request public.mobile_stock_requests%rowtype;
  v_vehicle public.vehicles%rowtype;
  v_source_location_id bigint;
  v_target_location_id bigint;
  v_movements jsonb;
  v_result jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(v_marker, 0));

  if exists (
    select 1 from public.mobile_load_repair_audit_20261221 where repair_key = v_marker
  ) then
    raise exception 'Oprava % už byla provedena.', v_marker;
  end if;

  select * into v_request
  from public.mobile_stock_requests
  where id = 756
  for update;

  if not found
     or v_request.employee_id <> 'abad3293-29a0-4668-97c5-0c6fa08ece0f'::uuid
     or v_request.vehicle_id <> 6
     or v_request.request_type <> 'vehicle_load'
     or v_request.requested_for_date <> date '2026-12-21' then
    raise exception 'Nakládka #756 neodpovídá očekávanému dokladu Michala a vozidla 3BU9736.';
  end if;

  if exists (
    select 1 from public.stock_movements_v13
    where reference_type = 'mobile_stock_request'
      and reference_id = 'mobile-stock:756'
  ) then
    raise exception 'Nakládka #756 už má skladové pohyby; oprava zastavena.';
  end if;

  if (select count(*) from public.mobile_stock_request_items where request_id = 756) <> 7
     or (select coalesce(sum(prepared_quantity), 0) from public.mobile_stock_request_items where request_id = 756) <> 120 then
    raise exception 'Položky nakládky #756 už neodpovídají 7 druhům a 120 ks.';
  end if;

  if exists (
    select 1
    from public.mobile_stock_request_items item
    left join public.inventory_batches batch
      on batch.id = item.batch_id
     and batch.product_id = item.product_id
    where item.request_id = 756
      and (
        item.product_id not in (236,237,238,239,254,266,282)
        or item.batch_id is null
        or batch.id is null
        or coalesce(batch.use_by_date, batch.best_before_date) < date '2026-12-21'
      )
  ) then
    raise exception 'Nakládka #756 obsahuje neočekávaný produkt, neplatnou šarži nebo prošlou expiraci.';
  end if;

  select * into v_vehicle from public.vehicles where id = v_request.vehicle_id;

  select location.id into v_source_location_id
  from public.stock_locations location
  where location.location_type = 'warehouse'
    and location.warehouse_id = coalesce(v_request.warehouse_id, v_vehicle.warehouse_id)
    and location.active is true
  order by location.id
  limit 1;

  select location.id into v_target_location_id
  from public.stock_locations location
  where location.location_type = 'vehicle'
    and location.vehicle_id = v_request.vehicle_id
    and location.active is true
  order by location.id
  limit 1;

  if v_source_location_id is null or v_target_location_id is null then
    raise exception 'Pro nakládku #756 chybí skladové místo skladu nebo vozidla.';
  end if;

  insert into public.mobile_load_repair_audit_20261221(repair_key, payload)
  select v_marker, jsonb_build_object(
    'request', to_jsonb(v_request),
    'items', (
      select jsonb_agg(to_jsonb(item) order by item.id)
      from public.mobile_stock_request_items item
      where item.request_id = 756
    ),
    'source_balances', (
      select jsonb_agg(to_jsonb(balance) order by balance.product_id, balance.batch_id)
      from public.stock_location_balances balance
      where balance.stock_location_id = v_source_location_id
        and balance.product_id in (236,237,238,239,254,266,282)
    ),
    'target_balances', (
      select jsonb_agg(to_jsonb(balance) order by balance.product_id, balance.batch_id)
      from public.stock_location_balances balance
      where balance.stock_location_id = v_target_location_id
        and balance.product_id in (236,237,238,239,254,266,282)
    )
  );

  select jsonb_agg(
    jsonb_build_object(
      'product_id', item.product_id,
      'batch_id', item.batch_id,
      'from_stock_location_id', v_source_location_id,
      'to_stock_location_id', v_target_location_id,
      'movement_type', 'load_vehicle',
      'quantity_base_units', item.prepared_quantity,
      'reference_type', 'mobile_stock_request',
      'reference_id', 'mobile-stock:756',
      'created_by', v_request.employee_id,
      'allow_negative_source', true,
      'note', 'Mobilní nakládka #756 · dokončeno po opravě blokace záporného skladu · zachována šarže a expirace'
    ) order by item.id
  ) into v_movements
  from public.mobile_stock_request_items item
  where item.request_id = 756
    and item.prepared_quantity > 0;

  select public.apply_stock_movements_v13(v_movements) into v_result;

  if coalesce((v_result->>'inserted')::integer, 0) <> 7 then
    raise exception 'Nakládka #756 nevytvořila všech 7 skladových pohybů: %', v_result;
  end if;

  update public.mobile_stock_request_items
  set confirmed_quantity = prepared_quantity,
      note = concat_ws(' · ', nullif(note, ''), 'Dokončeno po opravě blokace záporného skladu [MOBILE-LOAD-756-REPAIR-20261221-V1]'),
      updated_at = now()
  where request_id = 756;

  update public.mobile_stock_requests
  set status = 'confirmed',
      warehouse_id = coalesce(warehouse_id, v_vehicle.warehouse_id),
      confirmed_by = employee_id,
      confirmed_at = now(),
      stock_applied_at = now(),
      stock_reference_id = 'mobile-stock:756',
      note = concat_ws(' · ', nullif(note, ''), 'Doklad dokončen a fyzicky převzaté bagety zapsány [MOBILE-LOAD-756-REPAIR-20261221-V1]'),
      updated_at = now()
  where id = 756;
end
$$;

do $$
begin
  if (select count(*) from public.stock_movements_v13
      where reference_type = 'mobile_stock_request' and reference_id = 'mobile-stock:756') <> 7 then
    raise exception 'Kontrola opravy #756: chybí některý skladový pohyb.';
  end if;

  if not exists (
    select 1 from public.mobile_stock_requests
    where id = 756 and status = 'confirmed' and stock_applied_at is not null
      and stock_reference_id = 'mobile-stock:756'
  ) then
    raise exception 'Kontrola opravy #756: doklad není potvrzený.';
  end if;

  if exists (
    select 1 from public.mobile_stock_request_items
    where request_id = 756
      and confirmed_quantity is distinct from prepared_quantity
  ) then
    raise exception 'Kontrola opravy #756: potvrzená množství nesouhlasí s převzatými.';
  end if;
end
$$;

commit;

select jsonb_build_object(
  'request_id', request.id,
  'status', request.status,
  'vehicle_id', request.vehicle_id,
  'confirmed_at', request.confirmed_at,
  'stock_applied_at', request.stock_applied_at,
  'movement_count', (
    select count(*) from public.stock_movements_v13
    where reference_type = 'mobile_stock_request' and reference_id = 'mobile-stock:756'
  ),
  'loaded_quantity', (
    select sum(quantity_base_units) from public.stock_movements_v13
    where reference_type = 'mobile_stock_request' and reference_id = 'mobile-stock:756'
  )
) as result
from public.mobile_stock_requests request
where request.id = 756;
