-- Přijímá potvrzení objednávek BAPA přímo z textu e-mailu a po nočním
-- závozu je idempotentně přijme do skladu bez obsluhy skladníka.

begin;

alter table public.purchase_orders
  add column if not exists external_order_number text,
  add column if not exists source_message_id text,
  add column if not exists auto_receive_at timestamptz,
  add column if not exists auto_receive_stock_location_id bigint
    references public.stock_locations(id) on delete restrict;

create unique index if not exists purchase_orders_supplier_external_number_uidx
  on public.purchase_orders(supplier_id, external_order_number)
  where external_order_number is not null;

create unique index if not exists purchase_orders_source_message_uidx
  on public.purchase_orders(source_message_id)
  where source_message_id is not null;

create index if not exists purchase_orders_auto_receive_due_idx
  on public.purchase_orders(auto_receive_at, id)
  where status = 'ordered' and auto_receive_at is not null;

create or replace function public.ingest_bapa_order_email_v39(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  v_external_number text := upper(trim(coalesce(p_payload ->> 'external_order_number', '')));
  v_order_date_text text := trim(coalesce(p_payload ->> 'order_date', ''));
  v_delivery_date_text text := trim(coalesce(p_payload ->> 'delivery_date', ''));
  v_source_message_id text := nullif(trim(coalesce(p_payload ->> 'source_message_id', '')), '');
  v_order_date date;
  v_delivery_date date;
  v_supplier_id bigint;
  v_stock_location_id bigint;
  v_order_id bigint;
  v_existing_quantity numeric;
  v_total_quantity numeric := 0;
  v_declared_quantity numeric := nullif(p_payload ->> 'total_quantity', '')::numeric;
  v_total_amount numeric := nullif(p_payload ->> 'total_amount', '')::numeric;
  v_items jsonb := coalesce(p_payload -> 'items', '[]'::jsonb);
  v_item jsonb;
  v_supplier_item_code text;
  v_product_id bigint;
  v_quantity numeric;
  v_unit_cost numeric;
  v_auto_receive_at timestamptz;
begin
  if v_external_number !~ '^I[0-9]{5,}$' then
    raise exception 'Neplatné číslo objednávky BAPA: %', v_external_number;
  end if;
  if v_order_date_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or v_delivery_date_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'Objednávka BAPA nemá platná data objednání a dodání.';
  end if;
  v_order_date := v_order_date_text::date;
  v_delivery_date := v_delivery_date_text::date;
  if v_delivery_date < v_order_date then
    raise exception 'Datum dodání BAPA je před datem objednávky.';
  end if;
  if jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) = 0 then
    raise exception 'Objednávka BAPA neobsahuje položky.';
  end if;

  select id into v_supplier_id
  from public.purchase_suppliers
  where active and name = 'BAPA s.r.o.'
  order by id
  limit 1;
  if v_supplier_id is null then raise exception 'Aktivní dodavatel BAPA s.r.o. nebyl nalezen.'; end if;

  select id into v_stock_location_id
  from public.stock_locations
  where active and location_type = 'warehouse' and upper(name) = 'BLUČINA'
  order by id
  limit 1;
  if v_stock_location_id is null then raise exception 'Aktivní sklad BLUČINA nebyl nalezen.'; end if;

  perform pg_advisory_xact_lock(hashtextextended('bapa-email-order:' || v_external_number, 0));

  for v_item in select value from jsonb_array_elements(v_items)
  loop
    v_quantity := nullif(v_item ->> 'quantity', '')::numeric;
    if v_quantity is null or v_quantity <= 0 or v_quantity <> trunc(v_quantity) then
      raise exception 'Objednávka % obsahuje neplatné množství.', v_external_number;
    end if;
    v_total_quantity := v_total_quantity + v_quantity;
  end loop;
  if v_declared_quantity is not null and v_declared_quantity <> v_total_quantity then
    raise exception 'Objednávka % uvádí % ks, ale součet položek je % ks.',
      v_external_number, v_declared_quantity, v_total_quantity;
  end if;

  select id into v_order_id
  from public.purchase_orders
  where supplier_id = v_supplier_id
    and (
      external_order_number = v_external_number
      or (
        external_order_number is null
        and status <> 'cancelled'
        and note ilike '%' || v_external_number || '%'
      )
    )
  order by (external_order_number = v_external_number) desc, id desc
  limit 1
  for update;

  if v_order_id is not null then
    select coalesce(sum(ordered_quantity), 0) into v_existing_quantity
    from public.purchase_order_items
    where purchase_order_id = v_order_id;
    if v_existing_quantity <> v_total_quantity then
      return jsonb_build_object(
        'status', 'duplicate_conflict', 'order_id', v_order_id,
        'external_order_number', v_external_number,
        'existing_quantity', v_existing_quantity, 'email_quantity', v_total_quantity
      );
    end if;
    update public.purchase_orders
    set source_message_id = coalesce(source_message_id, v_source_message_id), updated_at = now()
    where id = v_order_id;
    return jsonb_build_object(
      'status', 'duplicate', 'order_id', v_order_id,
      'external_order_number', v_external_number, 'total_quantity', v_total_quantity
    );
  end if;

  v_auto_receive_at := make_timestamptz(
    extract(year from v_delivery_date)::integer,
    extract(month from v_delivery_date)::integer,
    extract(day from v_delivery_date)::integer,
    1, 0, 0, 'Europe/Prague'
  );

  insert into public.purchase_orders (
    supplier_id, order_scope, status, order_date, delivery_date, note,
    external_order_number, source_message_id, auto_receive_at,
    auto_receive_stock_location_id
  ) values (
    v_supplier_id, 'bagette_pilot', 'ordered', v_order_date, v_delivery_date,
    format(
      'BAPA · objednávka %s z e-mailu · %s ks%s · automatický příjem do skladu BLUČINA od 01:00 Europe/Prague.',
      v_external_number,
      trim(to_char(v_total_quantity, 'FM999999990')),
      case when v_total_amount is null then '' else format(' · %s Kč včetně DPH', trim(to_char(v_total_amount, 'FM999999990D00'))) end
    ),
    v_external_number, v_source_message_id, v_auto_receive_at,
    v_stock_location_id
  ) returning id into v_order_id;

  for v_item in select value from jsonb_array_elements(v_items)
  loop
    v_supplier_item_code := trim(coalesce(v_item ->> 'supplier_item_code', ''));
    v_quantity := nullif(v_item ->> 'quantity', '')::numeric;
    v_unit_cost := nullif(v_item ->> 'unit_cost', '')::numeric;
    if v_supplier_item_code !~ '^[0-9]{8}$' or v_unit_cost is null or v_unit_cost < 0 then
      raise exception 'Objednávka % obsahuje neplatný kód nebo cenu položky.', v_external_number;
    end if;

    select product_id into v_product_id
    from public.supplier_product_mappings
    where supplier_id = v_supplier_id
      and supplier_item_code = v_supplier_item_code
      and active
    order by id
    limit 1;
    if v_product_id is null then
      raise exception 'Kód BAPA % nemá aktivní skladovou kartu.', v_supplier_item_code;
    end if;

    insert into public.purchase_order_items (
      purchase_order_id, product_id, ordered_quantity, received_quantity, unit_cost, note
    ) values (
      v_order_id, v_product_id, v_quantity, 0, v_unit_cost,
      format('BAPA %s · automaticky načteno z potvrzení %s.', v_supplier_item_code, v_external_number)
    );
  end loop;

  return jsonb_build_object(
    'status', 'created', 'order_id', v_order_id,
    'external_order_number', v_external_number,
    'delivery_date', v_delivery_date,
    'auto_receive_at', v_auto_receive_at,
    'total_quantity', v_total_quantity
  );
