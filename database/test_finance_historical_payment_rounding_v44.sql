begin;

do $$
declare
  v_invoice_id bigint;
  v_payment_status text;
  v_remaining numeric;
  v_status text;
begin
  select id into v_invoice_id
  from public.finance_received_invoices
  where source_provider='money_s3'
    and money_remaining_amount=0
  order by id
  limit 1;

  if v_invoice_id is null then
    raise exception 'Chybí historická Money faktura pro regresní test.';
  end if;

  update public.finance_received_invoices
  set payment_status='partially_paid',
      operational_remaining_amount=99,
      status='ready_for_payment'
  where id=v_invoice_id;

  select payment_status,operational_remaining_amount,status
  into v_payment_status,v_remaining,v_status
  from public.finance_received_invoices
  where id=v_invoice_id;

  if v_payment_status<>'paid' or v_remaining<>0 or v_status<>'settled' then
    raise exception 'Money settlement guard selhal: %, %, %',v_payment_status,v_remaining,v_status;
  end if;
end;
$$;

rollback;
