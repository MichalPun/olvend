begin;

alter table public.purchase_orders add column if not exists spare_procurement boolean not null default false;

create table if not exists public.spare_purchase_budgets (
  month_start date primary key check (extract(day from month_start) = 1),
  month_end date not null check (extract(day from month_end) = 1 and month_end >= month_start),
  limit_net numeric(14,2) not null check (limit_net > 0),
  order_limit_net numeric(14,2) not null check (order_limit_net > 0 and order_limit_net <= limit_net),
  purchaser_ids uuid[] not null default '{}',
  supplier_ids bigint[] not null default '{}',
  approval_reference text,
  confirmed_by uuid references public.employees(id),
  confirmed_at timestamptz,
  check ((confirmed_at is null and confirmed_by is null) or
    (confirmed_at is not null and confirmed_by is not null and length(trim(approval_reference)) > 0
      and cardinality(purchaser_ids) > 0 and cardinality(supplier_ids) > 0))
);

create table if not exists public.spare_purchase_budget_changes (
  id bigint generated always as identity primary key,
  month_start date not null references public.spare_purchase_budgets(month_start),
  previous_settings jsonb,
  settings jsonb not null,
  changed_by uuid not null references public.employees(id),
  changed_at timestamptz not null default now()
);

create table if not exists public.spare_purchase_requests (
  order_id bigint primary key references public.purchase_orders(id) on delete restrict,
  request_key uuid not null unique,
  purpose text not null check (purpose in ('stock','repair')),
  stock_location_id bigint not null references public.stock_locations(id),
  technical_job_id bigint references public.technical_jobs(id),
  service_request_id bigint references public.service_requests(id),
  justification text not null check (length(trim(justification)) > 0),
  amount_net numeric(14,2) not null check (amount_net > 0),
  requested_by uuid not null references public.employees(id),
  submitted_at timestamptz not null default now(),
  pending_reasons text[] not null default '{}',
  released_month date,
  released_at timestamptz,
  released_by uuid references public.employees(id),
  decided_at timestamptz,
  decided_by uuid references public.employees(id),
  decision_note text,
  approval_case_id uuid unique references public.approval_cases_v71(id),
  check ((purpose = 'stock' and num_nonnulls(technical_job_id,service_request_id)=0)
    or (purpose = 'repair' and num_nonnulls(technical_job_id,service_request_id)=1)),
  check ((released_month is null) = (released_at is null))
);

create index if not exists spare_purchase_requests_month_idx on public.spare_purchase_requests(released_month);

alter table public.spare_purchase_budgets enable row level security;
alter table public.spare_purchase_budget_changes enable row level security;
alter table public.spare_purchase_requests enable row level security;
revoke all on public.spare_purchase_budgets, public.spare_purchase_budget_changes, public.spare_purchase_requests from public, anon, authenticated;

insert into public.spare_purchase_budgets (month_start, month_end, limit_net, order_limit_net)
values ('2027-01-01', '2027-02-01', 20000, 3000)
on conflict (month_start) do nothing;

create or replace function public.spare_purchase_month_v78()
returns date language sql stable set search_path=public,pg_temp as $$
  select date_trunc('month', now() at time zone 'Europe/Prague')::date
$$;

create or replace function public.spare_purchase_usage_v78(p_from date, p_through date default null)
returns table (committed numeric, received numeric)
language sql stable set search_path=public,pg_temp as $$
  select coalesce(sum(r.amount_net), 0),
    coalesce(sum((
      select sum(round(i.received_quantity*i.unit_cost,2))
      from public.purchase_order_items i where i.purchase_order_id=r.order_id
    )) filter (where o.status = 'received'), 0)
  from public.spare_purchase_requests r join public.purchase_orders o on o.id = r.order_id
  where r.released_month between p_from and coalesce(p_through,p_from) and o.status in ('ordered','received')
$$;

create or replace function public.spare_purchase_configure_v78(
  p_month date, p_month_end date, p_limit numeric, p_order_limit numeric, p_purchasers uuid[], p_suppliers bigint[], p_reference text
) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_actor uuid := public.current_employee_id();
  v_before public.spare_purchase_budgets%rowtype;
  v_after public.spare_purchase_budgets%rowtype;
