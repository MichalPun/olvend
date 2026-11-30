-- Dokončení zaseknuté návštěvy Lukáše Urbánka na EV 106.
-- Skladové pohyby už existují. Mobil ale při závěrečném uložení poslal
-- u doplněných zásobníků konečný stav bez přičteného doplnění, takže ochrana
-- konzistence správně zápis odmítla. Chybějící řádky se zde rekonstruují z
-- uložené fyzické kontroly, počtu balení a telemetrických odpisů.

begin;

create table if not exists public.repair_lukas_ev106_visit2113_audit_20261130 (
  repair_key text primary key,
  before_state jsonb not null,
  after_state jsonb,
  repaired_at timestamptz not null default now()
);

do $$
declare
  v_visit public.route_machine_visits%rowtype;
  v_stop public.route_plan_stops%rowtype;
  v_container public.machine_coffee_containers%rowtype;
  v_draft jsonb;
  v_packages numeric(14,3);
  v_added numeric(14,3);
  v_before numeric(14,3);
  v_final numeric(14,3);
  v_depleted_since_arrival numeric(14,3);
  v_completed_at constant timestamptz := timestamptz '2026-11-30 16:14:40+00';
  v_observed_at constant timestamptz := timestamptz '2026-11-30 16:08:17+00';
  v_before_state jsonb;
  v_after_state jsonb;
