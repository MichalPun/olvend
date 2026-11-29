begin;
select set_config('request.jwt.claim.role','service_role',true);

do $$
declare
  v_queue bigint;
  v_instruction bigint;
  v_item bigint;
  v_result jsonb;
  v_liability bigint;
  v_tx bigint;
  v_batch_count bigint;
begin
  select count(*) into v_batch_count from public.finance_payment_batches;
  insert into public.finance_document_intake_queue(
    source_kind,file_name,mime_type,size_bytes,sha256,storage_path,status,document_kind
  ) values(
    'api','TEST-mzdy.pdf','application/pdf',100,repeat('a',64),'tests/finance-v25-mzdy.pdf','instruction_created','payment_instruction'
  ) returning id into v_queue;

  insert into public.finance_payment_instructions_v3(
    queue_id,instruction_number,instruction_type,title,currency,total_amount,status,confidence
  ) values(v_queue,'TEST-ZU-'||v_queue,'payroll','Testovací mzdy','CZK',32000,'needs_review',99)
  returning id into v_instruction;

  insert into public.finance_payment_instruction_items_v3(
    instruction_id,line_number,liability_type,payee_name,employee_name,bank_account,bank_code,
    variable_symbol,due_date,amount,currency,confidence
  ) values(v_instruction,1,'wage_net','Jan Test','Jan Test','123456789','0100','123','2026-11-30',32000,'CZK',99)
  returning id into v_item;

  select public.finance_materialize_payment_instruction_v1(v_instruction,false,'Automatický databázový test') into v_result;
  if v_result->>'payment_order_created'<>'false' then raise exception 'Podklad nesmí vytvořit platební příkaz.'; end if;
  select liability_id into v_liability from public.finance_payment_instruction_items_v3 where id=v_item;
  if v_liability is null then raise exception 'Nebyl vytvořen závazek.'; end if;
  if (select privacy_level from public.finance_liabilities where id=v_liability)<>'payroll' then raise exception 'Mzda nemá payroll ochranu.'; end if;
  if (select count(*) from public.finance_payment_batches)<>v_batch_count then raise exception 'Vznikl nečekaný platební příkaz.'; end if;

  insert into public.finance_bank_transactions(
    provider,account_id,external_id,booked_on,amount,currency,counterparty_name,counterparty_account,counterparty_bank_code,variable_symbol,message,raw_payload
  ) values('test','TEST-ACCOUNT','finance-v25-bank','2026-11-29',-125.50,'CZK','Test banka','123456789','0100',null,'Měsíční poplatek','{}')
  returning id into v_tx;

  perform public.finance_resolve_bank_transaction_v2(v_tx,'bank_fee','Měsíční poplatek banky');
  if (select workflow_state from public.finance_bank_transaction_overview_v2 where id=v_tx)<>'resolved' then raise exception 'Pohyb nebyl vyřešen.'; end if;
  perform public.finance_reopen_bank_transaction_v1(v_tx);
  if (select workflow_state from public.finance_bank_transaction_overview_v2 where id=v_tx)<>'review' then raise exception 'Pohyb se nevrátil do kontroly.'; end if;
  select public.finance_create_liability_from_bank_v1(v_tx,'Úroky a poplatky','Měsíční poplatek banky') into v_result;
  if (select workflow_state from public.finance_bank_transaction_overview_v2 where id=v_tx)<>'matched' then raise exception 'Nový závazek nebyl spárován.'; end if;
end;
$$;

rollback;
