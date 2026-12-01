begin;
select set_config('request.jwt.claim.role','service_role',true);

do $$
declare
  v_invoice bigint;
  v_payload jsonb;
  v_result jsonb;
  v_candidate record;
  v_index integer;
begin
  insert into public.finance_received_invoices(
    source_provider,source_external_id,supplier_name,document_number,issue_date,due_date,
    currency,net_amount,vat_amount,total_amount,bank_account,bank_code,variable_symbol,
    status,payment_status,operational_remaining_amount
  ) values (
    'api','finance-v40-nonlocking','Test více příkazů','TEST-V40',current_date,current_date+7,
    'CZK',1000,0,1000,'123456789','0100','404040','ready_for_payment','unpaid',1000
  ) returning id into v_invoice;

  v_payload:=jsonb_build_array(jsonb_build_object(
    'target_type','invoice','target_id',v_invoice,'amount',1000,
    'bank_account','123456789/0100','bank_code','0100','payee_name','Test více příkazů',
    'execution_date',current_date+1,'variable_symbol','404040','constant_symbol','',
    'specific_symbol','','message','Test bez zámku'
  ));

  for v_index in 1..3 loop
    select public.finance_create_payment_batch_v2(v_payload,'6544188002/5500','Test bez zámku '||v_index)
      into v_result;
  end loop;

  select * into v_candidate from public.finance_payment_candidates_v1
  where target_type='invoice' and target_id=v_invoice;

  if v_candidate.available_amount<>1000 then
    raise exception 'Příkazy nesmějí snižovat dostupnou částku; výsledek %.',v_candidate.available_amount;
  end if;
  if v_candidate.active_order_count<>3 or v_candidate.active_ordered_amount<>3000 then
    raise exception 'Tři příkazy se musí pouze zobrazit jako upozornění; count %, amount %.',
      v_candidate.active_order_count,v_candidate.active_ordered_amount;
  end if;
  if (select payment_status from public.finance_received_invoices where id=v_invoice)<>'unpaid' then
    raise exception 'Vytvoření příkazu nesmí změnit stav úhrady.';
  end if;
  if (select status from public.finance_received_invoices where id=v_invoice)='in_payment_batch' then
    raise exception 'Vytvoření příkazu nesmí fakturu zamknout.';
  end if;
end;
$$;

rollback;
