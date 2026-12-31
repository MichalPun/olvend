begin;

create table if not exists public.stock_year_end_snapshots (
  balance_on date primary key,
  cutoff_at timestamptz not null,
  captured_at timestamptz not null check (captured_at >= cutoff_at),
  evidence jsonb not null
);
alter table public.stock_year_end_snapshots enable row level security;
revoke all on public.stock_year_end_snapshots from public, anon, authenticated;
grant select on public.stock_year_end_snapshots to service_role;

create or replace function public.build_year_end_stock_evidence(p_cutoff_at timestamptz)
returns jsonb language sql stable set search_path = public, pg_temp as $$
  with locations as materialized (
    select l.id, l.location_type, l.name, l.warehouse_id, l.vehicle_id, l.machine_id, l.planogram_slot_id, l.active
    from public.stock_locations l
    where l.location_type in ('warehouse','vehicle','machine','machine_slot')
      and (l.active or exists (
        select 1 from public.stock_location_balances b
        where b.stock_location_id=l.id and b.quantity_on_hand<>0
      ))
  ),
  machines as materialized (
    select m.id, m.evidence_number, m.name, m.machine_type, m.status, m.location_id, m.stock_initialized_at
    from public.machines m where m.active
  ),
  balances as (
    select b.id,b.stock_location_id,b.product_id,b.batch_id,b.quantity_on_hand,b.reserved_quantity,b.updated_at,
      p.name as product_name,p.sku,p.base_unit,i.lot_code,i.best_before_date,i.use_by_date
    from public.stock_location_balances b join locations l on l.id=b.stock_location_id
    join public.products p on p.id=b.product_id
    left join public.inventory_batches i on i.id=b.batch_id
  ),
  slots as (
    select s.id,s.machine_id,s.slot_code,s.product_name,s.product_sku,s.primary_product_id,
      s.current_units,s.physical_composition,s.physical_counted_at,s.physical_count_units,s.updated_at,
      s.changeover_old_units,s.changeover_new_units,s.pending_product_id,s.pending_product_sku
    from public.machine_planogram_slots s join machines m on m.id=s.machine_id where s.active
  ),
  containers as (
    select c.id,c.machine_id,c.container_code,c.product_id,c.product_sku,c.product_name,
      c.current_quantity,c.unit,c.physical_counted_at,c.physical_count_source,c.updated_at
    from public.machine_coffee_containers c join machines m on m.id=c.machine_id where c.active
  ),
  telemetry as (
    select t.id,t.machine_id,t.provider,t.last_seen_at,t.connectivity_status,t.updated_at
    from public.machine_telemetry_state t join machines m on m.id=t.machine_id
  ),
  vehicles as (
    select v.id,v.name,v.plate,v.current_odometer_km,v.updated_at from public.vehicles v where v.active
  ),
  movements_after_cutoff as (
    select s.id,s.created_at,s.from_stock_location_id,s.to_stock_location_id,s.product_id,s.batch_id,
      s.movement_type,s.quantity_base_units
    from public.stock_movements_v13 s
    where s.created_at >= p_cutoff_at and (s.from_stock_location_id in (select id from locations)
      or s.to_stock_location_id in (select id from locations))
  )
  select jsonb_build_object(
    'locations', coalesce((select jsonb_agg(to_jsonb(row) order by row.id) from locations row),'[]'::jsonb),
    'balances', coalesce((select jsonb_agg(to_jsonb(row) order by row.id) from balances row),'[]'::jsonb),
    'machines', coalesce((select jsonb_agg(to_jsonb(row) order by row.id) from machines row),'[]'::jsonb),
    'slots', coalesce((select jsonb_agg(to_jsonb(row) order by row.id) from slots row),'[]'::jsonb),
    'containers', coalesce((select jsonb_agg(to_jsonb(row) order by row.id) from containers row),'[]'::jsonb),
    'telemetry', coalesce((select jsonb_agg(to_jsonb(row) order by row.id) from telemetry row),'[]'::jsonb),
    'vehicles', coalesce((select jsonb_agg(to_jsonb(row) order by row.id) from vehicles row),'[]'::jsonb),
    'movements_after_cutoff', coalesce((select jsonb_agg(to_jsonb(row) order by row.id) from movements_after_cutoff row),'[]'::jsonb)
  );
$$;

revoke all on function public.build_year_end_stock_evidence(timestamptz) from public, anon, authenticated;
grant execute on function public.build_year_end_stock_evidence(timestamptz) to service_role;

create or replace function public.capture_year_end_stock_2026()
returns boolean language plpgsql set search_path = public, pg_temp as $$
declare
  cutoff constant timestamptz := '2027-01-01 00:00:00 Europe/Prague';
  captured timestamptz := clock_timestamp();
begin
  if captured >= cutoff and captured < cutoff + interval '5 minutes' then
    insert into public.stock_year_end_snapshots (balance_on,cutoff_at,captured_at,evidence)
    select date '2026-12-31',cutoff,captured,public.build_year_end_stock_evidence(cutoff)
    where not exists (select 1 from public.stock_year_end_snapshots where balance_on='2026-12-31')
    on conflict (balance_on) do nothing;
  end if;

  if exists (select 1 from public.stock_year_end_snapshots where balance_on='2026-12-31')
      or captured >= cutoff + interval '5 minutes' then
    perform cron.unschedule(jobid) from cron.job where jobname='olvend-year-end-stock-2026';
  end if;

  return exists (select 1 from public.stock_year_end_snapshots where balance_on='2026-12-31');
end;
$$;

revoke all on function public.capture_year_end_stock_2026() from public, anon, authenticated;

do $$
begin
  if current_setting('cron.timezone',true) not in ('GMT','UTC') then
    raise exception 'Unexpected pg_cron timezone';
  end if;
  if clock_timestamp() >= timestamptz '2027-01-01 00:00:00 Europe/Prague' then
    raise exception 'The year-end stock capture time has passed';
  end if;
  perform cron.schedule('olvend-year-end-stock-2026','0-5 23 31 12 *',
    'select public.capture_year_end_stock_2026()');
end;
$$;

commit;