begin
  perform public.security_assert_active_employee();
  if v_actor is null or not public.has_manager_access() then
    raise exception 'Rozpočet může evidovat pouze vedení.' using errcode='42501';
  end if;
  if p_month is null or p_month_end is null or extract(day from p_month)<>1 or extract(day from p_month_end)<>1
      or p_month_end<p_month or p_month_end<public.spare_purchase_month_v78() then
    raise exception 'Vyberte platné rozpočtové období.';
  end if;
  if coalesce(p_limit, 0) <= 0 or coalesce(p_order_limit, 0) <= 0 or p_order_limit > p_limit
      or nullif(btrim(p_reference), '') is null or coalesce(cardinality(p_purchasers), 0) = 0
      or coalesce(cardinality(p_suppliers), 0) = 0 then
    raise exception 'Zadejte částky, pověřené osoby, dodavatele a odkaz na schválení rozpočtu.';
  end if;
  if exists (select 1 from unnest(p_purchasers) x(id) where not exists (
    select 1 from public.employees e where e.id=x.id and e.active is not false and e.auth_user_id is not null))
    or exists (select 1 from unnest(p_suppliers) x(id) where not exists (
    select 1 from public.purchase_suppliers s where s.id=x.id and s.active is not false)) then
    raise exception 'Rozpočet obsahuje neaktivního dodavatele nebo osobu bez aktivního účtu.';
  end if;
  perform pg_advisory_xact_lock(78781, 0);
  select * into v_before from public.spare_purchase_budgets where month_start=p_month;
  if (p_month<public.spare_purchase_month_v78() and v_before.confirmed_at is null)
     or (v_before.confirmed_at is not null and v_before.month_end<>p_month_end) then
    raise exception 'Potvrzené období lze upravit v jeho původních datech. Nové období nesmí začít v minulosti.';
  end if;
  if exists(select 1 from public.spare_purchase_budgets b
    where b.month_start<>p_month and b.month_start<=p_month_end and b.month_end>=p_month) then
    raise exception 'Na část zvoleného období již existuje jiný rozpočet.';
  end if;
  insert into public.spare_purchase_budgets
    (month_start,month_end,limit_net,order_limit_net,purchaser_ids,supplier_ids,approval_reference,confirmed_by,confirmed_at)
  values (p_month,p_month_end,p_limit,p_order_limit,p_purchasers,p_suppliers,btrim(p_reference),v_actor,now())
  on conflict (month_start) do update set month_end=excluded.month_end,limit_net=excluded.limit_net,order_limit_net=excluded.order_limit_net,
    purchaser_ids=excluded.purchaser_ids,supplier_ids=excluded.supplier_ids,
    approval_reference=excluded.approval_reference,confirmed_by=excluded.confirmed_by,confirmed_at=excluded.confirmed_at
  returning * into v_after;
  insert into public.spare_purchase_budget_changes(month_start,previous_settings,settings,changed_by)
  values (p_month,case when v_before.month_start is not null then to_jsonb(v_before) end,to_jsonb(v_after),v_actor);
end $$;

create or replace function public.spare_purchase_workspace_v78(p_month date)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_actor uuid := public.current_employee_id();
  v_manager boolean := coalesce(public.has_manager_access(),false);
  v_today date := public.spare_purchase_month_v78();
  v_budget public.spare_purchase_budgets%rowtype;
