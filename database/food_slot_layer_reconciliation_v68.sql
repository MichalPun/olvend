-- OLVEND v68: opravená návštěva nebo dokončení návštěvy musí synchronizovat
-- také autoritativní fyzické vrstvy. Dosavadní v66 aktualizovala pouze JSON
-- snapshot; vrstva pak mohla zůstat o kus nebo o celý druh pozadu.
begin;

create or replace function public.sync_food_visit_item_layers_v68(p_visit_item_id bigint)
returns boolean
language plpgsql
security definer
set search_path=public
as $$
declare
  v_item public.route_machine_visit_items%rowtype;
  v_slot public.machine_planogram_slots%rowtype;
  v_remaining jsonb;
  v_layer jsonb;
  v_product public.products%rowtype;
  v_order integer:=0;
  v_total integer:=0;
  v_front public.machine_planogram_slot_layers%rowtype;
  v_expiry date;
begin
  select item.* into v_item
  from public.route_machine_visit_items item
  join public.route_machine_visits visit on visit.id=item.visit_id
  where item.id=p_visit_item_id
    and item.item_kind='food_slot'
    and item.planogram_slot_id is not null
    and item.accepted_at is not null
    and item.final_quantity is not null
    and visit.status='completed';
  if not found then return false; end if;

  select * into v_slot
  from public.machine_planogram_slots
  where id=v_item.planogram_slot_id and machine_id=v_item.machine_id
  for update;
  if not found then return false; end if;

  -- Starší návštěva nesmí přepsat novější fyzické potvrzení.
  if exists(
    select 1
    from public.route_machine_visit_items newer
    join public.route_machine_visits newer_visit on newer_visit.id=newer.visit_id
    where newer.planogram_slot_id=v_item.planogram_slot_id
      and newer.item_kind='food_slot'
      and newer.accepted_at>v_item.accepted_at
      and newer_visit.status='completed'
  ) then return false; end if;

  if jsonb_typeof(coalesce(v_item.stock_composition,'[]'::jsonb))<>'array'
     or jsonb_array_length(coalesce(v_item.stock_composition,'[]'::jsonb))=0
     or coalesce(v_slot.current_units,0)>coalesce(v_item.final_quantity,0)+0.011 then
    return false;
  end if;

  v_remaining:=public.food_slot_remaining_composition_v66(v_item.stock_composition,v_slot.current_units);
  for v_layer in
    select value
    from jsonb_array_elements(v_remaining)
    where coalesce((value->>'quantity')::numeric,0)>0
  loop
    v_total:=v_total+round((v_layer->>'quantity')::numeric)::integer;
  end loop;
  if v_total<>round(coalesce(v_slot.current_units,0))::integer then return false; end if;

  delete from public.machine_planogram_slot_layers
  where planogram_slot_id=v_slot.id;

  for v_layer in
    select value
    from jsonb_array_elements(v_remaining)
    where coalesce((value->>'quantity')::numeric,0)>0
  loop
    select * into v_product
    from public.products
    where id=nullif(v_layer->>'product_id','')::bigint
       or sku=nullif(trim(v_layer->>'sku'),'')
    order by (id=nullif(v_layer->>'product_id','')::bigint) desc,active desc,id
    limit 1;
    if not found then
      raise exception 'Produkt fyzické vrstvy pozice % nebyl nalezen.',v_slot.id;
    end if;
    v_order:=v_order+1;
    insert into public.machine_planogram_slot_layers(
      planogram_slot_id,layer_order,product_id,product_sku,product_name,quantity,
      expiry_date,source,source_visit_id
    ) values(
      v_slot.id,v_order,v_product.id,v_product.sku,v_product.name,
      round((v_layer->>'quantity')::numeric)::integer,
      nullif(v_layer->>'expiry_date','')::date,'reconcile_v68',v_item.visit_id
    );
  end loop;

  select * into v_front
  from public.machine_planogram_slot_layers
  where planogram_slot_id=v_slot.id
  order by layer_order limit 1;
  select min(expiry_date) into v_expiry
  from public.machine_planogram_slot_layers
  where planogram_slot_id=v_slot.id and expiry_date is not null;

  update public.machine_planogram_slots
  set product_sku=coalesce(v_front.product_sku,primary_product_sku,product_sku),
      product_name=coalesce(v_front.product_name,primary_product_name,product_name),
      expiry_date=v_expiry,
      updated_at=now()
  where id=v_slot.id;
  return true;
end $$;

revoke all on function public.sync_food_visit_item_layers_v68(bigint)
  from public,anon,authenticated;

create or replace function public.sync_corrected_food_item_layers_v68()
returns trigger
language plpgsql
security definer
set search_path=public
as $$
begin
  perform public.sync_food_visit_item_layers_v68(new.id);
  return new;
end $$;

drop trigger if exists zz_food_item_layers_v68 on public.route_machine_visit_items;
create trigger zz_food_item_layers_v68
after insert or update of accepted_at,final_quantity,stock_composition
on public.route_machine_visit_items
for each row
when (new.item_kind='food_slot' and new.accepted_at is not null and new.final_quantity is not null)
execute function public.sync_corrected_food_item_layers_v68();

create or replace function public.sync_completed_food_visit_layers_v68()
returns trigger
language plpgsql
security definer
set search_path=public
as $$
declare v_item_id bigint;
begin
  if new.status<>'completed' or new.completed_at is null then return new; end if;
  for v_item_id in
    select id from public.route_machine_visit_items
    where visit_id=new.id and item_kind='food_slot'
      and accepted_at is not null and final_quantity is not null
    order by id
  loop
    perform public.sync_food_visit_item_layers_v68(v_item_id);
  end loop;
  return new;
end $$;

drop trigger if exists zz_route_visit_food_layers_v68 on public.route_machine_visits;
create trigger zz_route_visit_food_layers_v68
after insert or update of status,completed_at
on public.route_machine_visits
for each row
when (new.status='completed' and new.completed_at is not null)
execute function public.sync_completed_food_visit_layers_v68();

revoke all on function public.sync_corrected_food_item_layers_v68()
  from public,anon,authenticated;
revoke all on function public.sync_completed_food_visit_layers_v68()
  from public,anon,authenticated;

commit;

notify pgrst,'reload schema';
