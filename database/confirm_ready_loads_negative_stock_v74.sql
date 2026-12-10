-- Připravený doklad je fyzické potvrzení skladu. Operátor proto nesmí být
-- zablokovaný účetním mínusem zdrojového skladu. Potvrzení, pohyby a stav
-- dokladu se ukládají serverově v jedné transakci.

begin;

-- Úzce omezený serverový zápis pouze pro fyzicky připravené nakládky.
-- Není dostupný klientům a jako jediný smí vytvořit záporný stav skladu.
create or replace function public.apply_prepared_vehicle_load_movements_v74(movement_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  movement_row jsonb;
  v_product_id bigint;
  v_batch_id bigint;
  v_from_location_id bigint;
  v_to_location_id bigint;
  v_quantity numeric(12,3);
  v_reference_id text;
  v_reference_ids text[];
  source_balance record;
  target_balance record;
  inserted_count integer := 0;
begin
  if movement_rows is null or jsonb_typeof(movement_rows) <> 'array' or jsonb_array_length(movement_rows) = 0 then
    raise exception 'Připravená nakládka musí obsahovat skladové pohyby.';
  end if;

  select array_agg(distinct nullif(value->>'reference_id', ''))
  into v_reference_ids
  from jsonb_array_elements(movement_rows);
  if coalesce(array_length(v_reference_ids, 1), 0) <> 1 or v_reference_ids[1] is null then
    raise exception 'Připravená nakládka musí mít jeden společný identifikátor.';
  end if;
  v_reference_id := v_reference_ids[1];
  perform pg_advisory_xact_lock(hashtextextended('prepared_vehicle_load_v74:' || v_reference_id, 0));

  if exists (
    select 1 from public.stock_movements_v13
    where reference_type = 'mobile_stock_request' and reference_id = v_reference_id
  ) then
    return jsonb_build_object(
      'inserted', 0,
      'skipped_existing_reference_type', 'mobile_stock_request',
      'skipped_existing_reference_id', v_reference_id
    );
  end if;

  for movement_row in select value from jsonb_array_elements(movement_rows)
  loop
    v_product_id := nullif(movement_row->>'product_id', '')::bigint;
    v_batch_id := nullif(movement_row->>'batch_id', '')::bigint;
    v_from_location_id := nullif(movement_row->>'from_stock_location_id', '')::bigint;
    v_to_location_id := nullif(movement_row->>'to_stock_location_id', '')::bigint;
    v_quantity := nullif(movement_row->>'quantity_base_units', '')::numeric;

    if v_product_id is null or v_quantity is null or v_quantity <= 0 then
      raise exception 'Připravená nakládka obsahuje neplatný produkt nebo množství.';
    end if;
    if movement_row->>'movement_type' <> 'load_vehicle'
      or movement_row->>'reference_type' <> 'mobile_stock_request'
      or movement_row->>'reference_id' <> v_reference_id then
      raise exception 'Chráněný zápis lze použít pouze pro jednu mobilní nakládku.';
    end if;
    if not exists (
      select 1 from public.stock_locations
      where id = v_from_location_id and location_type = 'warehouse' and active
    ) or not exists (
      select 1 from public.stock_locations
      where id = v_to_location_id and location_type = 'vehicle' and active
    ) then
      raise exception 'Připravená nakládka musí vést z aktivního skladu do aktivního vozidla.';
    end if;

    select id, quantity_on_hand into source_balance
    from public.stock_location_balances
    where stock_location_id = v_from_location_id
      and product_id = v_product_id
      and batch_id is not distinct from v_batch_id
    order by id limit 1 for update;

    if source_balance.id is not null then
      update public.stock_location_balances
      set quantity_on_hand = round((coalesce(quantity_on_hand, 0) - v_quantity)::numeric, 3), updated_at = now()
      where id = source_balance.id;
    else
      insert into public.stock_location_balances (
        stock_location_id, product_id, batch_id, quantity_on_hand, reserved_quantity, updated_at
      ) values (
        v_from_location_id, v_product_id, v_batch_id, round((-v_quantity)::numeric, 3), 0, now()
      );
    end if;

    select id, quantity_on_hand into target_balance
    from public.stock_location_balances
    where stock_location_id = v_to_location_id
      and product_id = v_product_id
      and batch_id is not distinct from v_batch_id
    order by id limit 1 for update;

    if target_balance.id is not null then
      update public.stock_location_balances
      set quantity_on_hand = round((coalesce(quantity_on_hand, 0) + v_quantity)::numeric, 3), updated_at = now()
      where id = target_balance.id;
    else
      insert into public.stock_location_balances (
        stock_location_id, product_id, batch_id, quantity_on_hand, reserved_quantity, updated_at
      ) values (
        v_to_location_id, v_product_id, v_batch_id, v_quantity, 0, now()
      );
    end if;

    insert into public.stock_movements_v13 (
      product_id, batch_id, from_stock_location_id, to_stock_location_id,
      movement_type, quantity_base_units, reference_type, reference_id, note
    ) values (
      v_product_id, v_batch_id, v_from_location_id, v_to_location_id,
      'load_vehicle', round(v_quantity, 3), 'mobile_stock_request', v_reference_id,
      nullif(movement_row->>'note', '')
    );
    inserted_count := inserted_count + 1;
  end loop;

  return jsonb_build_object('inserted', inserted_count);
end;
$$;

revoke all on function public.apply_prepared_vehicle_load_movements_v74(jsonb) from public, anon, authenticated;

create or replace function public.confirm_prepared_mobile_stock_request_v74(
  p_request_id bigint,
  p_confirmed_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.mobile_stock_requests%rowtype;
  v_actor uuid;
  v_item public.mobile_stock_request_items%rowtype;
  v_payload_item jsonb;
  v_product_id bigint;
  v_unit text;
  v_factor numeric(12,3);
  v_quantity numeric(12,3);
  v_base_quantity numeric(12,3);
  v_reference_id text;
  v_movements jsonb := '[]'::jsonb;
  v_result jsonb;
  v_expected_count integer;
begin
  perform public.security_assert_active_employee();
  v_actor := public.current_employee_id();
  if v_actor is null then
    raise exception 'Převzetí vyžaduje aktivního zaměstnance.';
  end if;

  if p_confirmed_items is null or jsonb_typeof(p_confirmed_items) <> 'array' then
    raise exception 'Chybí potvrzená množství položek.';
  end if;

  select * into v_request
  from public.mobile_stock_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Skladový doklad % nebyl nalezen.', p_request_id;
  end if;
  if v_request.employee_id is distinct from v_actor then
    raise exception 'Doklad je připravený pro jiného operátora.';
  end if;
  if v_request.request_type not in ('vehicle_load', 'vehicle_order') then
    raise exception 'Tímto způsobem lze potvrdit pouze připravenou nakládku.';
  end if;

  v_reference_id := coalesce(v_request.stock_reference_id, 'mobile-stock:' || v_request.id::text);
  if v_request.stock_applied_at is not null or exists (
    select 1 from public.stock_movements_v13
    where reference_type = 'mobile_stock_request'
      and reference_id = v_reference_id
  ) then
    update public.mobile_stock_requests
    set status = 'confirmed',
        confirmed_by = coalesce(confirmed_by, v_actor),
        confirmed_at = coalesce(confirmed_at, now()),
        stock_applied_at = coalesce(stock_applied_at, now()),
        stock_reference_id = v_reference_id,
        updated_at = now()
    where id = v_request.id;
    return jsonb_build_object('request_id', v_request.id, 'already_applied', true);
  end if;
  if v_request.status <> 'ready' then
    raise exception 'Doklad % není připravený skladem (stav %).', v_request.id, v_request.status;
  end if;
  if v_request.source_stock_location_id is null or v_request.target_stock_location_id is null then
    raise exception 'Dokladu chybí zdrojový sklad nebo cílové vozidlo.';
  end if;

  select count(*) into v_expected_count
  from public.mobile_stock_request_items
  where request_id = v_request.id;

  if v_expected_count = 0 or jsonb_array_length(p_confirmed_items) <> v_expected_count then
    raise exception 'Potvrď skutečné množství u všech % položek.', v_expected_count;
  end if;
  if (
    select count(distinct nullif(value->>'item_id', '')::bigint)
    from jsonb_array_elements(p_confirmed_items)
  ) <> v_expected_count then
    raise exception 'Seznam potvrzených položek obsahuje duplicitu nebo cizí řádek.';
  end if;

  for v_payload_item in select value from jsonb_array_elements(p_confirmed_items)
  loop
    v_quantity := nullif(v_payload_item->>'confirmed_quantity', '')::numeric;
    if v_quantity is null or v_quantity < 0 then
      raise exception 'Potvrzené množství musí být nula nebo kladné číslo.';
    end if;

    update public.mobile_stock_request_items
    set confirmed_quantity = round(v_quantity, 3),
        updated_at = now()
    where id = nullif(v_payload_item->>'item_id', '')::bigint
      and request_id = v_request.id
    returning * into v_item;

    if not found then
      raise exception 'Potvrzená položka nepatří do dokladu %.', v_request.id;
    end if;
  end loop;

  for v_item in
    select * from public.mobile_stock_request_items
    where request_id = v_request.id
    order by id
  loop
    v_quantity := coalesce(v_item.confirmed_quantity, 0);
    if v_quantity <= 0 then
      continue;
    end if;

    v_product_id := case
      when v_item.prepared_product_id is not null
        and v_item.prepared_product_id is distinct from v_item.product_id
        then v_item.prepared_product_id
      else v_item.product_id
    end;
    v_unit := case
      when v_item.prepared_product_id is not null
        and v_item.prepared_product_id is distinct from v_item.product_id
        then coalesce(v_item.prepared_unit, v_item.unit)
      else v_item.unit
    end;

    select coalesce((
      select package.units_per_package
      from public.product_packages package
      where package.product_id = v_product_id
        and package.active
        and lower(btrim(package.package_name)) = lower(btrim(coalesce(v_unit, '')))
      order by package.is_default desc, package.id
      limit 1
    ), 1)
    into v_factor;

    v_base_quantity := round((v_quantity * v_factor)::numeric, 3);
    if v_base_quantity <= 0 then
      continue;
    end if;

    v_movements := v_movements || jsonb_build_array(jsonb_build_object(
      'product_id', v_product_id,
      'batch_id', case when v_item.batch_selection_mode = 'manual' then v_item.batch_id else null end,
      'from_stock_location_id', v_request.source_stock_location_id,
      'to_stock_location_id', v_request.target_stock_location_id,
      'movement_type', 'load_vehicle',
      'quantity_base_units', v_base_quantity,
      'reference_type', 'mobile_stock_request',
      'reference_id', v_reference_id,
      'created_by', v_actor,
      'allow_negative_source', true,
      'note', format('Převzetí připravené nakládky #%s · %s %s = %s základní MJ · účetní mínus zdroje povolen',
        v_request.id, v_quantity, coalesce(v_unit, 'MJ'), v_base_quantity)
    ));
  end loop;

  if jsonb_array_length(v_movements) = 0 then
    raise exception 'Doklad nemá žádnou převzatou položku.';
  end if;

  select public.apply_prepared_vehicle_load_movements_v74(v_movements) into v_result;
  if coalesce((v_result->>'inserted')::integer, 0) <> jsonb_array_length(v_movements)
    and coalesce(v_result->>'skipped_existing_reference_id', '') <> v_reference_id then
    raise exception 'Skladové pohyby dokladu % se neuložily celé: %.', v_request.id, v_result;
  end if;

  update public.mobile_stock_requests
  set status = 'confirmed',
      confirmed_by = v_actor,
      confirmed_at = now(),
      stock_applied_at = now(),
      stock_reference_id = v_reference_id,
      updated_at = now()
  where id = v_request.id;

  return jsonb_build_object(
    'request_id', v_request.id,
    'reference_id', v_reference_id,
    'movement_count', jsonb_array_length(v_movements),
    'stock_result', v_result
  );
end;
$$;

revoke all on function public.confirm_prepared_mobile_stock_request_v74(bigint, jsonb) from public, anon;
grant execute on function public.confirm_prepared_mobile_stock_request_v74(bigint, jsonb) to authenticated, service_role;

comment on function public.confirm_prepared_mobile_stock_request_v74(bigint, jsonb) is
  'Atomicky potvrdí fyzicky připravenou nakládku a dovolí účetní mínus zdrojového skladu; operátora mínus nikdy neblokuje.';

create table if not exists public.repair_kristyna_load728_vn2245_audit_20261210 (
  repair_key text primary key,
  before_data jsonb not null,
  after_data jsonb not null,
  repaired_at timestamptz not null default now()
);

alter table public.repair_kristyna_load728_vn2245_audit_20261210 enable row level security;
revoke all on table public.repair_kristyna_load728_vn2245_audit_20261210 from public, anon, authenticated;

do $$
declare
  v_request public.mobile_stock_requests%rowtype;
  v_visit public.route_machine_visits%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_movements jsonb := '[]'::jsonb;
  v_result jsonb;
  v_expected jsonb;
  v_actual jsonb;
  v_actor constant uuid := 'abad3293-29a0-4668-97c5-0c6fa08ece0f'::uuid;
  v_employee constant uuid := '9133f82b-89a6-4581-955c-d2138b947a8d'::uuid;
begin
  if exists (
    select 1 from public.repair_kristyna_load728_vn2245_audit_20261210
    where repair_key = 'load-728-and-vn-2245'
  ) then
    return;
  end if;

  select * into strict v_request
  from public.mobile_stock_requests
  where id = 728
  for update;

  if v_request.status <> 'ready' or v_request.stock_applied_at is not null then
    raise exception 'Doklad 728 není v bezpečném stavu ready bez pohybů: stav %, applied %.', v_request.status, v_request.stock_applied_at;
  end if;
  if exists (
    select 1 from public.stock_movements_v13
    where reference_type = 'mobile_stock_request'
      and reference_id = 'mobile-stock:728'
  ) then
    raise exception 'Doklad 728 už má skladové pohyby.';
  end if;

  -- Uživatel potvrdil, že Matcha i cukr byly fyzicky vydané jako celé kartony.
  update public.mobile_stock_request_items
  set unit = 'Karton',
      requested_quantity = 1,
      prepared_quantity = 1,
      confirmed_quantity = 1,
      note = concat_ws(' · ', nullif(note, ''), 'Fyzicky potvrzeno vedením 10. 12. 2026: 1 celý karton = 10 kg.'),
      updated_at = now()
  where id = 8367 and request_id = 728 and product_id = 143;

  update public.mobile_stock_request_items
  set unit = 'Karton (10 × 1 kg)',
      requested_quantity = 1,
      prepared_quantity = 1,
      confirmed_quantity = 1,
      note = concat_ws(' · ', nullif(note, ''), 'Fyzicky potvrzeno vedením 10. 12. 2026: 1 celý karton = 10 kg.'),
      updated_at = now()
  where request_id = 728 and product_id = 42;

  v_expected := jsonb_build_object(
    '26', 6, '104', 20, '42', 10, '110', 10,
    '78', 2250, '80', 1000, '105', 10, '143', 10
  );

  select jsonb_object_agg(product_id::text, base_quantity order by product_id)
  into v_actual
  from (
    select
      item.product_id,
      round((coalesce(item.confirmed_quantity, 0) * coalesce((
        select package.units_per_package
        from public.product_packages package
        where package.product_id = item.product_id
          and package.active
          and lower(btrim(package.package_name)) = lower(btrim(coalesce(item.unit, '')))
        order by package.is_default desc, package.id
        limit 1
      ), 1))::numeric, 3) as base_quantity
    from public.mobile_stock_request_items item
    where item.request_id = 728
  ) quantities;

  if v_actual <> v_expected then
    raise exception 'Doklad 728 neodpovídá potvrzeným kartonům. Očekáváno %, nalezeno %.', v_expected, v_actual;
  end if;

  select jsonb_build_object(
    'request', to_jsonb(request),
    'items', (select jsonb_agg(to_jsonb(item) order by item.id) from public.mobile_stock_request_items item where item.request_id = request.id),
    'vehicle_balances', (select jsonb_agg(to_jsonb(balance) order by balance.id) from public.stock_location_balances balance where balance.stock_location_id = 58),
    'visit', (select to_jsonb(visit) from public.route_machine_visits visit where visit.id = 2245),
    'visit_items', (select jsonb_agg(to_jsonb(item) order by item.id) from public.route_machine_visit_items item where item.visit_id = 2245),
    'vn_containers', (select jsonb_agg(to_jsonb(container) order by container.id) from public.machine_coffee_containers container where container.machine_id = 76 and container.active)
  ) into v_before
  from public.mobile_stock_requests request
  where request.id = 728;

  select jsonb_agg(jsonb_build_object(
    'product_id', quantity.product_id,
    'batch_id', null,
    'from_stock_location_id', 1,
    'to_stock_location_id', 58,
    'movement_type', 'load_vehicle',
    'quantity_base_units', quantity.base_quantity,
    'reference_type', 'mobile_stock_request',
    'reference_id', 'mobile-stock:728',
    'created_by', v_employee,
    'allow_negative_source', true,
    'note', 'Serverová oprava převzetí připravené nakládky #728 · fyzicky vydáno skladem · účetní mínus zdroje povolen'
  ) order by quantity.product_id)
  into v_movements
  from (
    select
      item.product_id,
      round((item.confirmed_quantity * coalesce((
        select package.units_per_package
        from public.product_packages package
        where package.product_id = item.product_id
          and package.active
          and lower(btrim(package.package_name)) = lower(btrim(coalesce(item.unit, '')))
        order by package.is_default desc, package.id
        limit 1
      ), 1))::numeric, 3) as base_quantity
    from public.mobile_stock_request_items item
    where item.request_id = 728
      and coalesce(item.confirmed_quantity, 0) > 0
  ) quantity;

  select public.apply_prepared_vehicle_load_movements_v74(v_movements) into v_result;
  if coalesce((v_result->>'inserted')::integer, 0) <> 8 then
    raise exception 'Doklad 728 nevytvořil osm pohybů: %.', v_result;
  end if;

  update public.mobile_stock_requests
  set status = 'confirmed',
      confirmed_by = v_employee,
      confirmed_at = now(),
      stock_applied_at = now(),
      stock_reference_id = 'mobile-stock:728',
      note = concat_ws(' · ', nullif(note, ''), 'Serverově potvrzeno 10. 12. 2026: fyzicky připravená nakládka převzata i přes účetní mínus skladu.'),
      updated_at = now()
  where id = 728;

  -- Nahlášené doplnění VN Machinery: z kartonů v autě bylo do automatu
  -- vloženo po jednom 1kg balení kávy a smetany, Irish do plna (0,982 kg)
  -- a pět tyčí malých kelímků (250 ks). Zbytek kartonů zůstává v autě.
  perform set_config('olvend.route_correction', 'on', true);

  v_movements := jsonb_build_array(
    jsonb_build_object('product_id', 26, 'from_stock_location_id', 58, 'to_stock_location_id', 55, 'movement_type', 'fill_machine', 'quantity_base_units', 1, 'reference_type', 'route_correction', 'reference_id', 'route_visit_2245_container_121_manager_extra_20261210', 'created_by', v_actor, 'allow_negative_source', false, 'note', 'VN Machinery · nahlášené dodatečné doplnění zrnkové kávy · 1 kg'),
    jsonb_build_object('product_id', 104, 'from_stock_location_id', 58, 'to_stock_location_id', 55, 'movement_type', 'fill_machine', 'quantity_base_units', 1, 'reference_type', 'route_correction', 'reference_id', 'route_visit_2245_container_123_manager_extra_20261210', 'created_by', v_actor, 'allow_negative_source', false, 'note', 'VN Machinery · nahlášené dodatečné doplnění smetany · 1 kg'),
    jsonb_build_object('product_id', 110, 'from_stock_location_id', 58, 'to_stock_location_id', 55, 'movement_type', 'fill_machine', 'quantity_base_units', 0.982, 'reference_type', 'route_correction', 'reference_id', 'route_visit_2245_container_126_manager_extra_20261210', 'created_by', v_actor, 'allow_negative_source', false, 'note', 'VN Machinery · nahlášené dodatečné doplnění Irish do plna · 0,982 kg'),
    jsonb_build_object('product_id', 78, 'from_stock_location_id', 58, 'to_stock_location_id', 55, 'movement_type', 'fill_machine', 'quantity_base_units', 250, 'reference_type', 'route_correction', 'reference_id', 'route_visit_2245_container_128_manager_extra_20261210', 'created_by', v_actor, 'allow_negative_source', false, 'note', 'VN Machinery · nahlášené dodatečné doplnění malých kelímků · 5 tyčí = 250 ks')
  );

  select public.apply_stock_movements_v13(v_movements) into v_result;
  if coalesce((v_result->>'inserted')::integer, 0) <> 4 then
    raise exception 'Dodatečné doplnění VN Machinery nevytvořilo čtyři pohyby: %.', v_result;
  end if;

  update public.route_machine_visit_items
  set actual_add_quantity = case id when 63643 then 1000 when 63644 then 1000 when 63647 then 982 when 63649 then 250 end,
      final_quantity = case id when 63643 then 2780 when 63644 then 2258.7 when 63647 then 2000 when 63649 then 276 end,
      operator_note = concat_ws(' ', nullif(operator_note, ''), 'Doplnění nahlášené po dokončení návštěvy a zapsané vedením 10. 12. 2026.'),
      updated_at = now()
  where visit_id = 2245 and id in (63643, 63644, 63647, 63649);

  update public.machine_coffee_containers
  set physical_count_source = 'route_correction',
      physical_count_visit_item_id = case id
        when 121 then 63643
        when 123 then 63644
        when 126 then 63647
        when 128 then 63649
      end,
      note = concat_ws(' ', nullif(note, ''), 'Doplnění nahlášené po návštěvě 2245, oprava vedením 10. 12. 2026.'),
      updated_at = now()
  where machine_id = 76 and id in (121, 123, 126, 128);

  select * into strict v_visit from public.route_machine_visits where id = 2245 for update;
  update public.route_machine_visits
  set coffee_preparation = jsonb_set(
        jsonb_set(
          jsonb_set(
            jsonb_set(coalesce(coffee_preparation, '{}'::jsonb), '{containers,121}', coalesce(coffee_preparation#>'{containers,121}', '{}'::jsonb) || '{"picked":true,"accepted":true,"packages":1,"pickDecision":"taken","movedPackages":1,"stockMismatch":false,"stockShortage":false,"pickSkipReason":"","physicalChecked":true,"offlineStockPending":false,"packagesManuallyAdjusted":true}'::jsonb, true),
            '{containers,123}', coalesce(coffee_preparation#>'{containers,123}', '{}'::jsonb) || '{"picked":true,"accepted":true,"packages":1,"pickDecision":"taken","movedPackages":1,"stockMismatch":false,"stockShortage":false,"pickSkipReason":"","physicalChecked":true,"offlineStockPending":false,"packagesManuallyAdjusted":true}'::jsonb, true
          ),
          '{containers,126}', coalesce(coffee_preparation#>'{containers,126}', '{}'::jsonb) || '{"picked":true,"accepted":true,"packages":1,"pickDecision":"taken","movedPackages":1,"stockMismatch":false,"stockShortage":false,"pickSkipReason":"","physicalChecked":true,"offlineStockPending":false,"packagesManuallyAdjusted":true}'::jsonb, true
        ),
        '{containers,128}', coalesce(coffee_preparation#>'{containers,128}', '{}'::jsonb) || '{"picked":true,"accepted":true,"packages":5,"pickDecision":"taken","movedPackages":5,"stockMismatch":false,"stockShortage":false,"pickSkipReason":"","physicalChecked":true,"offlineStockPending":false,"packagesManuallyAdjusted":true}'::jsonb, true
      ),
      operator_note = concat_ws(' ', nullif(operator_note, ''), 'Oprava vedením 10. 12. 2026: doplněna káva, smetana, Irish a 5 tyčí malých kelímků.'),
      correction_revision = correction_revision + 1,
      updated_at = now()
  where id = 2245;

  select jsonb_build_object(
    'request', to_jsonb(request),
    'items', (select jsonb_agg(to_jsonb(item) order by item.id) from public.mobile_stock_request_items item where item.request_id = request.id),
    'request_movements', (select jsonb_agg(to_jsonb(movement) order by movement.id) from public.stock_movements_v13 movement where movement.reference_type = 'mobile_stock_request' and movement.reference_id = 'mobile-stock:728'),
    'visit', (select to_jsonb(visit) from public.route_machine_visits visit where visit.id = 2245),
    'visit_items', (select jsonb_agg(to_jsonb(item) order by item.id) from public.route_machine_visit_items item where item.visit_id = 2245),
    'vn_containers', (select jsonb_agg(to_jsonb(container) order by container.id) from public.machine_coffee_containers container where container.machine_id = 76 and container.active),
    'extra_movements', (select jsonb_agg(to_jsonb(movement) order by movement.id) from public.stock_movements_v13 movement where movement.reference_id like 'route_visit_2245_container_%_manager_extra_20261210')
  ) into v_after
  from public.mobile_stock_requests request
  where request.id = 728;

  insert into public.route_visit_corrections (visit_id, actor_id, reason, before_data, after_data)
  values (2245, v_actor, 'Doplnění nahlášené po dokončení návštěvy VN Machinery dne 10. 12. 2026.', v_before, v_after);

  insert into public.repair_kristyna_load728_vn2245_audit_20261210 (repair_key, before_data, after_data)
  values ('load-728-and-vn-2245', v_before, v_after);
end;
$$;

commit;

select jsonb_pretty(jsonb_build_object(
  'request_728', (
    select jsonb_build_object(
      'status', status,
      'confirmed_at', confirmed_at,
      'stock_applied_at', stock_applied_at,
      'stock_reference_id', stock_reference_id
    ) from public.mobile_stock_requests where id = 728
  ),
  'request_movement_count', (
    select count(*) from public.stock_movements_v13
    where reference_type = 'mobile_stock_request' and reference_id = 'mobile-stock:728'
  ),
  'request_base_quantities', (
    select jsonb_object_agg(product_id::text, quantity_base_units order by product_id)
    from public.stock_movements_v13
    where reference_type = 'mobile_stock_request' and reference_id = 'mobile-stock:728'
  ),
  'vn_extra_movement_count', (
    select count(*) from public.stock_movements_v13
    where reference_id like 'route_visit_2245_container_%_manager_extra_20261210'
  ),
  'visit_2245_revision', (
    select correction_revision from public.route_machine_visits where id = 2245
  ),
  'vn_corrected_items', (
    select jsonb_agg(jsonb_build_object(
      'id', id,
      'container_id', coffee_container_id,
      'added', actual_add_quantity,
      'final', final_quantity,
      'unit', unit
    ) order by id)
    from public.route_machine_visit_items
    where id in (63643, 63644, 63647, 63649)
  )
)) as verification;
