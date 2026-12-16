-- Oprava ranních nakládek #745 a #746 podle fyzické kontroly:
-- v obou vozidlech je pouze dnešní nákladka, sklad BLUČINA po rozdělení prázdný,
-- fyzická expirace dnešní dodávky je 23. 12. 2026.

begin;

create table if not exists public.fresh_load_repair_audit_20261216 (
  repair_key text primary key,
  captured_at timestamptz not null default now(),
  payload jsonb not null
);

do $$
declare
  v_marker constant text := '[FRESH-LOAD-EXPIRY-REPAIR-20261216-V1]';
  v_payload jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(v_marker, 0));

  if exists (select 1 from public.fresh_load_repair_audit_20261216 where repair_key=v_marker) then
    raise exception 'Oprava % už byla provedena.', v_marker;
  end if;

  if (select count(*) from public.mobile_stock_requests where id in (745,746) and status='confirmed') <> 2 then
    raise exception 'Nakládky #745 a #746 už nejsou obě potvrzené; oprava zastavena.';
  end if;

  if (select coalesce(sum(coalesce(confirmed_quantity,prepared_quantity,requested_quantity)),0)
      from public.mobile_stock_request_items where request_id in (745,746)) <> 270 then
    raise exception 'Součet dnešních nakládek už není 270 ks; oprava zastavena.';
  end if;

  if exists (
    select 1
    from public.mobile_stock_request_items item
    where item.request_id in (745,746)
      and item.product_id not in (236,237,238,239,254,266,282)
  ) then
    raise exception 'Dnešní fresh doklady obsahují neočekávaný produkt; oprava zastavena.';
  end if;

  select jsonb_build_object(
    'requests',(select jsonb_agg(to_jsonb(r) order by r.id) from public.mobile_stock_requests r where r.id in (745,746)),
    'items',(select jsonb_agg(to_jsonb(i) order by i.id) from public.mobile_stock_request_items i where i.request_id in (745,746)),
    'batches',(select jsonb_agg(to_jsonb(b) order by b.id) from public.inventory_batches b where b.id between 1037 and 1056 and b.product_id in (236,237,238,239,254,266,282)),
    'balances',(select jsonb_agg(to_jsonb(bal) order by bal.stock_location_id,bal.product_id,bal.batch_id nulls first)
                from public.stock_location_balances bal
                where bal.stock_location_id in (1,58,93) and bal.product_id in (236,237,238,239,254,266,282)),
    'movements',(select jsonb_agg(to_jsonb(m) order by m.id) from public.stock_movements_v13 m
                 where m.reference_type='mobile_stock_request' and m.reference_id in ('mobile-stock:745','mobile-stock:746'))
  ) into v_payload;

  insert into public.fresh_load_repair_audit_20261216(repair_key,payload)
  values(v_marker,v_payload);
end
$$;

create temporary table desired_fresh_vehicle_balance(
  stock_location_id bigint not null,
  product_id bigint not null,
  batch_id bigint not null,
  quantity numeric(12,3) not null,
  primary key(stock_location_id,product_id)
) on commit drop;

insert into desired_fresh_vehicle_balance(stock_location_id,product_id,batch_id,quantity) values
  (58,239,1050,15),(58,266,1056,10),(58,236,1051,30),(58,254,1052,15),(58,238,1053,25),(58,237,1054,20),(58,282,1055,0),
  (93,282,1055,20),(93,239,1050,20),(93,266,1056,15),(93,236,1051,35),(93,254,1052,10),(93,238,1053,20),(93,237,1054,35);

-- Auditované korekční pohyby: nejprve odúčtování každého současného stavu,
-- potom zápis fyzicky potvrzeného stavu dnešní šarže.
insert into public.stock_movements_v13(
  product_id,batch_id,from_stock_location_id,to_stock_location_id,movement_type,
  quantity_base_units,reference_type,reference_id,note
)
select bal.product_id,bal.batch_id,bal.stock_location_id,null,'adjustment',
       bal.quantity_on_hand,'data_repair','fresh-load-expiry-20261216-v1',
       'Odstranění chybného evidenčního zůstatku před fyzickým srovnáním 16. 12. 2026.'
from public.stock_location_balances bal
where bal.stock_location_id in (1,58,93)
  and bal.product_id in (236,237,238,239,254,266,282)
  and bal.quantity_on_hand > 0;

insert into public.stock_movements_v13(
  product_id,batch_id,from_stock_location_id,to_stock_location_id,movement_type,
  quantity_base_units,reference_type,reference_id,note
)
select bal.product_id,bal.batch_id,null,bal.stock_location_id,'adjustment',
       abs(bal.quantity_on_hand),'data_repair','fresh-load-expiry-20261216-v1',
       'Vyrovnání chybného záporného evidenčního zůstatku před fyzickým srovnáním 16. 12. 2026.'
from public.stock_location_balances bal
where bal.stock_location_id in (1,58,93)
  and bal.product_id in (236,237,238,239,254,266,282)
  and bal.quantity_on_hand < 0;

