begin;
select set_config('request.jwt.claim.role','service_role',true);
do $$
declare v_tx bigint;v_invoice bigint;v_result jsonb;
begin
  insert into public.finance_bank_transactions(provider,account_id,external_id,booked_on,amount,currency,counterparty_name,counterparty_account,counterparty_bank_code,variable_symbol,message,raw_payload,imported_at)
  values('test','TEST-MISSING','finance-v27-missing','2026-11-29',-777.77,'CZK','Zapomenutý dodavatel','123456789','0100','991122','Úhrada faktury','{}',now()) returning id into v_tx;
  insert into public.finance_received_invoices(source_provider,source_external_id,supplier_name,document_number,issue_date,due_date,currency,net_amount,vat_amount,total_amount,bank_account,bank_code,variable_symbol,status,payment_status)
  values('api','finance-v27-invoice','Zapomenutý dodavatel','TEST-991122','2026-11-20','2026-11-29','CZK',777.77,0,777.77,'123456789','0100','991122','ready_for_payment','unpaid') returning id into v_invoice;
  select public.finance_retry_unmatched_bank_v2() into v_result;
  if not exists(select 1 from public.finance_payment_matches where bank_transaction_id=v_tx and invoice_id=v_invoice and status='confirmed') then
    raise exception 'Opožděně doručená faktura se nespárovala s bankovní platbou.';
  end if;
  if (select payment_status from public.finance_received_invoices where id=v_invoice)<>'paid' then raise exception 'Faktura není po spárování uhrazená.'; end if;
end;
$$;
rollback;