end
$function$;

revoke all on function public.ingest_bapa_order_email_v39(jsonb) from public, anon, authenticated;
grant execute on function public.ingest_bapa_order_email_v39(jsonb) to service_role;

create or replace function public.auto_receive_email_purchase_orders_v39()
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $function$
declare
  v_order public.purchase_orders%rowtype;
  v_item record;
  v_batch_id bigint;
  v_movements jsonb;
  v_result jsonb;
  v_received integer := 0;
  v_item_count integer;
  v_errors jsonb := '[]'::jsonb;
begin
  for v_order in
    select purchase.*
    from public.purchase_orders purchase
    where purchase.status = 'ordered'
      and purchase.external_order_number is not null
      and purchase.auto_receive_at is not null
      and purchase.auto_receive_at <= clock_timestamp()
      and purchase.auto_receive_stock_location_id is not null
    order by purchase.auto_receive_at, purchase.id
    for update skip locked
  loop
    begin
      if exists (
        select 1
        from public.stock_movements_v13 movement
        where movement.reference_type = 'purchase_order'
          and movement.reference_id = v_order.id::text
          and movement.movement_type = 'receipt'
      ) then
        raise exception 'Objednávka už má skladový příjem, ale není označena jako přijatá.';
      end if;

      v_movements := '[]'::jsonb;
      v_item_count := 0;
      for v_item in
        select item.*, product.shelf_life_days, supplier.name supplier_name,
               (
                 select mapping.supplier_item_code
                 from public.supplier_product_mappings mapping
                 where mapping.supplier_id = v_order.supplier_id
                   and mapping.product_id = item.product_id
                   and mapping.active
                 order by mapping.id
                 limit 1
               ) supplier_item_code
        from public.purchase_order_items item
        join public.products product on product.id = item.product_id
        join public.purchase_suppliers supplier on supplier.id = v_order.supplier_id
        where item.purchase_order_id = v_order.id
        order by item.id
      loop
        if v_item.ordered_quantity <= 0 or v_item.received_quantity <> 0 then
          raise exception 'Položky objednávky nejsou v bezpečném stavu pro automatický příjem.';
        end if;

        insert into public.inventory_batches (
          product_id, lot_code, use_by_date, received_at, supplier_name, note
        ) values (
          v_item.product_id,
          format(
            'EMAIL-%s-%s-%s',
            v_order.external_order_number,
            to_char(v_order.delivery_date, 'YYYYMMDD'),
            coalesce(v_item.supplier_item_code, v_item.product_id::text)
          ),
          v_order.delivery_date + greatest(coalesce(v_item.shelf_life_days, 0), 0),
          clock_timestamp(),
          v_item.supplier_name,
          format('Automatický příjem objednávky %s z e-mailu.', v_order.external_order_number)
        ) returning id into v_batch_id;

        v_movements := v_movements || jsonb_build_array(jsonb_build_object(
          'product_id', v_item.product_id,
          'batch_id', v_batch_id,
          'from_stock_location_id', null,
          'to_stock_location_id', v_order.auto_receive_stock_location_id,
          'movement_type', 'receipt',
          'quantity_base_units', v_item.ordered_quantity,
          'unit_price', v_item.unit_cost,
          'reference_type', 'purchase_order',
          'reference_id', v_order.id::text,
          'note', format('%s · automatický příjem z e-mailové objednávky', v_order.external_order_number)
        ));
        v_item_count := v_item_count + 1;
      end loop;

      if v_item_count = 0 then raise exception 'Objednávka nemá žádné položky.'; end if;
      select public.apply_stock_movements_v13(v_movements) into v_result;
      if coalesce((v_result ->> 'inserted')::integer, 0) <> v_item_count then
        raise exception 'Skladové pohyby nebyly kompletní: %', v_result;
      end if;

      update public.purchase_order_items
      set received_quantity = ordered_quantity,
          note = concat_ws(' · ', nullif(note, ''), 'Automaticky přijato po nočním závozu.'),
          updated_at = now()
      where purchase_order_id = v_order.id;

      update public.purchase_orders
      set status = 'received',
          received_at = clock_timestamp(),
          received_stock_location_id = auto_receive_stock_location_id,
          note = concat_ws(' · ', nullif(note, ''), 'Přijato automaticky po nočním závozu.'),
          updated_at = now()
      where id = v_order.id;
      v_received := v_received + 1;
    exception when others then
      v_errors := v_errors || jsonb_build_array(jsonb_build_object(
        'order_id', v_order.id,
        'external_order_number', v_order.external_order_number,
        'error', sqlerrm
      ));
    end;
  end loop;

  return jsonb_build_object(
    'received_orders', v_received,
    'errors', v_errors,
    'checked_at', clock_timestamp()
  );