begin
  perform public.security_assert_active_employee();
  if v_actor is null then raise exception 'Přístup vyžaduje zaměstnanecký účet.' using errcode='42501'; end if;
  if p_month is null or extract(day from p_month) <> 1 then raise exception 'Vyberte kalendářní měsíc.'; end if;
  select * into v_budget from public.spare_purchase_budgets where p_month between month_start and month_end;
  return jsonb_build_object(
    'manager',v_manager,'employee_id',v_actor,'current_month',v_today,
    'budget',case when v_manager then to_jsonb(v_budget) else
      jsonb_build_object('month_start',v_budget.month_start,'month_end',v_budget.month_end,
        'limit_net',v_budget.limit_net,'order_limit_net',v_budget.order_limit_net,'confirmed_at',v_budget.confirmed_at) end,
    'usage',(select to_jsonb(u) from public.spare_purchase_usage_v78(v_budget.month_start,v_budget.month_end) u),
    'month_usage',(select to_jsonb(u) from public.spare_purchase_usage_v78(p_month) u),
    'changes',case when v_manager then coalesce((select jsonb_agg(jsonb_build_object(
      'date',c.changed_at,'limit_net',c.settings->'limit_net','before',c.previous_settings->'limit_net',
      'reference',c.settings->'approval_reference') order by c.id desc)
      from public.spare_purchase_budget_changes c where c.month_start=v_budget.month_start),'[]'::jsonb) else '[]'::jsonb end,
    'staff',case when v_manager then coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',concat_ws(' ',name,surname)) order by surname,name)
      from public.employees where active is not false and auth_user_id is not null),'[]'::jsonb) else '[]'::jsonb end,
    'suppliers',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by name)
      from public.purchase_suppliers where active is not false),'[]'::jsonb),
    'products',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'sku',p.sku,'unit',p.base_unit,'price',p.purchase_price) order by name)
      from public.products p where p.product_category='spare_part' and p.active is not false),'[]'::jsonb),
    'locations',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by name)
      from public.stock_locations where location_type='warehouse' and active is not false),'[]'::jsonb),
    'availability',coalesce((select jsonb_agg(to_jsonb(a)) from (
      select product_id,location_id,sum(available) available,sum(incoming) incoming,bool_or(recorded) recorded
      from (
        select b.product_id,b.stock_location_id location_id,greatest(b.quantity_on_hand-coalesce(b.reserved_quantity,0),0) available,0 incoming,true recorded
        from public.stock_location_balances b join public.products p on p.id=b.product_id where p.product_category='spare_part'
        union all
        select i.product_id,coalesce(r.stock_location_id,o.received_stock_location_id),0,
          greatest(i.ordered_quantity-coalesce(i.received_quantity,0),0),false
        from public.purchase_order_items i join public.purchase_orders o on o.id=i.purchase_order_id
        join public.products p on p.id=i.product_id left join public.spare_purchase_requests r on r.order_id=o.id
        where p.product_category='spare_part' and o.status='ordered'
      ) b group by product_id,location_id
    ) a),'[]'::jsonb),
    'jobs',coalesce((select jsonb_agg(to_jsonb(j)) from (
      (select id,title,'job' as kind from public.technical_jobs where active is not false
       and (v_manager or assigned_employee_id=v_actor) and status not in ('closed','cancelled') order by id desc limit 100)
      union all
      (select id,title,'service' from public.service_requests where active is not false
       and (v_manager or assigned_employee_id=v_actor) and status not in ('done','cancelled') order by id desc limit 100)
    ) j),'[]'::jsonb),
    'orders',coalesce((select jsonb_agg(to_jsonb(x) order by x.order_id desc) from (
      select r.*,o.status,s.name as supplier_name,loc.name as warehouse_name,
        (select string_agg(p.name||' × '||trim_scale(i.ordered_quantity)::text,', ' order by i.id)
         from public.purchase_order_items i join public.products p on p.id=i.product_id where i.purchase_order_id=r.order_id) as items
      from public.spare_purchase_requests r join public.purchase_orders o on o.id=r.order_id
      join public.purchase_suppliers s on s.id=o.supplier_id join public.stock_locations loc on loc.id=r.stock_location_id
      where (v_manager or r.requested_by=v_actor) and (r.released_month=p_month
        or (r.released_month is null and (date_trunc('month',r.submitted_at at time zone 'Europe/Prague')::date=p_month
          or (o.status='draft' and p_month=v_today))))
    ) x),'[]'::jsonb)
  );
end $$;

create or replace function public.spare_purchase_release_v78(p_order bigint,p_review boolean,p_note text,p_case bigint)
returns text[] language plpgsql set search_path=public,pg_temp as $$
declare
  v_actor uuid := public.current_employee_id();
  v_month date := public.spare_purchase_month_v78();
  v_date date := (now() at time zone 'Europe/Prague')::date;
  v_reasons text[] := '{}';
  v_used numeric;
  v_related numeric;
  v_case_id uuid;
  v_request public.spare_purchase_requests%rowtype;
  v_order public.purchase_orders%rowtype;
  v_budget public.spare_purchase_budgets%rowtype;
