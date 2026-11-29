-- Correct the 30 November BAPA allocation from theoretical fill-to-full
-- to a demand-weighted load based on the last 14 days of bagette sales.
begin;

do $block$
declare
  v_order_id bigint;
  v_cestovatel_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('bapa-20261130-allocation-v2', 0));

  select id into strict v_order_id
  from public.purchase_orders
  where note like '%[BAPA-20261130-AUTO-RECEIPT-V1]%'
  order by id desc limit 1;

  select id into strict v_cestovatel_id
  from public.products
  where sku = 'SIMPLY-CESTOVATEL-BBQ' and active;

  if (select sum(ordered_quantity) from public.purchase_order_items where purchase_order_id=v_order_id) <> 289
     or (select count(*) from public.purchase_order_items where purchase_order_id=v_order_id) <> 7 then
    raise exception 'Objednávka BAPA už neodpovídá 289 ks v sedmi položkách.';
  end if;

  if exists (
    select 1 from (values
      (242::bigint,'9133f82b-89a6-4581-955c-d2138b947a8d'::uuid),
      (243::bigint,'ba6be55d-1b4c-4c59-a995-274157d61306'::uuid),
      (244::bigint,'abad3293-29a0-4668-97c5-0c6fa08ece0f'::uuid)
    ) expected(route_id,employee_id)
    left join public.route_plans route on route.id=expected.route_id
    where route.id is null
       or route.planning_date<>date '2026-11-30'
       or route.planned_employee_id<>expected.employee_id
       or route.execution_status<>'assigned'
  ) then
    raise exception 'Zítřejší trasy nebo operátoři se změnili.';
  end if;

  update public.route_plans route
  set route_payload=jsonb_set(
        coalesce(route.route_payload,'{}'::jsonb),
        '{fresh_load_recommendation_override}',
        case route.id
          when 242 then jsonb_build_object(
            'valid_for_date','2026-11-30','source','approved_allocation_demand_weighted',
            'purchase_order_id',v_order_id,'warehouse_quantity',81,
            'items',jsonb_build_array(
              jsonb_build_object('product_id',239,'quantity',8),
              jsonb_build_object('product_id',236,'quantity',18),
              jsonb_build_object('product_id',254,'quantity',10),
              jsonb_build_object('product_id',238,'quantity',16),
              jsonb_build_object('product_id',237,'quantity',15),
              jsonb_build_object('product_id',266,'quantity',14)
            )
          )
          when 243 then jsonb_build_object(
            'valid_for_date','2026-11-30','source','approved_allocation_demand_weighted',
            'purchase_order_id',v_order_id,'warehouse_quantity',11,
            'items',jsonb_build_array(
              jsonb_build_object('product_id',237,'quantity',4),
              jsonb_build_object('product_id',238,'quantity',3),
              jsonb_build_object('product_id',254,'quantity',4)
            )
          )
          when 244 then jsonb_build_object(
            'valid_for_date','2026-11-30','source','approved_allocation_demand_weighted',
            'purchase_order_id',v_order_id,'warehouse_quantity',197,
            'items',jsonb_build_array(
              jsonb_build_object('product_id',239,'quantity',27),
              jsonb_build_object('product_id',236,'quantity',47),
              jsonb_build_object('product_id',254,'quantity',11),
              jsonb_build_object('product_id',238,'quantity',40),
              jsonb_build_object('product_id',237,'quantity',46),
              jsonb_build_object('product_id',266,'quantity',21),
              jsonb_build_object('product_id',v_cestovatel_id,'quantity',5,'destination','Sportisimo')
            )
          )
        end,
        true
      ),
      updated_at=now()
  where route.id in (242,243,244);

  insert into public.daily_instructions (
    title,message,target_type,target_employee_id,target_role,
    valid_from,valid_to,is_persistent,priority,requires_acknowledgement,
    is_active,created_by_employee_id,instruction_type,instruction_payload,source_reference
  ) values
  (
    'Bagety na trasu – 81 ks',
    E'Při ranní nakládce v BLUČINĚ vezmi celkem 81 ks:\n\n8 ks – Kuřecí Strips 224 g\n18 ks – Debrecín 140 g\n10 ks – Hamka 146 g\n16 ks – Mlska 144 g\n15 ks – Pořízek 136 g\n14 ks – Nuget 185 g\n\nBagety při převzetí přepočítej a potvrď.',
    'employee','9133f82b-89a6-4581-955c-d2138b947a8d',null,
    date '2026-11-30',date '2026-11-30',false,'critical',true,true,
    'abad3293-29a0-4668-97c5-0c6fa08ece0f','general',
    jsonb_build_object('routeId',242,'requestId',696,'purchaseOrderId',v_order_id,'totalQuantity',81,
      'items',jsonb_build_array(
        jsonb_build_object('product_id',239,'product','Kuřecí Strips','quantity',8),
        jsonb_build_object('product_id',236,'product','Debrecín','quantity',18),
        jsonb_build_object('product_id',254,'product','Hamka','quantity',10),
        jsonb_build_object('product_id',238,'product','Mlska','quantity',16),
        jsonb_build_object('product_id',237,'product','Pořízek','quantity',15),
        jsonb_build_object('product_id',266,'product','Nuget','quantity',14)
      )),
    'bapa-20261130:employee:9133f82b-89a6-4581-955c-d2138b947a8d'
  ),
  (
    'Bagety na trasu – 11 ks',
    E'Při ranní nakládce v BLUČINĚ vezmi celkem 11 ks:\n\n4 ks – Pořízek 136 g\n3 ks – Mlska 144 g\n4 ks – Hamka 146 g\n\nBagety při převzetí přepočítej a potvrď.',
    'employee','ba6be55d-1b4c-4c59-a995-274157d61306',null,
    date '2026-11-30',date '2026-11-30',false,'critical',true,true,
    'abad3293-29a0-4668-97c5-0c6fa08ece0f','general',
    jsonb_build_object('routeId',243,'requestId',695,'purchaseOrderId',v_order_id,'totalQuantity',11,
      'items',jsonb_build_array(
        jsonb_build_object('product_id',237,'product','Pořízek','quantity',4),
        jsonb_build_object('product_id',238,'product','Mlska','quantity',3),
        jsonb_build_object('product_id',254,'product','Hamka','quantity',4)
      )),
    'bapa-20261130:employee:ba6be55d-1b4c-4c59-a995-274157d61306'
  ),
  (
    'Bagety na trasu – 197 ks',
    E'Při ranní nakládce v BLUČINĚ vezmi celkem 197 ks:\n\n27 ks – Kuřecí Strips 224 g\n47 ks – Debrecín 140 g\n11 ks – Hamka 146 g\n40 ks – Mlska 144 g\n46 ks – Pořízek 136 g\n21 ks – Nuget 185 g\n5 ks – Cestovatel bez kompromisů 240 g (NOVINKA PRO SPORTISIMO)\n\nBagety při převzetí přepočítej a potvrď.',
    'employee','abad3293-29a0-4668-97c5-0c6fa08ece0f',null,
    date '2026-11-30',date '2026-11-30',false,'critical',true,true,
    'abad3293-29a0-4668-97c5-0c6fa08ece0f','general',
    jsonb_build_object('routeId',244,'requestId',694,'purchaseOrderId',v_order_id,'totalQuantity',197,
      'items',jsonb_build_array(
        jsonb_build_object('product_id',239,'product','Kuřecí Strips','quantity',27),
        jsonb_build_object('product_id',236,'product','Debrecín','quantity',47),
        jsonb_build_object('product_id',254,'product','Hamka','quantity',11),
        jsonb_build_object('product_id',238,'product','Mlska','quantity',40),
        jsonb_build_object('product_id',237,'product','Pořízek','quantity',46),
        jsonb_build_object('product_id',266,'product','Nuget','quantity',21),
        jsonb_build_object('product_id',v_cestovatel_id,'product','Cestovatel bez kompromisů','quantity',5,'destination','Sportisimo')
      )),
    'bapa-20261130:employee:abad3293-29a0-4668-97c5-0c6fa08ece0f'
  )
  on conflict (source_reference) where source_reference is not null do update
  set title=excluded.title,message=excluded.message,valid_from=excluded.valid_from,
      valid_to=excluded.valid_to,priority=excluded.priority,
      requires_acknowledgement=excluded.requires_acknowledgement,is_active=true,
      instruction_payload=excluded.instruction_payload,updated_at=now();

  if (
    select sum((route_payload->'fresh_load_recommendation_override'->>'warehouse_quantity')::integer)
    from public.route_plans where id in (242,243,244)
  ) <> 289 then
    raise exception 'Součet opravené nakládky není 289 ks.';
  end if;
end
$block$;

commit;

select jsonb_build_object(
  'routes',(
    select jsonb_agg(jsonb_build_object(
      'route_id',route.id,'operator',concat_ws(' ',employee.name,employee.surname),
      'quantity',route.route_payload->'fresh_load_recommendation_override'->>'warehouse_quantity',
      'items',route.route_payload->'fresh_load_recommendation_override'->'items'
    ) order by route.id)
    from public.route_plans route join public.employees employee on employee.id=route.planned_employee_id
    where route.id in (242,243,244)
  ),
  'instructions',(
    select jsonb_agg(jsonb_build_object('title',title,'total',instruction_payload->>'totalQuantity') order by title)
    from public.daily_instructions where source_reference like 'bapa-20261130:employee:%' and is_active
  )
) verification;
