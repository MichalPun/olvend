-- Přesný plánovaný servisní čas bez kumulovaného zaokrouhlování jednotlivých zastávek.
alter table public.route_plans
  add column if not exists estimated_service_seconds integer;

alter table public.route_plan_stops
  add column if not exists estimated_service_seconds integer;

update public.route_plans
set estimated_service_seconds = greatest(0, estimated_service_minutes) * 60
where estimated_service_seconds is null
  and estimated_service_minutes is not null;

update public.route_plan_stops
set estimated_service_seconds = greatest(0, estimated_service_minutes) * 60
where estimated_service_seconds is null
  and estimated_service_minutes is not null;

alter table public.route_plans
  drop constraint if exists route_plans_estimated_service_seconds_nonnegative_v67;
alter table public.route_plans
  add constraint route_plans_estimated_service_seconds_nonnegative_v67
  check (estimated_service_seconds is null or estimated_service_seconds >= 0);

alter table public.route_plan_stops
  drop constraint if exists route_plan_stops_estimated_service_seconds_nonnegative_v67;
alter table public.route_plan_stops
  add constraint route_plan_stops_estimated_service_seconds_nonnegative_v67
  check (estimated_service_seconds is null or estimated_service_seconds >= 0);

comment on column public.route_plans.estimated_service_seconds is
  'Přesný součet plánovaného času obsluhy; estimated_service_minutes zůstává kvůli zpětné kompatibilitě.';
comment on column public.route_plan_stops.estimated_service_seconds is
  'Přesný plánovaný čas zastávky bez zaokrouhlení jednotlivých návštěv.';
