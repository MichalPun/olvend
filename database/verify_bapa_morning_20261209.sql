select jsonb_pretty(jsonb_build_object(
  'mail_account',(
    select jsonb_build_object(
      'last_sync_at', last_sync_at,
      'last_error', last_error,
      'finance_last_uid', finance_last_uid,
      'finance_last_result', finance_last_result
    )
    from public.mail_accounts
    where account_purpose='finance_intake' and active
    order by updated_at desc limit 1
  ),
  'today_order',(
    select jsonb_build_object(
      'id', o.id,
      'status', o.status,
      'external_order_number', o.external_order_number,
      'order_date', o.order_date,
      'delivery_date', o.delivery_date,
      'auto_receive_at', o.auto_receive_at,
      'received_at', o.received_at,
      'received_stock_location_id', o.received_stock_location_id,
      'items',(
        select jsonb_agg(jsonb_build_object(
          'product_id', i.product_id,
          'product', p.name,
          'ordered', i.ordered_quantity,
          'received', i.received_quantity
        ) order by i.id)
        from public.purchase_order_items i
        join public.products p on p.id=i.product_id
        where i.purchase_order_id=o.id
      )
    )
    from public.purchase_orders o
    where o.supplier_id=17 and o.delivery_date=date '2026-12-09'
    order by o.id desc limit 1
  ),
  'today_bagette_stock',coalesce((
    select jsonb_agg(jsonb_build_object(
      'product_id', p.id,
      'product', p.name,
      'quantity', stock.quantity
    ) order by p.name)
    from (
      select product_id,sum(quantity_on_hand) quantity
      from public.stock_location_balances
      where stock_location_id=1 and product_id in(236,237,238,239,254,266,282)
      group by product_id
    ) stock
    join public.products p on p.id=stock.product_id
  ),'[]'::jsonb),
  'cron',coalesce((
    select jsonb_agg(jsonb_build_object('jobid',jobid,'jobname',jobname,'schedule',schedule,'active',active))
    from cron.job where jobname='email-purchase-order-auto-receive-v39'
  ),'[]'::jsonb),
  'duplicate_cleanup',(
    select jsonb_build_object(
      'orders',jsonb_agg(jsonb_build_object(
        'id',id,'status',status,'external_order_number',external_order_number,
        'received_at',received_at
      ) order by id),
      'reversal_movements',(
        select count(*) from public.stock_movements_v13
        where reference_type='purchase_order_duplicate_reversal'
          and reference_id='bapa-legacy-duplicate-20261209'
      )
    )
    from public.purchase_orders where id in(179,182,183,184)
  ),
  'cestovatel_planogram',(
    select jsonb_build_object(
      'slot_id',id,'machine_id',machine_id,'slot_code',slot_code,
      'product_sku',product_sku,'product_name',product_name,
      'primary_product_id',primary_product_id
    )
    from public.machine_planogram_slots where id=1681
  ),
  'route_minimum',(
    select route_payload->'fresh_load_minimums'
    from public.route_plans where id=258
  ),
  'vehicle_cestovatel',(
    select coalesce(sum(quantity_on_hand),0)
    from public.stock_location_balances balance
    join public.stock_locations location on location.id=balance.stock_location_id
    where location.location_type='vehicle' and location.vehicle_id=6 and balance.product_id=282
  ),
  'daily_instruction',(
    select jsonb_build_object('id',id,'title',title,'active',is_active,'valid_to',valid_to)
    from public.daily_instructions
    where source_reference='bapa-cestovatel-minimum:2026-12-09:route:258'
  )
));
