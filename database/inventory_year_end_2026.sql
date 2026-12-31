begin;

create table if not exists public.stock_year_end_counts_2026 (
  location_id bigint primary key references public.stock_locations(id),
  title text not null,
  scope text not null check (scope in ('warehouse','vehicle')),
  quantities jsonb not null default '{}'::jsonb,
  counted_for timestamptz,
  odometer integer check (odometer >= 0),
  note text not null default '',
  completed boolean not null default false,
  updated_at timestamptz not null default clock_timestamp()
);
create table if not exists public.stock_year_end_review_machines_2026 (
  machine_id bigint primary key,
  evidence_number integer,
  machine_name text not null,
  machine_status text,
  location_name text
);
alter table public.stock_year_end_counts_2026 enable row level security;
alter table public.stock_year_end_review_machines_2026 enable row level security;
revoke all on public.stock_year_end_counts_2026, public.stock_year_end_review_machines_2026 from public, anon, authenticated;

insert into public.stock_year_end_counts_2026(location_id,title,scope)
select id,name,'warehouse' from public.stock_locations
where active and location_type='warehouse' and name='BLUČINA'
union all
select l.id,concat_ws(' · ',v.name,v.plate),'vehicle'
from public.vehicles v join public.stock_locations l on l.vehicle_id=v.id and l.location_type='vehicle' and l.active
where v.active
on conflict (location_id) do nothing;

insert into public.stock_year_end_review_machines_2026
select m.id,m.evidence_number,m.name,m.status,l.name
from public.machines m left join public.locations l on l.id=m.location_id
where m.active
  and not exists (select 1 from public.machine_planogram_slots s where s.machine_id=m.id and s.active and s.current_units is not null)
  and not exists (select 1 from public.machine_coffee_containers c where c.machine_id=m.id and c.active and c.current_quantity is not null)
on conflict (machine_id) do nothing;

create or replace function public.require_stock_year_end_admin()
returns void language plpgsql stable security definer set search_path = pg_catalog, public as $$
begin
  if not exists (select 1 from public.employees where auth_user_id=auth.uid() and active and lower(role)='admin') then
    raise exception 'Uzávěrka zásob je dostupná správcům OLVENDU.' using errcode='42501';
  end if;
end;
$$;

create or replace function public.stock_year_end_book_2026(p_location_id bigint)
returns table(product_id bigint, quantity numeric)
language sql stable set search_path = pg_catalog, public as $$
  with snapshot as (select evidence->'balances' as balances from public.stock_year_end_snapshots where balance_on='2026-12-31')
  select row.product_id, sum(row.quantity_on_hand)
  from snapshot cross join lateral jsonb_to_recordset(snapshot.balances)
    as row(stock_location_id bigint,product_id bigint,quantity_on_hand numeric)
  where row.stock_location_id=p_location_id and row.quantity_on_hand<>0 group by row.product_id
  union all
  select b.product_id,sum(b.quantity_on_hand)
  from public.stock_location_balances b
  where b.stock_location_id=p_location_id and b.quantity_on_hand<>0 and not exists(select 1 from snapshot)
  group by b.product_id
$$;

create or replace function public.stock_year_end_2026(p_location_id bigint default null,p_download boolean default false)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  snapshot public.stock_year_end_snapshots%rowtype;
  sheet public.stock_year_end_counts_2026%rowtype;