begin
  select * into strict v_visit
  from public.route_machine_visits
  where id=2113
  for update;

  select * into strict v_stop
  from public.route_plan_stops
  where id=2954
  for update;

  if v_visit.machine_id<>86
     or v_visit.employee_id<>'ba6be55d-1b4c-4c59-a995-274157d61306'::uuid
     or v_visit.route_plan_id<>243
     or v_visit.route_plan_stop_id<>v_stop.id
     or v_visit.visit_date<>date '2026-11-30'
     or v_visit.machine_kind<>'coffee' then
    raise exception 'Návštěva #2113 už neodpovídá Lukáši Urbánkovi a EV 106.';
  end if;

  if not exists (
    select 1 from public.machines machine
    where machine.id=86 and machine.evidence_number=106 and machine.active
  ) then
    raise exception 'Automat EV 106 už neodpovídá ověřené identitě.';
  end if;

  if v_visit.status='completed' and v_visit.completed_at is not null
     and v_stop.status='done' and v_stop.completed_at is not null then
    return;
  end if;

  if v_visit.status<>'arrived' or v_visit.work_phase<>'machine'
     or v_visit.completed_at is not null or v_stop.status<>'planned'
     or v_stop.completed_at is not null then
    raise exception 'Návštěva #2113 nebo zastávka #2954 už není v ověřeném rozpracovaném stavu.';
  end if;

  if exists (
    select 1 from public.route_machine_visit_checks check_row
    where check_row.visit_id=v_visit.id and check_row.required
      and check_row.status not in ('done','not_applicable')
  ) then
    raise exception 'Návštěva #2113 stále obsahuje nedokončenou povinnou kontrolu.';
  end if;

  if not exists (
    select 1 from public.route_machine_cash_reports cash
    where cash.visit_id=v_visit.id
      and (cash.operator_collected_confirmed or cash.retained_for_next_visit or cash.operator_collected_at is not null)
  ) then
    raise exception 'Návštěva #2113 nemá vyřešenou hotovost.';
  end if;

  if (select count(*) from public.machine_coffee_containers container where container.machine_id=86 and container.active)<>11 then
    raise exception 'EV 106 už nemá ověřených 11 aktivních zásobníků.';
  end if;

  v_before_state:=jsonb_build_object(
    'visit',to_jsonb(v_visit),
    'stop',to_jsonb(v_stop),
    'items',(select coalesce(jsonb_agg(to_jsonb(item) order by item.id),'[]'::jsonb) from public.route_machine_visit_items item where item.visit_id=v_visit.id),
    'containers',(select coalesce(jsonb_agg(to_jsonb(container) order by container.sort_order,container.id),'[]'::jsonb) from public.machine_coffee_containers container where container.machine_id=86 and container.active),
    'movements',(select coalesce(jsonb_agg(to_jsonb(movement) order by movement.id),'[]'::jsonb) from public.stock_movements_v13 movement where movement.reference_id like 'route_visit_2113_%')
  );

  insert into public.repair_lukas_ev106_visit2113_audit_20261130(repair_key,before_state)
  values('lukas-ev106-visit2113',v_before_state)
  on conflict(repair_key) do nothing;

  for v_container in
    select * from public.machine_coffee_containers
    where machine_id=86 and active
    order by sort_order,id
  loop
    if exists (
      select 1 from public.route_machine_visit_items item
      where item.visit_id=v_visit.id
        and item.item_kind='coffee_container'
        and item.coffee_container_id=v_container.id
        and item.accepted_at is not null
        and item.final_quantity is not null
    ) then
      continue;
    end if;

    v_draft:=coalesce(v_visit.coffee_preparation->'containers'->v_container.id::text,'{}'::jsonb);
    if coalesce((v_draft->>'accepted')::boolean,false) is not true
       or coalesce((v_draft->>'physicalChecked')::boolean,false) is not true then
      raise exception 'Zásobník % nemá v mobilním zápisu fyzické potvrzení.',v_container.container_code;
    end if;

    v_packages:=greatest(0,coalesce(nullif(v_draft->>'packages','')::numeric,0));
    v_added:=v_packages*coalesce(v_container.refill_package_quantity,0);

    select coalesce(sum(depletion.quantity),0)::numeric(14,3)
    into v_depleted_since_arrival
    from public.telemetry_coffee_recipe_depletions depletion
    join public.telemetry_sales_events sale on sale.id=depletion.sale_event_id
    where depletion.coffee_container_id=v_container.id
      and sale.source_event_at>v_visit.arrived_at;

    v_before:=case
      when nullif(v_draft->>'actualBeforeQuantity','') is not null
        then greatest(0,(v_draft->>'actualBeforeQuantity')::numeric)
      else greatest(0,v_container.current_quantity+v_depleted_since_arrival)
    end;
    v_final:=v_before+v_added;

    if v_final>v_container.capacity_quantity+0.011 then
      raise exception 'Rekonstrukce % překračuje kapacitu: před %, doplněno %, po %, kapacita %.',
        v_container.container_code,v_before,v_added,v_final,v_container.capacity_quantity;
    end if;

    if v_packages>0 and not exists (
      select 1 from public.stock_movements_v13 movement
      where movement.reference_id like ('route_visit_2113_container_'||v_container.id||'%')
        and movement.product_id=v_container.product_id
        and movement.movement_type='fill_machine'
    ) then
      raise exception 'Pro doplněný zásobník % chybí už provedený skladový pohyb.',v_container.container_code;
    end if;

    insert into public.route_machine_visit_items(
      visit_id,client_uuid,machine_id,item_kind,coffee_container_id,physical_position_label,
      planned_product_id,planned_product_sku,planned_product_name,
      actual_product_id,actual_product_sku,actual_product_name,
      system_current_quantity,actual_before_quantity,suggested_add_quantity,
      actual_add_quantity,removed_quantity,final_quantity,capacity_quantity,unit,
      issue_type,operator_note,accepted_at
    ) values (
      v_visit.id,md5('repair-lukas-ev106-2113-'||v_container.id)::uuid,
      v_visit.machine_id,'coffee_container',v_container.id,v_container.container_code,
      v_container.product_id,v_container.product_sku,v_container.product_name,
      v_container.product_id,v_container.product_sku,v_container.product_name,
      v_container.current_quantity,v_before,v_added,v_added,0,v_final,
      v_container.capacity_quantity,v_container.unit,
      case when nullif(v_draft->>'actualBeforeQuantity','') is not null then 'telemetry_mismatch' else 'none' end,
      format('Obnoveno ze zaseknutého dokončení EV 106: fyzicky před %s, doplněno %s, po %s. Skladový pohyb již existoval a nebyl opakován.',v_before,v_added,v_final),
      v_observed_at
    );
  end loop;

  if (select count(distinct item.coffee_container_id)
      from public.route_machine_visit_items item
      join public.machine_coffee_containers container on container.id=item.coffee_container_id and container.machine_id=86 and container.active
      where item.visit_id=v_visit.id and item.item_kind='coffee_container'
        and item.accepted_at is not null and item.final_quantity is not null)<>11 then
    raise exception 'Po obnově není u EV 106 potvrzeno všech 11 zásobníků.';
  end if;

  update public.route_machine_visits
  set status='completed',completed_at=v_completed_at,synced_at=v_completed_at,
      operator_note=concat_ws(E'\n',nullif(operator_note,''),'Administrativně dokončeno po obnově devíti odmítnutých stavů zásobníků; existující skladové pohyby nebyly opakovány.'),
      updated_at=now()
  where id=v_visit.id;

  select jsonb_build_object(
    'visit',to_jsonb(visit),
    'stop',to_jsonb(stop_row),
    'items',(select coalesce(jsonb_agg(to_jsonb(item) order by item.id),'[]'::jsonb) from public.route_machine_visit_items item where item.visit_id=visit.id),
    'containers',(select coalesce(jsonb_agg(to_jsonb(container) order by container.sort_order,container.id),'[]'::jsonb) from public.machine_coffee_containers container where container.machine_id=86 and container.active)
  ) into v_after_state
  from public.route_machine_visits visit
  join public.route_plan_stops stop_row on stop_row.id=visit.route_plan_stop_id
  where visit.id=v_visit.id;

  update public.repair_lukas_ev106_visit2113_audit_20261130
  set after_state=v_after_state,repaired_at=now()
  where repair_key='lukas-ev106-visit2113';
end
$$;

commit;

select visit.id as visit_id,visit.status,visit.completed_at,
       stop.id as stop_id,stop.status as stop_status,stop.completed_at as stop_completed_at,
       count(distinct item.coffee_container_id) filter(where item.accepted_at is not null and item.final_quantity is not null) as accepted_containers
from public.route_machine_visits visit
join public.route_plan_stops stop on stop.id=visit.route_plan_stop_id
left join public.route_machine_visit_items item on item.visit_id=visit.id and item.item_kind='coffee_container'
where visit.id=2113
group by visit.id,visit.status,visit.completed_at,stop.id,stop.status,stop.completed_at;