end
$function$;

revoke all on function public.auto_receive_email_purchase_orders_v39() from public, anon, authenticated;

-- Převezme dnešní ručně zaevidovanou objednávku I757311 pod obecnou automatizaci.
update public.purchase_orders purchase
set external_order_number = 'I757311',
    auto_receive_at = make_timestamptz(2026, 12, 2, 1, 0, 0, 'Europe/Prague'),
    auto_receive_stock_location_id = location.id,
    updated_at = now()
from public.stock_locations location
where purchase.note like '%[BAPA-I757311-AUTO-RECEIPT-V1]%'
  and location.active
  and location.location_type = 'warehouse'
  and upper(location.name) = 'BLUČINA';

do $block$
declare
  v_job_id bigint;
begin
  select jobid into v_job_id
  from cron.job
  where jobname = 'email-purchase-order-auto-receive-v39'
  limit 1;
  if v_job_id is not null then perform cron.unschedule(v_job_id); end if;

  perform cron.schedule(
    'email-purchase-order-auto-receive-v39',
    '*/5 * * * *',
    'select public.auto_receive_email_purchase_orders_v39();'
  );
end
$block$;

-- Nová verze musí jednou znovu projít poslední zprávy, protože starší worker
-- textové e-maily bez přílohy označil jako prohlédnuté, ale nezpracoval je.
update public.mail_accounts
set finance_last_uid = greatest(coalesce(finance_last_uid, 0) - 200, 0),
    updated_at = now()
where account_purpose = 'finance_intake' and active;

comment on function public.ingest_bapa_order_email_v39(jsonb) is
  'Idempotentně založí BAPA objednávku vytěženou z textu potvrzovacího e-mailu.';
comment on function public.auto_receive_email_purchase_orders_v39() is
  'Každých pět minut bezpečně přijme splatné e-mailové objednávky do nastaveného skladu.';

commit;
