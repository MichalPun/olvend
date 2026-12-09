begin;

update public.purchase_orders
set source_message_id=null,
    updated_at=now()
where id in(183,184)
  and status='cancelled'
  and external_order_number is null;

commit;
