begin;

alter table public.stock_year_end_counts_2026
  add column if not exists counted_by_employee_id uuid references public.employees(id) on delete set null;

create or replace function public.stock_year_end_vehicle_access_2026(p_employee_id uuid,p_location_id bigint)
returns boolean language sql stable set search_path = pg_catalog, public as $$
  select exists (
    select 1
    from public.stock_year_end_counts_2026 sheet
    join public.stock_locations l on l.id=sheet.location_id and l.active and l.location_type='vehicle'
    join public.vehicles v on v.id=l.vehicle_id and v.active
    where sheet.location_id=p_location_id and sheet.scope='vehicle'
      and (
        exists (
          select 1 from public.shift_plan_days day
          join public.shift_plans plan on plan.id=day.shift_plan_id and plan.status='published'
          where day.employee_id=p_employee_id and day.vehicle_id=v.id and day.status='published'
            and day.shift_type='operator' and day.plan_date between date '2027-01-01' and date '2027-01-31'
        )
        or exists (
          select 1 from public.vehicle_operation_logs log
          join public.attendance_days day on day.id=log.attendance_day_id and day.employee_id=p_employee_id
          where log.employee_id=p_employee_id and log.vehicle_id=v.id and log.status='open'
            and log.ended_at is null and log.log_date>=date '2027-01-01'
            and day.vehicle_id=v.id and day.actual_start is not null and day.actual_end is null
            and day.status in ('open','needs_review')
        )
      )
  );
$$;

revoke all on function public.stock_year_end_vehicle_access_2026(uuid,bigint) from public,anon,authenticated;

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
      'editable',is_admin or not sheet.completed,'items',(
      select coalesce(jsonb_agg(to_jsonb(row) order by row.name,row.id),'[]'::jsonb)
      from (
        select product.id,product.name,product.sku,product.base_unit,product.product_category,product.usage_type,book.quantity as book_quantity
        from public.stock_year_end_book_2026(p_location_id) book
        join public.products product on product.id=book.product_id
        union all
        select p.id,p.name,p.sku,p.base_unit,p.product_category,p.usage_type,null
        from jsonb_object_keys(sheet.quantities) as saved(product_id)
        join public.products p on p.id::text=saved.product_id
        where not exists (select 1 from public.stock_year_end_book_2026(p_location_id) b where b.product_id=p.id)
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

create or replace function public.save_stock_year_end_2026(
  p_location_id bigint,p_expected_updated_at timestamptz,p_quantities jsonb,
  p_counted_for timestamptz,p_odometer integer,p_note text,p_completed boolean
)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  sheet public.stock_year_end_counts_2026%rowtype;
  actor public.employees%rowtype;
  is_admin boolean;
begin
  select * into actor from public.employees where auth_user_id=auth.uid() and active;
  if not found then raise exception 'Přístup k uzávěrce není dostupný.' using errcode='42501'; end if;
  is_admin := lower(coalesce(actor.role,''))='admin';
  if not is_admin and not public.stock_year_end_vehicle_access_2026(actor.id,p_location_id) then
    raise exception 'Tento soupis není pro vaše vozidlo dostupný.' using errcode='42501';
  end if;
  select * into sheet from public.stock_year_end_counts_2026 where location_id=p_location_id for update;
  if not found or sheet.updated_at is distinct from p_expected_updated_at then
    raise exception 'Soupis se mezitím změnil. Před dalším uložením obnovte stránku.';
  end if;
  if not is_admin and sheet.completed then raise exception 'Inventura tohoto vozidla už je dokončena.'; end if;
  if not is_admin and not exists(select 1 from public.stock_year_end_snapshots where balance_on='2026-12-31') then
    raise exception 'Půlnoční záznam zatím není uložený.';
  end if;
  if not is_admin and p_counted_for < timestamptz '2027-01-01 00:00:00 Europe/Prague' then
    raise exception 'Zapište skutečný čas počítání po konci roku.';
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
      note=coalesce(p_note,''),completed=coalesce(p_completed,false),
      counted_by_employee_id=case when p_completed then actor.id else null end,updated_at=clock_timestamp()
  where location_id=p_location_id;

  return public.stock_year_end_2026(p_location_id);
end;
$$;

revoke all on function public.stock_year_end_2026(bigint,boolean),
  public.save_stock_year_end_2026(bigint,timestamptz,jsonb,timestamptz,integer,text,boolean)
  from public,anon,authenticated;
grant execute on function public.stock_year_end_2026(bigint,boolean),
  public.save_stock_year_end_2026(bigint,timestamptz,jsonb,timestamptz,integer,text,boolean) to authenticated;

commit;
