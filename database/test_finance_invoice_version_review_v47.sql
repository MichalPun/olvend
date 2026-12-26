-- Run against an isolated database after finance_invoice_version_review_v47.sql.
begin;
set local request.jwt.claim.role = 'service_role';

do $$
declare
  v_old bigint;
  v_new bigint;
  v_keep bigint;
  v_other_year bigint;
  v_advance bigint;
  v_other_supplier bigint;
  v_batch bigint;
  v_expense bigint;
  v_result jsonb;
  v_queue bigint;
  v_number text:='99126'||txid_current()::text;
  v_supplier text:='OLVEND test verzí '||txid_current()::text;
begin
  insert into public.finance_received_invoices(internal_number,source_external_id,supplier_name,document_number,issue_date,total_amount,net_amount,vat_amount,
    operational_remaining_amount,status,payment_status,accounting_status,processing_state)
  values ('TEST-OLD-'||v_number,'old-'||v_number,v_supplier,v_number,'2026-12-17',4952.40,4092.91,859.49,4952,'handoff_ready','unpaid','prepared','accountant_ready')
  returning id into v_old;
  if not exists(select 1 from public.finance_payment_candidates_v1 where target_type='invoice' and target_id=v_old) then
    raise exception 'Původní verze musí být před doručením další verze samostatně k dispozici.';
  end if;

  insert into public.finance_payment_batches(batch_number,debtor_account,status)
    values ('TEST-'||v_number,'0000000000/0000','ready') returning id into v_batch;
  insert into public.finance_payment_batch_items(batch_id,invoice_id,amount,status) values(v_batch,v_old,4952,'prepared');
  insert into public.budget_expense_entries(expense_date,category_key,amount,description,vat_mode,source)
    values('2026-12-17','vehicle_service',4092.91,'Test původní verze','without_vat','import') returning id into v_expense;
  insert into public.finance_document_links_v2(invoice_id,link_type,link_id) values(v_old,'budget_entry',v_expense::text);
  insert into public.finance_ai_actions_v2(invoice_id,action_type,title,idempotency_key,status,result)
    values(v_old,'record_cost','Testovací náklad','test:'||v_number,'completed',jsonb_build_object('budget_expense_id',v_expense));

  insert into public.finance_document_intake_queue(file_name,sha256,storage_path,status)
    values(v_number||'.pdf',lpad(v_number,64,'0'),'tests/'||v_number||'.pdf','queued') returning id into v_queue;
  insert into public.finance_received_invoices(internal_number,source_external_id,supplier_name,document_number,issue_date,total_amount,net_amount,vat_amount,
    operational_remaining_amount,status,payment_status,accounting_status,source_queue_id)
  values ('TEST-NEW-'||v_number,'new-'||v_number,v_supplier,'P01 '||v_number,'2026-12-17',6275.40,5186.30,1089.10,6275,
    'handoff_ready','unpaid','prepared',v_queue)
  returning id into v_new;

  if not public.finance_invoice_version_blocked_v1(v_old) or not public.finance_invoice_version_blocked_v1(v_new)
     or exists(select 1 from public.finance_payment_candidates_v1 where target_type='invoice' and target_id in (v_old,v_new)) then
    raise exception 'Obě verze musí být blokované a zmizet z platebních kandidátů.';
  end if;
  begin
    insert into public.finance_payment_batch_items(batch_id,invoice_id,amount,status) values(v_batch,v_new,6275,'prepared');
    raise exception using message='Přímé vložení druhé verze prošlo.',errcode='P0002';
  exception when raise_exception then
    if sqlerrm not like 'Fakturu s nevyřešenou verzí%' then raise; end if;
  end;
  begin
    perform public.finance_get_payment_batch_export_v1(v_batch);
    raise exception using message='Export dřívějšího příkazu prošel.',errcode='P0002';
  exception when raise_exception then
    if sqlerrm not like 'Platební příkaz obsahuje fakturu s nevyřešenou verzí%' then raise; end if;
  end;
  begin
    update public.finance_payment_batches set exported_at=now() where id=v_batch;
    raise exception using message='Záznam exportu dřívějšího příkazu prošel.',errcode='P0002';
  exception when raise_exception then
    if sqlerrm not like 'Platební příkaz obsahuje fakturu s nevyřešenou verzí%' then raise; end if;
  end;
  begin
    perform public.finance_resolve_invoice_version_v1(v_new,v_new,'Potvrzení od dodavatele.');
    raise exception using message='Nahrazení dokladu vloženého v příkazu prošlo.',errcode='P0002';
  exception when raise_exception then
    if sqlerrm not like 'Verze % už má úhradu,%' then raise; end if;
  end;

  update public.finance_payment_batch_items set status='cancelled' where batch_id=v_batch;
  v_result:=public.finance_resolve_invoice_version_v1(v_new,v_new,'Potvrzení od dodavatele.');
  v_keep:=(v_result->>'invoice_id')::bigint;
  if v_keep is distinct from v_new or (v_result->>'queue_id')::bigint is distinct from v_queue
    or not exists(select 1 from public.finance_received_invoices where id=v_old and payment_status='cancelled' and duplicate_of_invoice_id=v_new)
    or not exists(select 1 from public.budget_expense_entries where description='Vyrovnání nahrazené verze TEST-OLD-'||v_number and amount=-4092.91)
    or not public.finance_invoice_version_blocked_v1(v_new) then
    raise exception 'Potvrzení nové verze musí vyřadit starou a počkat na dokončení vytěžení.';
  end if;

  update public.finance_received_invoices set version_review_refresh_pending=false where id=v_new;
  if not exists(select 1 from public.finance_payment_candidates_v1 where target_type='invoice' and target_id=v_new and available_amount=6275)
    or exists(select 1 from public.finance_payment_candidates_v1 where target_type='invoice' and target_id=v_old) then
    raise exception 'Po dokončení vytěžení musí být k úhradě jen 6 275 Kč.';
  end if;

  insert into public.finance_received_invoices(internal_number,source_external_id,supplier_name,document_number,issue_date,total_amount,net_amount)
    values ('TEST-YEAR-'||v_number,'year-'||v_number,v_supplier,v_number,'2027-01-03',100,100) returning id into v_other_year;
  insert into public.finance_received_invoices(internal_number,source_external_id,supplier_name,document_number,document_type,issue_date,total_amount,net_amount)
    values ('TEST-ADV-'||v_number,'advance-'||v_number,v_supplier,v_number,'advance_invoice','2026-12-17',100,100) returning id into v_advance;
  insert into public.finance_received_invoices(internal_number,source_external_id,supplier_name,document_number,issue_date,total_amount,net_amount)
    values ('TEST-SUP-'||v_number,'supplier-'||v_number,v_supplier||' druhý',v_number,'2026-12-17',100,100) returning id into v_other_supplier;
  if public.finance_invoice_version_blocked_v1(v_other_year) or public.finance_invoice_version_blocked_v1(v_advance)
     or public.finance_invoice_version_blocked_v1(v_other_supplier) or public.finance_invoice_version_blocked_v1(v_new) then
    raise exception 'Jiný rok, druh dokladu nebo dodavatel nesmí blokovat původní fakturu.';
  end if;
end;
$$;
rollback;
