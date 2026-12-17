-- Zařazení červeného Fiatu Fiorino do vozového parku OLMIKA.
-- Zdroj: technický protokol č. 09779K00704, vypracován 11. 12. 2026.
-- RZ ani stav tachometru nejsou ve zdroji uvedeny. GPS zatím není instalováno.

do $$
declare
  v_warehouse_id bigint;
  v_vehicle_id bigint;
  v_plate constant text := 'BEZ SPZ 6E67072';
  v_vin constant text := 'ZFA22500006E67072';
begin
  select id
    into strict v_warehouse_id
  from public.warehouses
  where active is true
    and code = 'HLAVNÍ'
    and name = 'BLUČINA';

  select id
    into v_vehicle_id
  from public.vehicles
  where plate = v_plate
     or coalesce(note, '') ilike '%' || v_vin || '%'
  order by id
  limit 1;

  if v_vehicle_id is null then
    insert into public.vehicles (
      name,
      plate,
      brand,
      model,
      warehouse_id,
      current_odometer_km,
      note,
      active,
      fuel_type,
      target_consumption_l_100km,
      service_scope,
      image_path,
      mojio_vehicle_id
    ) values (
      'Fiat Fiorino',
      v_plate,
      'Fiat',
      'Fiorino 1.3 MultiJet',
      v_warehouse_id,
      null,
      'VIN ' || v_vin ||
        ' · červená · skříňový nákladní automobil N1 · typ 225 · varianta/verze BXH1A/C0Y' ||
        ' · 1 248 cm3 · 70 kW · nafta · 2 místa · provozní/povolená hmotnost 1 165/1 750 kg' ||
        ' · kombinovaná spotřeba dle technického protokolu 4,4 l/100 km' ||
        ' · RZ a stav tachometru ve zdroji neuvedeny; dočasný identifikátor ' || v_plate ||
        ' · bez GPS · technický protokol 09779K00704, vypracován 11. 12. 2026.',
      true,
      'diesel',
      4.4,
      'coffee_only',
      'https://raw.githubusercontent.com/MichalPun/olvend/d70d7cc05a5beee66a3cc9d457f583b12cebb5d8/assets/vehicle-images/fiat-fiorino-red-zfa22500006e67072.png',
      null
    )
    returning id into v_vehicle_id;
  else
    update public.vehicles
    set
      name = 'Fiat Fiorino',
      plate = v_plate,
      brand = 'Fiat',
      model = 'Fiorino 1.3 MultiJet',
      warehouse_id = v_warehouse_id,
      fuel_type = 'diesel',
      target_consumption_l_100km = 4.4,
      service_scope = 'coffee_only',
      image_path = 'https://raw.githubusercontent.com/MichalPun/olvend/d70d7cc05a5beee66a3cc9d457f583b12cebb5d8/assets/vehicle-images/fiat-fiorino-red-zfa22500006e67072.png',
      mojio_vehicle_id = null,
      active = true,
      note = 'VIN ' || v_vin ||
        ' · červená · skříňový nákladní automobil N1 · typ 225 · varianta/verze BXH1A/C0Y' ||
        ' · 1 248 cm3 · 70 kW · nafta · 2 místa · provozní/povolená hmotnost 1 165/1 750 kg' ||
        ' · kombinovaná spotřeba dle technického protokolu 4,4 l/100 km' ||
        ' · RZ a stav tachometru ve zdroji neuvedeny; dočasný identifikátor ' || v_plate ||
        ' · bez GPS · technický protokol 09779K00704, vypracován 11. 12. 2026.'
    where id = v_vehicle_id;
  end if;

  if not exists (
    select 1
    from public.stock_locations
    where location_type = 'vehicle'
      and vehicle_id = v_vehicle_id
      and active is true
  ) then
    insert into public.stock_locations (
      location_type,
      name,
      vehicle_id,
      active,
      note
    ) values (
      'vehicle',
      'Fiat Fiorino · ' || v_plate,
      v_vehicle_id,
      true,
      'Sklad vozidla · výchozí umístění BLUČINA · založeno 17. 12. 2026.'
    );
  end if;

  -- Vozidlo zatím nemá GPS. Pro mapu flotily proto udržujeme pouze ruční,
  -- výslovně offline parkovací bod na souřadnicích skladu Blučina.
  insert into public.vehicle_live_positions (
    mojio_vehicle_id,
    vehicle_name,
    is_online,
    is_parked,
    latitude,
    longitude,
    address,
    issue_count,
    diagnostic_codes,
    source_updated_at,
    ingested_at,
    vehicle_id
  ) values (
    'manual:vehicle:' || v_vehicle_id,
    'Fiat Fiorino',
    false,
    true,
    49.0531848,
    16.6270199,
    'Blučina 627 · ruční poloha · bez GPS',
    0,
    '[]'::jsonb,
    now(),
    now(),
    v_vehicle_id
  )
  on conflict (mojio_vehicle_id) do update set
    vehicle_name = excluded.vehicle_name,
    is_online = false,
    is_parked = true,
    latitude = excluded.latitude,
    longitude = excluded.longitude,
    address = excluded.address,
    issue_count = 0,
    diagnostic_codes = '[]'::jsonb,
    source_updated_at = now(),
    ingested_at = now(),
    vehicle_id = excluded.vehicle_id;
end;
$$;

select
  vehicle.id,
  vehicle.name,
  vehicle.plate,
  vehicle.brand,
  vehicle.model,
  warehouse.name as warehouse,
  vehicle.fuel_type,
  vehicle.service_scope,
  vehicle.image_path,
  vehicle.mojio_vehicle_id,
  vehicle.current_odometer_km,
  vehicle.note,
  stock_location.id as stock_location_id,
  stock_location.name as stock_location_name
from public.vehicles vehicle
left join public.warehouses warehouse on warehouse.id = vehicle.warehouse_id
left join public.stock_locations stock_location
  on stock_location.vehicle_id = vehicle.id
 and stock_location.location_type = 'vehicle'
 and stock_location.active is true
where vehicle.note ilike '%ZFA22500006E67072%';
