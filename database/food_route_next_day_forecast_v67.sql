-- Krátkodobá předpověď doplnění potravinových automatů pro večerní plánování
-- trasy na následující den. Výstup je pouze agregát po automatech.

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
    greatest(1, least(coalesce(p_history_weeks, 8), 12))::integer as history_weeks,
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
        coalesce(slot.target_units, slot.capacity_units, slot.desired_units, 0)
      )
    )::numeric as target_units,
    slot.updated_at
  from targets target
  join public.machine_planogram_slots slot
    on slot.machine_id = target.machine_id
   and slot.active = true
),
machine_history as (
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
history_denominator as (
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
  left join machine_history history on history.machine_id = target.machine_id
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
  left join history_denominator history on history.machine_id = slot.machine_id
  left join public.telemetry_sales_events sale
    on sale.machine_id = slot.machine_id
   and sale.planogram_slot_id = slot.slot_id
   and sale.source_event_at >= p_as_of_at - make_interval(weeks => slot.requested_history_weeks)
   and sale.source_event_at < p_as_of_at
  group by slot.machine_id, slot.slot_id
),
slot_forecast as (
  select
    slot.*,
    greatest(0, coalesce(expected.expected_sales, 0))::numeric as expected_sales,
    least(
      slot.target_units,
      greatest(0, slot.target_units - slot.current_units)
        + greatest(0, coalesce(expected.expected_sales, 0))
    )::numeric as planned_add_units
  from slots slot
  left join slot_expected_sales expected
    on expected.machine_id = slot.machine_id
   and expected.slot_id = slot.slot_id
),
machine_forecast as (
  select
    slot.machine_id,
    max(slot.arrival_at) as arrival_at,
    ceil(sum(greatest(0, slot.target_units - slot.current_units)))::integer as current_missing_units,
    round(sum(slot.expected_sales), 2) as forecast_sales_units,
    ceil(sum(slot.planned_add_units))::integer as planned_add_units,
    max(history.history_weeks)::integer as history_weeks,
    max(slot.updated_at) as state_updated_at,
    max(history.latest_sale_at) as latest_sale_at
  from slot_forecast slot
  left join history_denominator history on history.machine_id = slot.machine_id
  group by slot.machine_id
)
select
  forecast.machine_id,
  forecast.arrival_at,
  forecast.current_missing_units,
  forecast.forecast_sales_units,
  forecast.planned_add_units,
  forecast.history_weeks,
  forecast.state_updated_at,
  case
    when forecast.history_weeks >= 4
      and forecast.state_updated_at >= p_as_of_at - interval '48 hours'
      then 'high'
    when forecast.history_weeks >= 2
      and forecast.state_updated_at >= p_as_of_at - interval '7 days'
      then 'medium'
    else 'low'
  end as confidence
from machine_forecast forecast
order by forecast.machine_id;
$$;

revoke all on function public.get_food_route_fill_forecast_v67(jsonb,timestamptz,integer) from public;
grant execute on function public.get_food_route_fill_forecast_v67(jsonb,timestamptz,integer) to authenticated;

comment on function public.get_food_route_fill_forecast_v67(jsonb,timestamptz,integer) is
  'Předpověď doplnění potravinových automatů od aktuálního stavu do ETA následujícího dne podle prodejů ve stejném týdenním časovém okně.';
