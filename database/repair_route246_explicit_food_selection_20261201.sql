-- Route 246 was created from an explicit food-machine selection, but an older
-- planner rule silently added actionable coffee machines at the same locations.
-- Remove only those five unstarted coffee stops and preserve the selected route.
do $$
declare
  v_plan public.route_plans%rowtype;
  v_removed_stop_ids bigint[] := array[2981, 2983, 2984, 2985, 2990]::bigint[];
  v_removed_machine_ids bigint[] := array[77, 69, 27, 65, 101]::bigint[];
  v_payload jsonb;
  v_breakdown jsonb := '[]'::jsonb;
  v_revenue numeric := 0;
  v_cash numeric := 0;
  v_cashless numeric := 0;
  v_unknown numeric := 0;
  v_remaining integer;
begin
  select *
  into v_plan
  from public.route_plans
  where id = 246
  for update;

  if not found then
    raise exception 'Route 246 was not found.';
  end if;
  if v_plan.planning_date <> date '2026-12-02'
     or v_plan.execution_status not in ('draft', 'assigned')
     or v_plan.started_at is not null then
    raise exception 'Route 246 is no longer the expected unstarted route.';
  end if;
  if (
    select count(*)
    from public.route_plan_stops s
    join public.machines m on m.id = s.machine_id
    where s.route_plan_id = 246
      and s.id = any(v_removed_stop_ids)
      and s.machine_id = any(v_removed_machine_ids)
      and lower(coalesce(m.machine_type, '')) = 'coffee'
      and s.status = 'planned'
      and s.arrived_at is null
      and s.completed_at is null
      and s.skipped_at is null
  ) <> 5 then
    raise exception 'The five unexpected coffee stops no longer match the audited state.';
  end if;
  if exists (
    select 1
    from public.route_machine_visits v
    where v.route_plan_stop_id = any(v_removed_stop_ids)
  ) then
    raise exception 'At least one unexpected stop already has a mobile visit.';
  end if;

  delete from public.route_cash_reports
  where route_plan_stop_id = any(v_removed_stop_ids);

  delete from public.route_plan_stops
  where route_plan_id = 246
    and id = any(v_removed_stop_ids);

  update public.route_plan_stops
  set stop_order = stop_order + 100000
  where route_plan_id = 246;

  with ordered as (
    select id, row_number() over (order by stop_order, id)::integer as new_order
    from public.route_plan_stops
    where route_plan_id = 246
  )
  update public.route_plan_stops s
  set stop_order = ordered.new_order
  from ordered
  where s.id = ordered.id;

  select count(*)::integer
  into v_remaining
  from public.route_plan_stops
  where route_plan_id = 246;

  if v_remaining <> 7 then
    raise exception 'Route 246 should contain exactly seven explicitly selected stops, got %.', v_remaining;
  end if;
  if exists (
    select 1
    from public.route_plan_stops s
    join public.machines m on m.id = s.machine_id
    where s.route_plan_id = 246
      and lower(coalesce(m.machine_type, '')) = 'coffee'
  ) then
    raise exception 'A coffee machine still remains on route 246.';
  end if;

  v_payload := coalesce(v_plan.route_payload, '{}'::jsonb) - 'google';

  select
    coalesce(jsonb_agg(item order by ordinal), '[]'::jsonb),
    coalesce(sum(coalesce((item->>'expectedTotalCzk')::numeric, 0)), 0),
    coalesce(sum(coalesce((item->>'expectedCashCzk')::numeric, 0)), 0),
    coalesce(sum(coalesce((item->>'expectedCardCzk')::numeric, 0)), 0),
    coalesce(sum(coalesce((item->>'expectedUnknownCzk')::numeric, 0)), 0)
  into v_breakdown, v_revenue, v_cash, v_cashless, v_unknown
  from jsonb_array_elements(coalesce(v_payload #> '{telemetryRevenue,machineBreakdown}', '[]'::jsonb))
       with ordinality as rows(item, ordinal)
  where coalesce((item->>'machineId')::bigint, -1) <> all(v_removed_machine_ids);

  v_payload := jsonb_set(
    v_payload,
    '{telemetryRevenue}',
    coalesce(v_payload->'telemetryRevenue', '{}'::jsonb) || jsonb_build_object(
      'machineBreakdown', v_breakdown,
      'machineCount', jsonb_array_length(v_breakdown),
      'revenue', v_revenue,
      'cashAmount', v_cash,
      'cashlessAmount', v_cashless,
      'unknownAmount', v_unknown
    ),
    true
  );
  v_payload := jsonb_set(
    v_payload,
    '{route_time_budget}',
    coalesce(v_payload->'route_time_budget', '{}'::jsonb) || jsonb_build_object(
      'estimated_total_minutes', greatest(coalesce(v_plan.estimated_drive_minutes, 0) + 140 + coalesce((v_payload #>> '{route_time_budget,preparation_minutes}')::integer, 0), 0),
      'remaining_minutes', greatest(coalesce((v_payload #>> '{route_time_budget,maximum_minutes}')::integer, 0) - coalesce(v_plan.estimated_drive_minutes, 0) - 140 - coalesce((v_payload #>> '{route_time_budget,preparation_minutes}')::integer, 0), 0)
    ),
    true
  );
  v_payload := v_payload || jsonb_build_object(
    'provider', 'manual_explicit_selection',
    'manually_reordered', true,
    'last_explicit_selection_repair_at', now(),
    'last_explicit_selection_repair', jsonb_build_object(
      'reason', 'Removed automatically added machines that were not explicitly selected.',
      'removed_stop_ids', to_jsonb(v_removed_stop_ids),
      'removed_machine_ids', to_jsonb(v_removed_machine_ids)
    )
  );

  update public.route_plans
  set stop_count = 7,
      estimated_service_minutes = 140,
      optimization_provider = v_plan.optimization_provider,
      provider_status = v_plan.provider_status,
      route_payload = v_payload
  where id = 246;
end;
$$;

select
  rp.id,
  rp.stop_count,
  rp.estimated_distance_km,
  rp.estimated_drive_minutes,
  rp.estimated_service_minutes,
  rp.optimization_provider,
  rp.provider_status,
  count(*) filter (where lower(coalesce(m.machine_type, '')) = 'coffee') as coffee_stops,
  string_agg('EV ' || m.evidence_number::text, ', ' order by s.stop_order) as ordered_machines
from public.route_plans rp
join public.route_plan_stops s on s.route_plan_id = rp.id
join public.machines m on m.id = s.machine_id
where rp.id = 246
group by rp.id;
