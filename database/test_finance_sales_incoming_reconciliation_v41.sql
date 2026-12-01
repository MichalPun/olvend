begin;

do $$
declare
  v_document_id bigint;
  v_tx1 bigint;
  v_tx2 bigint;
  v_result jsonb;
  v_row public.sales_documents%rowtype;
begin
  insert into public.sales_documents(
    document_type,customer_name,issued_at,currency,total_amount,status,note,variable_symbol,due_date
  ) values (
    'invoice','TEST incoming reconciliation',now(),'CZK',1000,'issued','[rada:TEST-INCOMING-V41]','9912345678',current_date
  ) returning id into v_document_id;

  insert into public.finance_bank_transactions(
    provider,account_id,external_id,booked_on,amount,currency,counterparty_name,variable_symbol,raw_payload
  ) values (
    'test','test-v41','partial-'||v_document_id,current_date,400,'CZK','TEST payer','9912345678','{}'::jsonb
  ) returning id into v_tx1;

  v_result:=public.finance_reconcile_incoming_sales_v1(null);
  select * into v_row from public.sales_documents where id=v_document_id;
  if v_row.status<>'partially_paid' or v_row.bank_confirmed_amount<>400 then
    raise exception 'Částečná úhrada nebyla správně propsána: %',row_to_json(v_row);
  end if;

  insert into public.finance_bank_transactions(
    provider,account_id,external_id,booked_on,amount,currency,counterparty_name,variable_symbol,raw_payload
  ) values (
    'test','test-v41','balance-'||v_document_id,current_date,600,'CZK','TEST payer','9912345678','{}'::jsonb
  ) returning id into v_tx2;

  v_result:=public.finance_reconcile_incoming_sales_v1(null);
  select * into v_row from public.sales_documents where id=v_document_id;
  if v_row.status<>'paid' or v_row.bank_confirmed_amount<>1000 or v_row.paid_at is null then
    raise exception 'Doplatek nebyl správně propsán: %',row_to_json(v_row);
  end if;
  if not exists(
    select 1 from public.finance_payment_matches
    where sales_document_id=v_document_id and bank_transaction_id in (v_tx1,v_tx2) and status='confirmed'
    group by sales_document_id having count(*)=2
  ) then raise exception 'Chybí auditní párování obou příchozích plateb.'; end if;
end $$;

rollback;
