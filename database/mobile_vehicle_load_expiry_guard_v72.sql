-- OLVEND v72: prošlá nebo dneškem končící bagetová šarže se nesmí
-- nabídnout ani převést ze skladu do vozidla. Databázový trigger chrání
-- i starší/cachovanou verzi mobilní aplikace.

begin;

create or replace function public.guard_mobile_vehicle_load_batch_expiry_v72()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_expiry date;
  v_product public.products%rowtype;
  v_prague_today date := timezone('Europe/Prague', clock_timestamp())::date;
begin
  if new.movement_type <> 'load_vehicle'
     or coalesce(new.reference_type, '') not in ('mobile_stock_request', 'loading_session')
     or new.batch_id is null then
    return new;
  end if;

  select coalesce(batch.use_by_date, batch.best_before_date)
  into v_expiry
  from public.inventory_batches batch
  where batch.id = new.batch_id;

  if not found then
    raise exception 'Nakládku nelze dokončit: šarže #% neexistuje.', new.batch_id;
  end if;

  select product.*
  into v_product
  from public.products product
  join public.inventory_batches batch on batch.product_id = product.id
  where batch.id = new.batch_id;

  if v_expiry is null
     and (v_product.requires_batch_tracking
          or coalesce(v_product.expiry_tracking_mode, 'none') <> 'none') then
    raise exception 'Nakládku nelze dokončit: % nemá u šarže evidovanou expiraci.',
      coalesce(v_product.name, 'čerstvé zboží');
  end if;

  if v_expiry < v_prague_today
     or (
       v_expiry = v_prague_today
       and (
         upper(coalesce(v_product.sku, '')) in (
           'SIMPLY-DEBRECIN','SIMPLY-MLSKA','SIMPLY-PORIZEK','SIMPLY-SVACINKA',
           'SIMPLY-HAMKA','SIMPLY-NUGET','SIMPLY-CESTOVATEL-BBQ','HAME-KURECI-STRIPS'
         )
         or lower(coalesce(v_product.name, '')) like '%baget%'
       )
     ) then
    raise exception 'Nakládku nelze dokončit: % má neplatnou expiraci %.',
      coalesce(v_product.name, 'čerstvé zboží'), to_char(v_expiry, 'DD.MM.YYYY');
  end if;

  return new;
end
$$;

drop trigger if exists trg_mobile_vehicle_load_batch_expiry_v72
on public.stock_movements_v13;

create trigger trg_mobile_vehicle_load_batch_expiry_v72
before insert on public.stock_movements_v13
for each row execute function public.guard_mobile_vehicle_load_batch_expiry_v72();

revoke all on function public.guard_mobile_vehicle_load_batch_expiry_v72() from public, anon, authenticated;

comment on function public.guard_mobile_vehicle_load_batch_expiry_v72() is
  'Blokuje mobilní nakládku prošlé šarže a u baget také šarže s expirací v den nakládky.';

commit;

notify pgrst, 'reload schema';

select 'APPLIED: expired fresh batches cannot be loaded to vehicles' as result;

