begin;

create or replace function public.validate_coffee_container_stock_product_v73()
returns trigger
language plpgsql
as $$
declare
  v_category text;
  v_usage_type text;
  v_base_unit text;
  v_product_name text;
  v_product_note text;
begin
  if new.active is not true then
    return new;
  end if;

  if new.product_id is null then
    raise exception 'Aktivní zásobník % automatu % musí mít skladový produkt.', new.container_code, new.machine_id;
  end if;

  select product_category, usage_type, base_unit, name, note
  into v_category, v_usage_type, v_base_unit, v_product_name, v_product_note
  from public.products
  where id = new.product_id
    and active = true;

  if not found then
    raise exception 'Produkt % pro zásobník % automatu % neexistuje nebo není aktivní.', new.product_id, new.container_code, new.machine_id;
  end if;

  if v_usage_type = 'direct_sale'
    or v_category = 'beverage_ready'
    or coalesce(v_product_note, '') ilike '%[olvend_product_kind:hot_drink]%'
  then
    raise exception 'Hotový nápoj % nelze uložit do surovinového zásobníku % automatu %.', v_product_name, new.container_code, new.machine_id;
  end if;

  if lower(coalesce(new.unit, '')) in ('g', 'kg')
    and lower(coalesce(v_base_unit, '')) not in ('g', 'kg')
  then
    raise exception 'Zásobník % je vedený v %, ale produkt % má základní jednotku %.', new.container_code, new.unit, v_product_name, v_base_unit;
  end if;

  if lower(coalesce(new.unit, '')) = 'ks'
    and lower(coalesce(v_base_unit, '')) <> 'ks'
  then
    raise exception 'Zásobník % je vedený v kusech, ale produkt % má základní jednotku %.', new.container_code, v_product_name, v_base_unit;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validate_coffee_container_stock_product_v73
on public.machine_coffee_containers;

create trigger trg_validate_coffee_container_stock_product_v73
before insert or update of product_id, active, unit
on public.machine_coffee_containers
for each row
execute function public.validate_coffee_container_stock_product_v73();

do $$
declare
  v_matcha_product public.products%rowtype;
  v_request_status text;
  v_request_stock_applied_at timestamptz;
  v_updated integer;
