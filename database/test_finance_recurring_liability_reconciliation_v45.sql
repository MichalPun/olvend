begin;

do $$
declare
  v_liability_id bigint;
  v_tx_id bigint;
  v_import_sha text:=repeat('4',64);
  v_status text;
  v_match_count integer;
begin
  insert into public.finance_liabilities(
    source_provider,source_external_id,internal_number,description,category,
    issue_date,due_date,currency,total_amount,actual_remaining_amount,
    orderable_remaining_amount,payment_status,bank_account,bank_code,variable_symbol
  ) values(
    'manual','test-v45-recurring','TEST-V45-REC','Test opakovaného závazku','Splátky a financování',
    current_date-40,current_date-10,'CZK',321.45,321.45,321.45,'unpaid','123456789','5500','987654321'
  ) returning id into v_liability_id;

  insert into public.finance_bank_transactions(
    provider,account_id,external_id,booked_on,amount,currency,
    counterparty_account,counterparty_bank_code,variable_symbol,raw_payload
  ) values(
    'raiffeisenbank','6544188002','test-v45-recurring-tx',current_date,-321.45,'CZK',
    '123456789','5500','987654321',jsonb_build_object('import_sha256',v_import_sha)
  ) returning id into v_tx_id;

  perform public.finance_reconcile_recurring_liabilities_v1(v_import_sha);

  select payment_status into v_status
  from public.finance_liabilities where id=v_liability_id;
  select count(*) into v_match_count
  from public.finance_payment_matches
  where liability_id=v_liability_id and bank_transaction_id=v_tx_id and status='confirmed';

  if v_status<>'paid' or v_match_count<>1 then
    raise exception 'Regresní test opakovaného závazku selhal: status %, matches %',v_status,v_match_count;
  end if;
end;
$$;

do $$
declare
  v_invoice_id bigint;
  v_liability_id bigint;
  v_batch_id bigint;
  v_tx_id bigint;
  v_match_invoice bigint;
  v_match_liability bigint;
begin
  insert into public.finance_received_invoices(
    source_provider,source_external_id,supplier_name,document_number,
    currency,net_amount,vat_amount,total_amount,status,payment_status,
    money_remaining_amount,operational_remaining_amount
  ) values(
    'money_s3','test-v45-invoice','Test supplier','TEST-V45-INV',
    'CZK',555,0,555,'settled','paid',0,0
  ) returning id into v_invoice_id;

  insert into public.finance_liabilities(
    source_provider,source_external_id,internal_number,description,category,
    issue_date,due_date,currency,total_amount,actual_remaining_amount,
    orderable_remaining_amount,payment_status,bank_account,bank_code,variable_symbol
  ) values(
    'manual','test-v45-ordered','TEST-V45-ORD','Test závazku z příkazu','Splátky a financování',
    current_date-20,current_date-5,'CZK',555,555,555,'unpaid','987654321','2700','123450987'
  ) returning id into v_liability_id;

  insert into public.finance_payment_batches(
    batch_number,debtor_account,currency,requested_execution_date,status,bank_provider
  ) values('TEST-V45-BATCH','6544188002/5500','CZK',current_date,'ready','raiffeisenbank')
  returning id into v_batch_id;

  insert into public.finance_payment_batch_items(
    batch_id,liability_id,amount,creditor_account,creditor_bank_code,
    variable_symbol,status,source_kind,requested_execution_date
  ) values(v_batch_id,v_liability_id,555,'987654321','2700','123450987','prepared','olvend',current_date);

  insert into public.finance_bank_transactions(
    provider,account_id,external_id,booked_on,amount,currency,
    counterparty_account,counterparty_bank_code,variable_symbol,raw_payload
  ) values(
    'raiffeisenbank','6544188002','test-v45-redirect-tx',current_date,-555,'CZK',
    '987654321','2700','123450987','{}'::jsonb
  ) returning id into v_tx_id;

  insert into public.finance_payment_matches(
    invoice_id,bank_transaction_id,matched_amount,match_method,confidence,status,confirmed_at
  ) values(v_invoice_id,v_tx_id,555,'exact_vs',100,'confirmed',now());

  select invoice_id,liability_id into v_match_invoice,v_match_liability
  from public.finance_payment_matches where bank_transaction_id=v_tx_id and status='confirmed';

  if v_match_invoice is not null or v_match_liability<>v_liability_id then
    raise exception 'Regresní test přesměrování selhal: invoice %, liability %',v_match_invoice,v_match_liability;
  end if;
end;
$$;

rollback;