begin
  perform pg_advisory_xact_lock(78781, 0);
  select * into strict v_request from public.spare_purchase_requests where order_id=p_order for update;
  select * into strict v_order from public.purchase_orders where id=p_order for update;
  if v_order.status <> 'draft' then raise exception 'Požadavek je již vyřízený.'; end if;
  select * into v_budget from public.spare_purchase_budgets where v_month between month_start and month_end;
  select committed into v_used from public.spare_purchase_usage_v78(v_budget.month_start,v_budget.month_end);
  if v_budget.confirmed_at is null then v_reasons := array_append(v_reasons,'Rozpočet na toto období čeká na schválení.'); end if;
  if v_budget.limit_net is not null and v_used + v_request.amount_net > v_budget.limit_net then
    v_reasons := array_append(v_reasons,'Nákup by překročil strop rozpočtu za celé období.');
  end if;
  if p_review and (v_budget.confirmed_at is null or v_used + v_request.amount_net > v_budget.limit_net) then
    raise exception 'Nejdřív doložte schválení dostatečného rozpočtu pro celé období.';
  end if;
  if not coalesce(v_request.requested_by=any(v_budget.purchaser_ids),false) then
    v_reasons := array_append(v_reasons,'Objednávající osoba není pověřená pro toto období.');
  end if;
  if not coalesce(v_order.supplier_id=any(v_budget.supplier_ids),false) then
    v_reasons := array_append(v_reasons,'Dodavatel není ve schváleném rozpočtu.');
  end if;
  if exists (
    select 1 from public.purchase_order_items i
    left join lateral (select count(*) records,coalesce(sum(greatest(b.quantity_on_hand-coalesce(b.reserved_quantity,0),0)),0) qty
      from public.stock_location_balances b where b.stock_location_id=v_request.stock_location_id and b.product_id=i.product_id) stock on true
    left join lateral (select coalesce(sum(greatest(j.ordered_quantity-coalesce(j.received_quantity,0),0)),0) qty
      from public.purchase_order_items j join public.purchase_orders o on o.id=j.purchase_order_id
      left join public.spare_purchase_requests other on other.order_id=o.id
      where j.product_id=i.product_id and o.status='ordered'
        and coalesce(other.stock_location_id,o.received_stock_location_id)=v_request.stock_location_id) incoming on true
    left join lateral (select max(p.target_stock_quantity) qty from public.purchase_product_profiles p
      where p.product_id=i.product_id and p.supplier_id=v_order.supplier_id and p.active is not false) target on true
    where i.purchase_order_id=p_order and (stock.records=0 or
      (v_request.purpose='stock' and (coalesce(target.qty,0)<=0 or
        i.ordered_quantity+stock.qty+incoming.qty>target.qty))
      or (v_request.purpose='repair' and stock.qty+incoming.qty>=i.ordered_quantity)
    )
  ) then
    v_reasons := array_append(v_reasons,'Ověřte zásobu a otevřené objednávky. Stav chybí, pokrývá potřebu nebo by nákup překročil cílový stav.');
  end if;
  select coalesce(sum(r.amount_net),0) + v_request.amount_net into v_related
  from public.spare_purchase_requests r join public.purchase_orders o on o.id=r.order_id
  where r.released_at is not null and o.status in ('ordered','received') and (
    (v_request.purpose='repair' and (r.technical_job_id=v_request.technical_job_id or r.service_request_id=v_request.service_request_id))
    or (v_request.purpose='stock' and r.purpose='stock' and r.stock_location_id=v_request.stock_location_id
      and o.order_date>=v_date-6 and exists (
        select 1 from public.purchase_order_items a join public.purchase_order_items b on b.product_id=a.product_id
        where a.purchase_order_id=p_order and b.purchase_order_id=r.order_id))
  );
  if v_related > coalesce(v_budget.order_limit_net,0) then
    v_reasons := array_append(v_reasons,'Související nákupy překračují limit jedné objednávky.');
  end if;
  if v_related > 10000 then
    v_reasons := array_append(v_reasons,'Je třeba dokončený výdajový schvalovací spis.');
  end if;
  if p_review and v_related > 10000 then
    select c.id into v_case_id from public.approval_cases_v71 c
    where c.case_number=p_case and c.state='completed' and c.case_type='expense'
      and c.currency='CZK' and greatest(coalesce(c.amount_ex_vat,0),coalesce(c.recurring_12m_ex_vat,0))>=v_related
      and c.title like ('[ND-'||p_order::text||']%');
    if v_case_id is null then
      raise exception 'Doložte dokončený výdajový spis s označením [ND-%] a celou související částkou.',p_order;
    end if;
  end if;
  if cardinality(v_reasons)>0 and not p_review then
    update public.spare_purchase_requests set pending_reasons=v_reasons where order_id=p_order;
    return v_reasons;
  end if;
  update public.spare_purchase_requests set pending_reasons=v_reasons,released_month=v_month,released_at=now(),
    released_by=v_actor,decided_at=case when p_review then now() end,decided_by=case when p_review then v_actor end,
    decision_note=p_note,approval_case_id=v_case_id where order_id=p_order;
  update public.purchase_orders set status='ordered',order_date=v_date where id=p_order;
  return '{}';