begin
  select *
  into v_matcha_product
  from public.products
  where id = 143
    and sku = '262'
    and product_category = 'ingredient'
    and usage_type = 'recipe_consumption'
    and lower(base_unit) = 'kg'
    and active = true;

  if not found then
    raise exception 'Surovina AG PRO Matcha Latte Malina 1 kg / SKU 262 nebyla nalezena v očekávaném stavu.';
  end if;

  update public.machine_coffee_containers
  set product_id = v_matcha_product.id,
      product_sku = v_matcha_product.sku,
      product_name = v_matcha_product.name,
      note = case
        when coalesce(note, '') ilike '%oprava vazby 9. 12. 2026%'
          then note
        else concat_ws(' ', nullif(note, ''), 'Oprava vazby 9. 12. 2026: Z6 je surovina SKU 262, nikoli hotový nápoj SKU 267.')
      end,
      updated_at = now()
  where id = 213
    and machine_id = 101
    and container_code = 'Z6'
    and active = true
    and (
      product_id = 147
      or product_sku = '267'
      or product_id = v_matcha_product.id
    );

  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception 'Zásobník Z6 automatu 101 nebyl nalezen v očekávaném stavu.';
  end if;

  update public.vehicle_auto_load_profiles profile
  set active = false,
      note = case
        when coalesce(profile.note, '') ilike '%hotový nápoj není skladová položka pro nakládku%'
          then profile.note
        else concat_ws(' ', nullif(profile.note, ''), 'Vypnuto 9. 12. 2026: hotový nápoj není skladová položka pro nakládku.')
      end,
      updated_at = now()
  from public.products product
  where product.id = profile.product_id
    and (
      (product.usage_type = 'direct_sale' and product.product_category = 'beverage_ready')
      or coalesce(product.note, '') ilike '%[olvend_product_kind:hot_drink]%'
    );

  if exists (
    select 1
    from public.mobile_stock_request_items
    where id = 8365
      and request_id = 728
      and product_id = 147
  ) then
    select status, stock_applied_at
    into v_request_status, v_request_stock_applied_at
    from public.mobile_stock_requests
    where id = 728
    for update;

    if v_request_status <> 'requested' or v_request_stock_applied_at is not null then
      raise exception 'Požadavek 728 už není bezpečné opravit: stav %, sklad aplikován %.', v_request_status, v_request_stock_applied_at;
    end if;

    update public.mobile_stock_requests request
    set calculation_snapshot = jsonb_set(
          coalesce(request.calculation_snapshot, '{}'::jsonb),
          '{rows}',
          coalesce((
            select jsonb_agg(row_value)
            from jsonb_array_elements(coalesce(request.calculation_snapshot->'rows', '[]'::jsonb)) row_value
            where coalesce((row_value->>'product_id')::bigint, 0) <> 147
          ), '[]'::jsonb),
          true
        ),
        note = case
          when coalesce(request.note, '') ilike '%chybný řádek sku 267 odstraněn%'
            then request.note
          else concat_ws(' · ', nullif(request.note, ''), 'Oprava 9. 12. 2026: chybný řádek SKU 267 odstraněn; zásobník Z6 opraven na surovinu SKU 262.')
        end,
        updated_at = now()
    where request.id = 728;

    delete from public.mobile_stock_request_items
    where id = 8365
      and request_id = 728
      and product_id = 147;
  end if;

  select status, stock_applied_at
  into v_request_status, v_request_stock_applied_at
  from public.mobile_stock_requests
  where id = 728
  for update;

  if v_request_status = 'requested' and v_request_stock_applied_at is null then
    insert into public.mobile_stock_request_items (
      request_id,
      product_id,
      product_name,
      sku,
      unit,
      requested_quantity,
      prepared_quantity,
      note
    )
    select
      728,
      v_matcha_product.id,
      v_matcha_product.name,
      v_matcha_product.sku,
      v_matcha_product.base_unit,
      1,
      1,
      'Oprava výpočtu po přepojení Z6: 3 kg potřeba trasy + 2 kg provozní rezerva − 4 kg v autě = 1 kg k vychystání.'
    where not exists (
      select 1
      from public.mobile_stock_request_items
      where request_id = 728
        and product_id = v_matcha_product.id
    );

    update public.mobile_stock_requests request
    set calculation_snapshot = jsonb_set(
          coalesce(request.calculation_snapshot, '{}'::jsonb),
          '{rows}',
          coalesce((
            select jsonb_agg(
              case
                when coalesce((row_value->>'product_id')::bigint, 0) = v_matcha_product.id then
                  row_value || jsonb_build_object(
                    'route_need', 3,
                    'safety_stock', 2,
                    'calculated_required', 1,
                    'suggested_quantity', 1,
                    'approved_quantity', 1,
                    'status', 'recommended',
                    'reasons', jsonb_build_array(
                      'doplnit prázdný Z6 automatu 101 do 3 kg',
                      'na autě zůstává minimálně 2 kg kávové suroviny jako provozní rezerva'
                    )
                  )
                else row_value
              end
            )
            from jsonb_array_elements(coalesce(request.calculation_snapshot->'rows', '[]'::jsonb)) row_value
          ), '[]'::jsonb),
          true
        ),
        note = case
          when coalesce(request.note, '') ilike '%správná surovina sku 262 doplněna 1 kg%'
            then request.note
          else concat_ws(' · ', nullif(request.note, ''), 'Správná surovina SKU 262 doplněna 1 kg podle opravené potřeby trasy.')
        end,
        updated_at = now()
    where request.id = 728;
  elsif not exists (
    select 1
    from public.mobile_stock_request_items
    where request_id = 728
      and product_id = v_matcha_product.id
  ) then
    raise exception 'Správnou surovinu SKU 262 už nelze bezpečně doplnit do požadavku 728: stav %, sklad aplikován %.', v_request_status, v_request_stock_applied_at;
  end if;

  if exists (
    select 1
    from public.machine_coffee_containers container
    join public.products product on product.id = container.product_id
    where container.active
      and (
        product.usage_type = 'direct_sale'
        or product.product_category = 'beverage_ready'
        or coalesce(product.note, '') ilike '%[olvend_product_kind:hot_drink]%'
      )
  ) then
    raise exception 'Po opravě zůstal aktivní zásobník navázaný na hotový nápoj.';
  end if;
end;
$$;

comment on function public.validate_coffee_container_stock_product_v73() is
  'Blokuje hotové nápoje a nekompatibilní měrné jednotky v surovinových zásobnících kávovarů.';

commit;

select jsonb_pretty(jsonb_build_object(
  'container', (
    select jsonb_build_object(
      'id', id, 'machine_id', machine_id, 'container_code', container_code,
      'product_id', product_id, 'product_sku', product_sku, 'product_name', product_name,
      'capacity_quantity', capacity_quantity, 'current_quantity', current_quantity, 'unit', unit
    )
    from public.machine_coffee_containers
    where id = 213
  ),
  'invalid_active_containers', (
    select count(*)
    from public.machine_coffee_containers container
    join public.products product on product.id = container.product_id
    where container.active
      and (
        product.usage_type = 'direct_sale'
        or product.product_category = 'beverage_ready'
        or coalesce(product.note, '') ilike '%[olvend_product_kind:hot_drink]%'
      )
  ),
  'request_728_product_147_items', (
    select count(*)
    from public.mobile_stock_request_items
    where request_id = 728 and product_id = 147
  ),
  'request_728_product_143', (
    select jsonb_build_object(
      'items', count(*),
      'requested_quantity', coalesce(sum(requested_quantity), 0),
      'prepared_quantity', coalesce(sum(prepared_quantity), 0),
      'unit', max(unit)
    )
    from public.mobile_stock_request_items
    where request_id = 728 and product_id = 143
  ),
  'active_hot_drink_profiles', (
    select count(*)
    from public.vehicle_auto_load_profiles profile
    join public.products product on product.id = profile.product_id
    where profile.active
      and (
        (product.usage_type = 'direct_sale' and product.product_category = 'beverage_ready')
        or coalesce(product.note, '') ilike '%[olvend_product_kind:hot_drink]%'
      )
  )
)) as verification;
