begin;
set local lock_timeout = '4s';

do $$
declare
  v_warehouse_location_id constant bigint := 1;
  v_vivaro_location_id constant bigint := 3;
  v_return_reference constant text := 'manual-transfer:vivaro-20270102';
  v_sale_reference constant text := 'sales-document:FV270009:1798804480597';
  v_source_cutoff timestamptz;
  v_return_kg numeric;
  v_return_ks numeric;
  v_return_lines integer;
begin
  select s.cutoff_at into strict v_source_cutoff from public.stock_year_end_snapshots s
  where s.balance_on=date '2026-12-31';
  perform 1 from public.stock_year_end_counts_2026 s
  join public.stock_locations l on l.id=s.location_id and l.name='BLUČINA' and l.location_type='warehouse'
  where s.location_id=v_warehouse_location_id and s.scope='warehouse' for update of s;
  if not found or not exists (
    select 1 from public.stock_locations l join public.vehicles v on v.id=l.vehicle_id
    where l.id=v_vivaro_location_id and l.location_type='vehicle' and v.plate='3BJ1780'
  ) then raise exception 'Nelze ověřit soupis Blučiny a skladovou lokaci Vivara.';
  end if;

  select count(*),sum(m.quantity_base_units) filter(where p.base_unit='kg'),
    sum(m.quantity_base_units) filter(where p.base_unit='ks')
  into v_return_lines,v_return_kg,v_return_ks
  from public.stock_movements_v13 m join public.products p on p.id=m.product_id
  where m.reference_id=v_return_reference and m.movement_type='return'
    and m.from_stock_location_id=v_vivaro_location_id and m.to_stock_location_id=v_warehouse_location_id
    and m.created_at>=v_source_cutoff;
  if (v_return_lines,v_return_kg,v_return_ks) is distinct from (27,6.5::numeric,949::numeric)
    or (select count(*) from public.stock_movements_v13 where reference_id=v_return_reference)<>27
    or (select count(*) from public.stock_movements_v13 m
        where m.reference_id=v_sale_reference and m.movement_type='sale'
          and m.from_stock_location_id=v_warehouse_location_id and m.to_stock_location_id is null and m.created_at>=v_source_cutoff
          and ((m.id=367194 and m.product_id=28 and m.quantity_base_units=322)
            or (m.id=367195 and m.product_id=26 and m.quantity_base_units=30)))<>2
  then raise exception 'Zdrojové pohyby nesouhlasí s potvrzenou vratkou a prosincovým výdejem.';
  end if;

  insert into public.stock_year_end_cutoff_adjustments_2026
    (location_id,movement_id,product_id,quantity_delta,source_label)
  select v_warehouse_location_id,m.id,m.product_id,
    case when m.reference_id=v_return_reference then m.quantity_base_units else -m.quantity_base_units end,
    case when m.reference_id=v_return_reference then 'Vratka z Vivara 3BJ 1780'
      else 'Prosincový výdej mléka a kávy · FV270009' end
  from public.stock_movements_v13 m
  where m.reference_id=v_return_reference or (m.reference_id=v_sale_reference and m.id in (367194,367195))
  on conflict (location_id,movement_id) do nothing;

  if (select count(*) from public.stock_year_end_cutoff_adjustments_2026 a
        join public.stock_movements_v13 m on m.id=a.movement_id and m.product_id=a.product_id
        where a.location_id=v_warehouse_location_id and (
          (m.reference_id=v_return_reference and a.quantity_delta=m.quantity_base_units
            and a.source_label='Vratka z Vivara 3BJ 1780')
          or (m.reference_id=v_sale_reference and m.id in (367194,367195)
            and a.quantity_delta=-m.quantity_base_units and a.source_label='Prosincový výdej mléka a kávy · FV270009')))<>29
  then raise exception 'Uložené korekce nesouhlasí s potvrzenými pohyby.';
  end if;
end $$;

commit;
