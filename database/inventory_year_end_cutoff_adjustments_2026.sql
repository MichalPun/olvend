begin;

-- Keep the posted movement and the captured balance intact. These signed amounts
-- are the movements confirmed to have happened physically by the stock cutoff.
create table if not exists public.stock_year_end_cutoff_adjustments_2026 (
  location_id bigint not null references public.stock_year_end_counts_2026(location_id),
  movement_id bigint not null,
  product_id bigint not null references public.products(id),
  quantity_delta numeric not null check (quantity_delta <> 0),
  source_label text not null check (btrim(source_label) <> ''),
  confirmed_at timestamptz not null default clock_timestamp(),
  primary key (location_id,movement_id)
);
alter table public.stock_year_end_cutoff_adjustments_2026 enable row level security;
revoke all on public.stock_year_end_cutoff_adjustments_2026 from public,anon,authenticated;

create or replace function public.stock_year_end_book_components_2026(p_location_id bigint)
returns table(product_id bigint,snapshot_quantity numeric,adjustment_quantity numeric)
language sql stable set search_path = pg_catalog, public as $$
  with snapshot as (
    select evidence->'balances' as balances
    from public.stock_year_end_snapshots where balance_on=date '2026-12-31'
  ), baseline as (
    select b.product_id,sum(b.quantity_on_hand) as quantity
    from snapshot cross join lateral jsonb_to_recordset(snapshot.balances)
      as b(stock_location_id bigint,product_id bigint,quantity_on_hand numeric)
    where b.stock_location_id=p_location_id and b.quantity_on_hand<>0
    group by b.product_id
    union all
    select b.product_id,sum(b.quantity_on_hand)
    from public.stock_location_balances b
    where b.stock_location_id=p_location_id and b.quantity_on_hand<>0
      and not exists(select 1 from snapshot)
    group by b.product_id
  ), adjustments as (
    select a.product_id,sum(a.quantity_delta) as quantity
    from public.stock_year_end_cutoff_adjustments_2026 a
    where a.location_id=p_location_id and exists(select 1 from snapshot)
    group by a.product_id
  )
  select coalesce(b.product_id,a.product_id),b.quantity,coalesce(a.quantity,0)
  from baseline b full join adjustments a on a.product_id=b.product_id;
$$;
revoke all on function public.stock_year_end_book_components_2026(bigint) from public,anon,authenticated;

-- The existing completion validation reads this same comparison baseline.
create or replace function public.stock_year_end_book_2026(p_location_id bigint)
returns table(product_id bigint,quantity numeric)
language sql stable set search_path = pg_catalog, public as $$
  select b.product_id,coalesce(b.snapshot_quantity,0)+b.adjustment_quantity
  from public.stock_year_end_book_components_2026(p_location_id) b;
$$;

create or replace function public.stock_year_end_2026(p_location_id bigint default null,p_download boolean default false)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  snapshot public.stock_year_end_snapshots%rowtype;
  sheet public.stock_year_end_counts_2026%rowtype;
  actor public.employees%rowtype;
  is_admin boolean;
begin
  select * into actor from public.employees where auth_user_id=auth.uid() and active;
  if not found then raise exception 'Přístup k uzávěrce není dostupný.' using errcode='42501'; end if;
  is_admin := lower(coalesce(actor.role,''))='admin';
  select * into snapshot from public.stock_year_end_snapshots where balance_on='2026-12-31';
  if p_download then
    perform public.require_stock_year_end_admin();
    if snapshot.balance_on is null then raise exception 'Půlnoční záznam zatím není uložený.'; end if;
    return to_jsonb(snapshot);
  end if;

  if p_location_id is not null then
    if not is_admin and not public.stock_year_end_vehicle_access_2026(actor.id,p_location_id) then
      raise exception 'Tento soupis není pro vaše vozidlo dostupný.' using errcode='42501';
    end if;
    select * into sheet from public.stock_year_end_counts_2026 where location_id=p_location_id;
    if not found then raise exception 'Inventurní soupis se nenašel.'; end if;
    if not is_admin and snapshot.balance_on is null then raise exception 'Půlnoční záznam zatím není uložený.'; end if;
    return to_jsonb(sheet) || jsonb_build_object('captured_at',snapshot.captured_at,
      'editable',is_admin or not sheet.completed,
      'comparison_adjustments',(
        select coalesce(jsonb_agg(to_jsonb(row) order by row.source_label,row.unit),'[]'::jsonb)
        from (
          select a.source_label,p.base_unit as unit,sum(a.quantity_delta) as quantity
          from public.stock_year_end_cutoff_adjustments_2026 a
          join public.products p on p.id=a.product_id
          where a.location_id=p_location_id and snapshot.balance_on is not null
          group by a.source_label,p.base_unit
        ) row
      ),
      'items',(
        with book as materialized (
          select * from public.stock_year_end_book_components_2026(p_location_id)
        )
        select coalesce(jsonb_agg(to_jsonb(row) order by row.name,row.id),'[]'::jsonb)
        from (
          select p.id,p.name,p.sku,p.base_unit,p.product_category,p.usage_type,
            coalesce(b.snapshot_quantity,0)+b.adjustment_quantity as book_quantity,
            b.snapshot_quantity,b.adjustment_quantity
          from book b join public.products p on p.id=b.product_id
          union all
          select p.id,p.name,p.sku,p.base_unit,p.product_category,p.usage_type,null,null,0
          from jsonb_object_keys(sheet.quantities) as saved(product_id)
          join public.products p on p.id::text=saved.product_id
          where not exists (select 1 from book b where b.product_id=p.id)
        ) row
      ));
  end if;

  return jsonb_build_object(
    'can_admin',is_admin,
    'cutoff_at','2027-01-01 00:00:00 Europe/Prague'::timestamptz,'captured_at',snapshot.captured_at,
    'machine_count',case when is_admin then jsonb_array_length(snapshot.evidence->'machines') end,
    'sheets',(select coalesce(jsonb_agg(jsonb_build_object('id',s.location_id,'title',s.title,'scope',s.scope,
      'completed',s.completed,'counted_for',s.counted_for,'entries',(select count(*) from jsonb_object_keys(s.quantities)),
      'book_items',(select count(*) from public.stock_year_end_book_2026(s.location_id)))
      order by case s.scope when 'warehouse' then 0 else 1 end,s.title),'[]'::jsonb)
      from public.stock_year_end_counts_2026 s
      where is_admin or public.stock_year_end_vehicle_access_2026(actor.id,s.location_id)),
    'review_machines',case when is_admin then (select coalesce(jsonb_agg(to_jsonb(m) order by m.evidence_number,m.machine_id),'[]'::jsonb)
      from public.stock_year_end_review_machines_2026 m) else '[]'::jsonb end
  );
end;
$$;

commit;