update public.stock_location_balances
set quantity_on_hand=0, updated_at=now()
where stock_location_id in (1,58,93)
  and product_id in (236,237,238,239,254,266,282)
  and quantity_on_hand<>0;

insert into public.stock_location_balances(
  stock_location_id,product_id,batch_id,quantity_on_hand,reserved_quantity,updated_at
)
select desired.stock_location_id,desired.product_id,desired.batch_id,desired.quantity,0,now()
from desired_fresh_vehicle_balance desired
where desired.quantity>0
on conflict (stock_location_id,product_id,batch_id)
do update set quantity_on_hand=excluded.quantity_on_hand,updated_at=now();

insert into public.stock_movements_v13(
  product_id,batch_id,from_stock_location_id,to_stock_location_id,movement_type,
  quantity_base_units,reference_type,reference_id,note
)
select desired.product_id,desired.batch_id,null,desired.stock_location_id,'adjustment',
       desired.quantity,'data_repair','fresh-load-expiry-20261216-v1',
       'Fyzicky potvrzený stav dnešní nákladky; expirace 23. 12. 2026.'
from desired_fresh_vehicle_balance desired
where desired.quantity>0;

update public.inventory_batches
set use_by_date=date '2026-12-23',
    note=concat_ws(' · ',nullif(note,''),'Fyzická expirace dnešní dodávky ověřena 16. 12. 2026; oprava z 22./19. 12. na 23. 12. [FRESH-LOAD-EXPIRY-REPAIR-20261216-V1]')
where id in (1050,1051,1052,1053,1054,1055,1056);

update public.mobile_stock_request_items item
set batch_id=case item.product_id
      when 239 then 1050 when 236 then 1051 when 254 then 1052 when 238 then 1053
      when 237 then 1054 when 282 then 1055 when 266 then 1056 end,
    note=concat_ws(' · ',nullif(item.note,''),'Expirace fyzicky ověřena 23. 12. 2026 [FRESH-LOAD-EXPIRY-REPAIR-20261216-V1]'),
    updated_at=now()
where item.request_id in (745,746)
  and item.product_id in (236,237,238,239,254,266,282);

update public.mobile_stock_requests
set note=concat_ws(' · ',nullif(note,''),'Fyzický stav nákladky a expirace 23. 12. 2026 srovnány [FRESH-LOAD-EXPIRY-REPAIR-20261216-V1]'),
    updated_at=now()
where id in (745,746);

do $$
begin
  if exists (
    select 1 from public.stock_location_balances
    where stock_location_id=1 and product_id in (236,237,238,239,254,266,282)
      and quantity_on_hand<>0
  ) then raise exception 'Sklad BLUČINA po opravě není u dnešních baget nulový.'; end if;

  if exists (
    select 1
    from desired_fresh_vehicle_balance desired
    left join public.stock_location_balances bal
      on bal.stock_location_id=desired.stock_location_id and bal.product_id=desired.product_id
     and bal.batch_id=desired.batch_id
    where coalesce(bal.quantity_on_hand,0)<>desired.quantity
  ) then raise exception 'Cílové stavy vozidel neodpovídají dnešní nákladce.'; end if;

  if exists (
    select 1 from public.stock_location_balances bal
    join desired_fresh_vehicle_balance desired
      on desired.stock_location_id=bal.stock_location_id and desired.product_id=bal.product_id
    where bal.quantity_on_hand<>0 and bal.batch_id is distinct from desired.batch_id
  ) then raise exception 'Na vozidle zůstala stará bagetová šarže.'; end if;

  if (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances
      where stock_location_id=58 and product_id in (236,237,238,239,254,266,282))<>115 then
    raise exception 'Kristýnino vozidlo nemá po opravě 115 ks.';
  end if;

  if (select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances
      where stock_location_id=93 and product_id in (236,237,238,239,254,266,282))<>155 then
    raise exception 'Michalovo vozidlo nemá po opravě 155 ks.';
  end if;

  if exists (select 1 from public.inventory_batches where id in (1050,1051,1052,1053,1054,1055,1056) and use_by_date<>date '2026-12-23') then
    raise exception 'Některá dnešní šarže nemá expiraci 23. 12. 2026.';
  end if;
end
$$;

commit;

select jsonb_build_object(
  'warehouse_bagettes',(
    select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances
    where stock_location_id=1 and product_id in (236,237,238,239,254,266,282)
  ),
  'kristyna_bagettes',(
    select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances
    where stock_location_id=58 and product_id in (236,237,238,239,254,266,282)
  ),
  'michal_bagettes',(
    select coalesce(sum(quantity_on_hand),0) from public.stock_location_balances
    where stock_location_id=93 and product_id in (236,237,238,239,254,266,282)
  ),
  'expiry_dates',(
    select jsonb_agg(jsonb_build_object('batch_id',id,'product_id',product_id,'expiry',use_by_date) order by id)
    from public.inventory_batches where id in (1050,1051,1052,1053,1054,1055,1056)
  )
) as result;