begin
  perform public.require_stock_year_end_admin();
  select * into snapshot from public.stock_year_end_snapshots where balance_on='2026-12-31';
  if p_download then
    if snapshot.balance_on is null then raise exception 'Půlnoční záznam zatím není uložený.'; end if;
    return to_jsonb(snapshot);
  end if;

  if p_location_id is not null then
    select * into sheet from public.stock_year_end_counts_2026 where location_id=p_location_id;
    if not found then raise exception 'Inventurní soupis se nenašel.'; end if;
    return to_jsonb(sheet) || jsonb_build_object('captured_at',snapshot.captured_at,'items',(
      select coalesce(jsonb_agg(to_jsonb(row) order by row.name,row.id),'[]'::jsonb)
      from (
        select product.id,product.name,product.sku,product.base_unit,book.quantity as book_quantity
        from public.stock_year_end_book_2026(p_location_id) book
        join public.products product on product.id=book.product_id
        union all
        select p.id,p.name,p.sku,p.base_unit,null
        from jsonb_object_keys(sheet.quantities) as saved(product_id)
        join public.products p on p.id::text=saved.product_id
        where not exists (select 1 from public.stock_year_end_book_2026(p_location_id) b where b.product_id=p.id)
      ) row
    ));
  end if;

  return jsonb_build_object(
    'cutoff_at','2027-01-01 00:00:00 Europe/Prague'::timestamptz,'captured_at',snapshot.captured_at,
    'machine_count',jsonb_array_length(snapshot.evidence->'machines'),
    'sheets',(select coalesce(jsonb_agg(jsonb_build_object('id',s.location_id,'title',s.title,'scope',s.scope,
      'completed',s.completed,'counted_for',s.counted_for,'entries',(select count(*) from jsonb_object_keys(s.quantities)),
      'book_items',(select count(*) from public.stock_year_end_book_2026(s.location_id)))
      order by case s.scope when 'warehouse' then 0 else 1 end,s.title),'[]'::jsonb)
      from public.stock_year_end_counts_2026 s),
    'review_machines',(select coalesce(jsonb_agg(to_jsonb(m) order by m.evidence_number,m.machine_id),'[]'::jsonb)
      from public.stock_year_end_review_machines_2026 m)
  );
end;
$$;

create or replace function public.save_stock_year_end_2026(
  p_location_id bigint,p_expected_updated_at timestamptz,p_quantities jsonb,
  p_counted_for timestamptz,p_odometer integer,p_note text,p_completed boolean
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  sheet public.stock_year_end_counts_2026%rowtype;
begin
  perform public.require_stock_year_end_admin();
  select * into sheet from public.stock_year_end_counts_2026 where location_id=p_location_id for update;
  if not found or sheet.updated_at is distinct from p_expected_updated_at then
    raise exception 'Soupis se mezitím změnil. Před dalším uložením obnovte stránku.';
  end if;
  if jsonb_typeof(p_quantities) is distinct from 'object' or length(p_quantities::text)>60000
    or exists (
      select 1 from jsonb_each(p_quantities) q
      where q.key !~ '^[1-9][0-9]{0,17}$' or jsonb_typeof(q.value)<>'number'
        or q.value::text !~ '^[0-9]{1,9}(\.[0-9]{1,3})?$'
        or not exists (select 1 from public.products p where p.id::text=q.key)
    ) then raise exception 'Zkontrolujte množství a skladové položky.'; end if;
  if p_counted_for>clock_timestamp() + interval '1 minute' or coalesce(p_odometer,0)<0
    or length(coalesce(p_note,''))>3000 then raise exception 'Zkontrolujte čas počítání, tachometr a poznámku.'; end if;
  if p_completed and (p_counted_for is null or (sheet.scope='vehicle' and p_odometer is null)
      or exists(select 1 from public.stock_year_end_book_2026(p_location_id) b where not p_quantities ? b.product_id::text))
  then raise exception 'Pro dokončení vyplňte skutečný čas počítání, všechny položky a u auta tachometr.'; end if;

  update public.stock_year_end_counts_2026
  set quantities=p_quantities,counted_for=p_counted_for,odometer=case when scope='vehicle' then p_odometer end,
      note=coalesce(p_note,''),completed=coalesce(p_completed,false),updated_at=clock_timestamp()
  where location_id=p_location_id;

  return public.stock_year_end_2026(p_location_id);
end;
$$;

revoke all on function public.require_stock_year_end_admin(),public.stock_year_end_book_2026(bigint),
  public.stock_year_end_2026(bigint,boolean),
  public.save_stock_year_end_2026(bigint,timestamptz,jsonb,timestamptz,integer,text,boolean)
  from public, anon, authenticated;
grant execute on function public.stock_year_end_2026(bigint,boolean),
  public.save_stock_year_end_2026(bigint,timestamptz,jsonb,timestamptz,integer,text,boolean)
  to authenticated;

commit;
