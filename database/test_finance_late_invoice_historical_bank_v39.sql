begin;
select set_config('request.jwt.claim.role','service_role',true);

do $$
declare
  v_cutover timestamptz;
  v_tx bigint;
  v_invoice bigint;
begin
  select bank_ai_cutover_at into v_cutover
  from public.finance_ai_settings_v2 where id=true;

  insert into public.finance_bank_transactions(
    provider,account_id,external_id,booked_on,amount,currency,
    counterparty_name,counterparty_account,counterparty_bank_code,
    variable_symbol,message,raw_payload,imported_at
  ) values(
    'test','TEST-LATE-INVOICE','finance-v39-bank','2026-11-19',-778.88,'CZK',
    'Pozdě přijatý dodavatel','987654321','0100','390077','Úhrada faktury','{}',
    v_cutover-interval '1 day'
  ) returning id into v_tx;

  insert into public.finance_received_invoices(
    source_provider,source_external_id,supplier_name,document_number,
    issue_date,due_date,currency,net_amount,vat_amount,total_amount,
    bank_account,bank_code,variable_symbol,status,payment_status,created_at
  ) values(
    'api','finance-v39-invoice','Pozdě přijatý dodavatel','TEST-390077',
    '2026-11-18','2026-11-19','CZK',778.88,0,778.88,
    '987654321','0100','390077','ready_for_payment','unpaid',v_cutover+interval '1 day'
  ) returning id into v_invoice;

  perform public.finance_retry_unmatched_bank_v2();

  if not exists(
    select 1 from public.finance_payment_matches
    where bank_transaction_id=v_tx and invoice_id=v_invoice
      and status='confirmed' and match_method='exact_vs_amount'
  ) then
    raise exception 'Historická platba se po přijetí nové faktury nespárovala.';
  end if;
  if (select payment_status from public.finance_received_invoices where id=v_invoice)<>'paid' then
    raise exception 'Pozdě přijatá faktura není po spárování uhrazená.';
  end if;
end;
$$;

rollback;