end $$;

create or replace function public.spare_purchase_submit_v78(
  p_request_key uuid,p_supplier bigint,p_location bigint,p_purpose text,p_job bigint,p_service bigint,p_reason text,p_items jsonb
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_actor uuid := public.current_employee_id();
  v_order bigint;
  v_amount numeric(14,2);
  v_reasons text[];
begin
  perform public.security_assert_active_employee();
  if v_actor is null then raise exception 'Přístup vyžaduje zaměstnanecký účet.' using errcode='42501'; end if;
  if p_request_key is null then raise exception 'Chybí identifikátor požadavku.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_key::text,78782));
  select r.order_id into v_order from public.spare_purchase_requests r
    where r.request_key=p_request_key and r.requested_by=v_actor;
  if v_order is not null then
    return (select jsonb_build_object('order_id',r.order_id,'status',o.status,'reasons',r.pending_reasons)
      from public.spare_purchase_requests r join public.purchase_orders o on o.id=r.order_id where r.order_id=v_order);
  end if;
  if not exists(select 1 from public.purchase_suppliers where id=p_supplier and active is not false)
     or not exists(select 1 from public.stock_locations where id=p_location and location_type='warehouse' and active is not false) then
    raise exception 'Vyberte aktivního dodavatele a sklad.';
  end if;
  if nullif(btrim(p_reason),'') is null or p_purpose is null or p_purpose not in ('stock','repair') then
    raise exception 'Vyberte účel a doplňte důvod nákupu.';
  end if;
  if p_purpose='repair' and not (
    (p_service is null and exists(select 1 from public.technical_jobs where id=p_job and active is not false
      and status not in ('closed','cancelled') and (public.has_manager_access() or assigned_employee_id=v_actor)))
    or (p_job is null and exists(select 1 from public.service_requests where id=p_service and active is not false
      and status not in ('done','cancelled') and (public.has_manager_access() or assigned_employee_id=v_actor)))
  ) then
    raise exception 'Vyberte vlastní otevřený servisní zásah nebo technickou zakázku.';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Doplňte položky.'; end if;
  if jsonb_array_length(p_items) not between 1 and 50 then raise exception 'Zadejte 1 až 50 položek.'; end if;
  if exists(select 1 from jsonb_to_recordset(p_items) x(product_id bigint,quantity numeric,unit_net numeric)
      where x.quantity is null or x.quantity not between .001 and 999999 or round(x.quantity,3)<>x.quantity
        or x.unit_net is null or x.unit_net not between .01 and 9999999 or round(x.unit_net,2)<>x.unit_net
        or not exists(select 1 from public.products p where p.id=x.product_id and p.product_category='spare_part' and p.active is not false))
      or (select count(distinct product_id) from jsonb_to_recordset(p_items) x(product_id bigint))<>jsonb_array_length(p_items) then
    raise exception 'Použijte aktivní skladové karty náhradních dílů, každou jednou, s platným množstvím a cenou.';
  end if;
  select round(sum(round(quantity*unit_net,2)),2) into v_amount
    from jsonb_to_recordset(p_items) x(quantity numeric,unit_net numeric);
  if v_amount <= 0 then raise exception 'Součet cen musí být kladný.'; end if;
  insert into public.purchase_orders (supplier_id,order_scope,status,order_date,received_stock_location_id,note,created_by,spare_procurement)
    values (p_supplier,'general','draft',(now() at time zone 'Europe/Prague')::date,p_location,btrim(p_reason),v_actor,true)
    returning id into v_order;
  insert into public.purchase_order_items (purchase_order_id,product_id,ordered_quantity,unit_cost)
    select v_order,product_id,quantity,unit_net from jsonb_to_recordset(p_items) x(product_id bigint,quantity numeric,unit_net numeric);
  insert into public.spare_purchase_requests(order_id,request_key,purpose,stock_location_id,technical_job_id,service_request_id,justification,amount_net,requested_by)
    values (v_order,p_request_key,p_purpose,p_location,case when p_purpose='repair' then p_job end,
      case when p_purpose='repair' then p_service end,btrim(p_reason),v_amount,v_actor);
  v_reasons := public.spare_purchase_release_v78(v_order,false,null,null);
  return jsonb_build_object('order_id',v_order,'status',case when cardinality(v_reasons)=0 then 'ordered' else 'draft' end,'reasons',v_reasons);
end $$;

create or replace function public.spare_purchase_decide_v78(p_order bigint,p_decision text,p_note text,p_case bigint default null)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_actor uuid := public.current_employee_id();
  v_request public.spare_purchase_requests%rowtype;
begin
  perform public.security_assert_active_employee();
  if v_actor is null then raise exception 'Přístup vyžaduje zaměstnanecký účet.' using errcode='42501'; end if;
  if p_decision is null or p_decision not in ('release','cancel','retry')
     or (p_decision<>'retry' and nullif(btrim(p_note),'') is null) then
    raise exception 'Zadejte rozhodnutí a důvod.';
  end if;
  perform pg_advisory_xact_lock(78781, 0);
  select * into strict v_request from public.spare_purchase_requests where order_id=p_order for update;
  if p_decision='retry' then
    if v_actor<>v_request.requested_by and not public.has_manager_access() then
      raise exception 'Ověření může spustit žadatel nebo vedení.' using errcode='42501';
    end if;
    perform public.spare_purchase_release_v78(p_order,false,null,null);
  elsif p_decision='release' then
    if not public.has_manager_access() or v_actor=v_request.requested_by then
      raise exception 'Výjimku schvaluje jiná osoba z vedení.' using errcode='42501';
    end if;
    perform public.spare_purchase_release_v78(p_order,true,btrim(p_note),p_case);
  else
    if v_actor<>v_request.requested_by and not public.has_manager_access() then
      raise exception 'Storno provádí žadatel nebo vedení.' using errcode='42501';
    end if;
    update public.spare_purchase_requests set decided_at=now(),decided_by=v_actor,decision_note=btrim(p_note) where order_id=p_order;
    update public.purchase_orders set status='cancelled' where id=p_order and status in ('draft','ordered')
      and not exists(select 1 from public.purchase_order_items i where i.purchase_order_id=p_order and i.received_quantity>0);
    if not found then raise exception 'Stornovat lze pouze otevřenou objednávku bez příjmu.'; end if;
  end if;
end $$;

create or replace function public.spare_purchase_protect_order_v78()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare r public.spare_purchase_requests%rowtype;
begin
  select * into r from public.spare_purchase_requests where order_id=old.id;
  if not found then
    if new.status='ordered' and old.status='draft' and new.invoice_number is null and new.delivery_note_number is null
      and exists(select 1 from public.spare_purchase_budgets where public.spare_purchase_month_v78() between month_start and month_end and confirmed_at is not null)
      and exists(select 1 from public.purchase_order_items i join public.products p on p.id=i.product_id
        where i.purchase_order_id=old.id and p.product_category='spare_part') then
      raise exception 'Objednávku náhradních dílů zadejte přes stránku Náhradní díly.';
    end if;
    return new;
  end if;
  if new.supplier_id is distinct from old.supplier_id or new.created_by is distinct from old.created_by
    or new.spare_procurement is distinct from old.spare_procurement
    or new.received_stock_location_id is distinct from r.stock_location_id
    or (new.order_date<>old.order_date and not (old.status='draft' and new.status='ordered' and r.released_at is not null))
    or (new.status is distinct from old.status and not (
      (old.status='draft' and new.status='ordered' and r.released_at is not null)
      or (old.status='ordered' and new.status='received' and r.released_at is not null)
      or (old.status in ('ordered','draft') and new.status='cancelled' and r.decided_at=now() and r.decided_by=public.current_employee_id())
    )) then
    raise exception 'Použijte řízený nákup dílů a jeho schválený cílový sklad.';
  end if;
  return new;
end $$;

create or replace function public.spare_purchase_protect_items_v78()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare v_old_order bigint; v_new_order bigint;
begin
  if tg_op<>'INSERT' then v_old_order:=old.purchase_order_id; end if;
  if tg_op<>'DELETE' then v_new_order:=new.purchase_order_id; end if;
  if exists(select 1 from public.spare_purchase_requests where order_id in (v_old_order,v_new_order)) then
    if tg_op<>'UPDATE' then raise exception 'Řádky předaného řízeného nákupu nelze měnit.'; end if;
    if new.purchase_order_id<>old.purchase_order_id or new.product_id<>old.product_id
      or new.ordered_quantity<>old.ordered_quantity or new.unit_cost is distinct from old.unit_cost
      or new.received_quantity>old.ordered_quantity
      or not exists(select 1 from public.purchase_orders where id=v_old_order and status in ('ordered','received')) then
      raise exception 'U řízeného nákupu lze při příjmu měnit jen přijaté množství do objednaného počtu.';
    end if;
  elsif tg_op<>'DELETE' and exists(
    select 1 from public.purchase_orders o join public.products p on p.id=new.product_id
    where o.id=v_new_order and o.status='ordered' and o.invoice_number is null and o.delivery_note_number is null
      and o.document_type<>'internal_receipt' and p.product_category='spare_part'
      and exists(select 1 from public.spare_purchase_budgets where public.spare_purchase_month_v78() between month_start and month_end and confirmed_at is not null)
  ) then
    raise exception 'Objednávku náhradních dílů zadejte přes stránku Náhradní díly.';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists spare_purchase_protect_order_v78 on public.purchase_orders;
create trigger spare_purchase_protect_order_v78 before update on public.purchase_orders
for each row execute function public.spare_purchase_protect_order_v78();
drop trigger if exists spare_purchase_protect_items_v78 on public.purchase_order_items;
create trigger spare_purchase_protect_items_v78 before insert or update or delete on public.purchase_order_items
for each row execute function public.spare_purchase_protect_items_v78();

revoke all on function public.spare_purchase_month_v78(),public.spare_purchase_usage_v78(date,date),
  public.spare_purchase_configure_v78(date,date,numeric,numeric,uuid[],bigint[],text),public.spare_purchase_workspace_v78(date),
  public.spare_purchase_submit_v78(uuid,bigint,bigint,text,bigint,bigint,text,jsonb),public.spare_purchase_release_v78(bigint,boolean,text,bigint),
  public.spare_purchase_decide_v78(bigint,text,text,bigint),public.spare_purchase_protect_order_v78(),
  public.spare_purchase_protect_items_v78() from public,anon,authenticated;
grant execute on function public.spare_purchase_configure_v78(date,date,numeric,numeric,uuid[],bigint[],text),
  public.spare_purchase_workspace_v78(date),public.spare_purchase_submit_v78(uuid,bigint,bigint,text,bigint,bigint,text,jsonb),
  public.spare_purchase_decide_v78(bigint,text,text,bigint) to authenticated;

notify pgrst,'reload schema';
commit;
