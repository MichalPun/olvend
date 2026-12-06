-- Univerzální odhad množství pro čas obsluhy potravinových automatů.
-- Norma sekund na kus zůstává ve frontendu beze změny. Tato funkce pouze
-- odhaduje počet skutečně doplněných kusů z historie všech operátorů.

create or replace function public.get_food_route_fill_forecast_v67(
  p_targets jsonb,
  p_as_of_at timestamptz default now(),
  p_history_weeks integer default 8
)
returns table (
  machine_id bigint,
  arrival_at timestamptz,
  current_missing_units integer,
  forecast_sales_units numeric,
  planned_add_units integer,
  history_weeks integer,
  state_updated_at timestamptz,
  confidence text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
with recursive
params as (
  select
    greatest(4, least(coalesce(p_history_weeks, 8), 12))::integer as history_weeks,
    (
      (extract(isodow from (p_as_of_at at time zone 'Europe/Prague'))::integer - 1) * 1440
      + extract(hour from (p_as_of_at at time zone 'Europe/Prague'))::integer * 60
      + extract(minute from (p_as_of_at at time zone 'Europe/Prague'))::integer
    )::integer as start_week_minute
),
targets_raw as (
  select
    nullif(value->>'machine_id', '')::bigint as machine_id,
    nullif(value->>'arrival_at', '')::timestamptz as arrival_at
  from jsonb_array_elements(coalesce(p_targets, '[]'::jsonb))
),
targets as (
  select distinct on (raw.machine_id)
    raw.machine_id,
    raw.arrival_at,
    params.start_week_minute,
    (
      params.start_week_minute
      + greatest(0, least(
          4320,
          floor(extract(epoch from (raw.arrival_at - p_as_of_at)) / 60.0)
        ))::integer
    ) as end_week_minute,
    params.history_weeks as requested_history_weeks
  from targets_raw raw
  cross join params
  join public.machines machine on machine.id = raw.machine_id
  where raw.machine_id is not null
    and raw.arrival_at is not null
    and raw.arrival_at > p_as_of_at
    and lower(coalesce(machine.machine_type, '')) = 'snack'
  order by raw.machine_id, raw.arrival_at desc
),
slots as (
  select
    target.machine_id,
    target.arrival_at,
    target.start_week_minute,
    target.end_week_minute,
    target.requested_history_weeks,
    slot.id as slot_id,
    greatest(0, coalesce(slot.current_units, 0))::numeric as current_units,
    greatest(
      0,
      least(
        greatest(0, coalesce(slot.capacity_units, 0)),
        coalesce(slot.target_units, slot.capacity_units, 0)
      )
    )::numeric as target_units,
    slot.updated_at
  from targets target
  join public.machine_planogram_slots slot
    on slot.machine_id = target.machine_id
   and slot.active = true
),
machine_sales_history as (
  select
    target.machine_id,
    min(sale.source_event_at) as first_sale_at,
    max(sale.source_event_at) as latest_sale_at
  from targets target
  left join public.telemetry_sales_events sale
    on sale.machine_id = target.machine_id
   and sale.source_event_at >= p_as_of_at - make_interval(weeks => target.requested_history_weeks)
   and sale.source_event_at < p_as_of_at
  group by target.machine_id
),
sales_denominator as (
  select
    target.machine_id,
    case
      when history.first_sale_at is null then 0
      else greatest(
        1,
        least(
          target.requested_history_weeks,
          ceil(extract(epoch from (p_as_of_at - history.first_sale_at)) / 604800.0)::integer
        )
      )
    end as history_weeks,
    history.latest_sale_at
  from targets target
  left join machine_sales_history history on history.machine_id = target.machine_id
),
slot_expected_sales as (
  select
    slot.machine_id,
    slot.slot_id,
    coalesce(
      sum(greatest(coalesce(sale.quantity, 0), 0)) filter (
        where (
          case
            when (
              (extract(isodow from (sale.source_event_at at time zone 'Europe/Prague'))::integer - 1) * 1440
              + extract(hour from (sale.source_event_at at time zone 'Europe/Prague'))::integer * 60
              + extract(minute from (sale.source_event_at at time zone 'Europe/Prague'))::integer
            ) < slot.start_week_minute
            then (
              (extract(isodow from (sale.source_event_at at time zone 'Europe/Prague'))::integer - 1) * 1440
              + extract(hour from (sale.source_event_at at time zone 'Europe/Prague'))::integer * 60
              + extract(minute from (sale.source_event_at at time zone 'Europe/Prague'))::integer
            ) + 10080
            else (
              (extract(isodow from (sale.source_event_at at time zone 'Europe/Prague'))::integer - 1) * 1440
              + extract(hour from (sale.source_event_at at time zone 'Europe/Prague'))::integer * 60
              + extract(minute from (sale.source_event_at at time zone 'Europe/Prague'))::integer
            )
          end
        ) between slot.start_week_minute and slot.end_week_minute
      ),
      0
    ) / nullif(max(history.history_weeks), 0)::numeric as expected_sales
  from slots slot
  left join sales_denominator history on history.machine_id = slot.machine_id
  left join public.telemetry_sales_events sale
    on sale.machine_id = slot.machine_id
   and sale.planogram_slot_id = slot.slot_id
   and sale.source_event_at >= p_as_of_at - make_interval(weeks => slot.requested_history_weeks)
   and sale.source_event_at < p_as_of_at
  group by slot.machine_id, slot.slot_id
),
stock_forecast as (
  select
    slot.machine_id,
    max(slot.arrival_at) as arrival_at,
    ceil(sum(greatest(0, slot.target_units - slot.current_units)))::integer as current_missing_units,
    round(sum(greatest(0, coalesce(expected.expected_sales, 0))), 2) as forecast_sales_units,
    ceil(sum(least(
      slot.target_units,
      greatest(0, slot.target_units - slot.current_units)
        + greatest(0, coalesce(expected.expected_sales, 0))
    )))::integer as projected_missing_units,
    max(slot.updated_at) as state_updated_at,
    max(slot.requested_history_weeks)::integer as requested_history_weeks
  from slots slot
  left join slot_expected_sales expected
    on expected.machine_id = slot.machine_id
   and expected.slot_id = slot.slot_id
  group by slot.machine_id
),
-- Skutečné doplnění z mobilní aplikace. Operátor se záměrně nefiltruje:
-- historie automatu je společná a použitelná pro kohokoliv, kdo jej obslouží.
visit_totals as (
  select
    visit.machine_id,
    visit.id as visit_id,
    visit.completed_at,
    sum(greatest(0, coalesce(item.actual_add_quantity, 0)))::numeric as added_units
  from public.route_machine_visits visit
  join public.machines machine
    on machine.id = visit.machine_id
   and lower(coalesce(machine.machine_type, '')) = 'snack'
  join public.route_machine_visit_items item
    on item.visit_id = visit.id
   and item.item_kind = 'food_slot'
  cross join params
  where visit.status = 'completed'
    and visit.completed_at is not null
    and visit.completed_at < p_as_of_at
    and visit.completed_at >= p_as_of_at - make_interval(weeks => params.history_weeks) - interval '14 days'
  group by visit.machine_id, visit.id, visit.completed_at
),
visit_intervals as (
  select
    visit.*,
    lag(visit.completed_at) over (
      partition by visit.machine_id
      order by visit.completed_at
    ) as previous_completed_at
  from visit_totals visit
),
rate_samples as (
  select
    visit.machine_id,
    visit.visit_id,
    visit.completed_at,
    visit.added_units,
    extract(epoch from (visit.completed_at - visit.previous_completed_at)) / 86400.0 as interval_days,
    visit.added_units / nullif(
      extract(epoch from (visit.completed_at - visit.previous_completed_at)) / 86400.0,
      0
    ) as units_per_day
  from visit_intervals visit
  cross join params
  where visit.previous_completed_at is not null
    and visit.completed_at >= p_as_of_at - make_interval(weeks => params.history_weeks)
    and visit.added_units > 0
    and extract(epoch from (visit.completed_at - visit.previous_completed_at)) between 43200 and 1209600
),
machine_rates as (
  select
    sample.machine_id,
    count(*)::integer as sample_count,
    percentile_cont(0.5) within group (order by sample.units_per_day)
      ::numeric as median_units_per_day,
    percentile_cont(0.5) within group (order by sample.added_units)
      ::numeric as median_units_per_visit
  from rate_samples sample
  group by sample.machine_id
),
latest_visits as (
  select distinct on (visit.machine_id)
    visit.machine_id,
    visit.completed_at as latest_completed_at
  from visit_totals visit
  order by visit.machine_id, visit.completed_at desc
),
global_rate as (
  select
    coalesce(percentile_cont(0.5) within group (order by sample.units_per_day), 20)::numeric
      as median_units_per_day,
    coalesce(percentile_cont(0.5) within group (order by sample.added_units), 60)::numeric
      as median_units_per_visit
  from rate_samples sample
),
historical_estimate as (
  select
    stock.machine_id,
    stock.arrival_at,
    stock.current_missing_units,
    stock.forecast_sales_units,
    stock.projected_missing_units,
    stock.state_updated_at,
    stock.requested_history_weeks,
    coalesce(rate.sample_count, 0) as sample_count,
    latest.latest_completed_at,
    case
      when latest.latest_completed_at is not null then
        greatest(0, least(14,
          extract(epoch from (stock.arrival_at - latest.latest_completed_at)) / 86400.0
        )) * case
          when coalesce(rate.sample_count, 0) >= 3 then rate.median_units_per_day
          when coalesce(rate.sample_count, 0) > 0 then
            (
              rate.median_units_per_day * rate.sample_count
              + global.median_units_per_day * (3 - rate.sample_count)
            ) / 3.0
          else global.median_units_per_day
        end
      else coalesce(rate.median_units_per_visit, global.median_units_per_visit)
    end as historical_units
  from stock_forecast stock
  left join machine_rates rate on rate.machine_id = stock.machine_id
  left join latest_visits latest on latest.machine_id = stock.machine_id
  cross join global_rate global
)
select
  estimate.machine_id,
  estimate.arrival_at,
  estimate.current_missing_units,
  estimate.forecast_sales_units,
  greatest(0, least(
    estimate.projected_missing_units,
    round(estimate.historical_units)::integer
  ))::integer as planned_add_units,
  estimate.requested_history_weeks as history_weeks,
  estimate.state_updated_at,
  case
    when estimate.sample_count >= 5
      and estimate.state_updated_at >= p_as_of_at - interval '48 hours'
      then 'high'
    when estimate.sample_count >= 2
      and estimate.state_updated_at >= p_as_of_at - interval '7 days'
      then 'medium'
    else 'low'
  end as confidence
from historical_estimate estimate
order by estimate.machine_id;
$$;

revoke all on function public.get_food_route_fill_forecast_v67(jsonb,timestamptz,integer) from public;
grant execute on function public.get_food_route_fill_forecast_v67(jsonb,timestamptz,integer) to authenticated;

comment on function public.get_food_route_fill_forecast_v67(jsonb,timestamptz,integer) is
  'Univerzální klouzavý odhad skutečně doplněných kusů: medián denní intenzity ze všech platných návštěv automatu za aktuálních 8 týdnů napříč operátory, přepočtený do ETA a omezený projektovaným volným místem.';
