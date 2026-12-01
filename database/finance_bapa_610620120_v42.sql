begin;

do $$
declare
  v_invoice_id bigint;
  v_internal_number text;
begin
  -- Starší dodávka byla fyzicky přijata původním způsobem. Fakturu evidujeme
  -- a předáváme účetní, ale nevytváříme druhý skladový příjem.
  insert into public.finance_received_invoices(
    source_provider,source_external_id,source_received_at,source_payload,
    supplier_name,supplier_company_id,supplier_tax_id,document_number,document_type,
    issue_date,taxable_date,due_date,currency,exchange_rate,net_amount,vat_amount,total_amount,
    bank_account,bank_code,iban,variable_symbol,constant_symbol,payment_message,
    category,category_key,cost_center,extraction_confidence,extraction_warnings,
    status,payment_status,handoff_status,approved_at,accountant_note,note,
    accounting_status,payment_evidence,operational_remaining_amount,bank_confirmed_amount,
    document_class,stock_receipt_status,processing_state,operational_summary,
    requires_physical_receipt,ai_model,ai_last_run_at,accountant_queue_at,updated_at
  ) values (
    'manual','manual:bapa:610620120:612ba663',now(),
    jsonb_build_object(
      'file_name','FV610620120.pdf','sha256','612ba663afa54ec2c9bc6ff6d34a8006a21bd94ef8423e3620a6caa3562513f2',
      'import','Ruční ověřené zaevidování','location','Blučina 627',
      'stock_note','Zboží bylo přijato původním způsobem; nový skladový příjem se nevytváří.'
    ),
    'BAPA s.r.o.','25996924','CZ25996924','610620120','invoice',
    date '2026-10-31',date '2026-10-31',date '2026-11-10','CZK',1,36747.06,4409.63,41156.69,
    '1000562200','3500','CZ61350000000100562200','610620120','0008','Faktura 610620120',
    'Suroviny','ingredients','Blučina 627',100,'[]'::jsonb,
    'handoff_ready','unpaid','ready',now(),
    'Historická dodávka pro Blučinu; účetní doklad je připraven, bez nového skladového příjmu.',
    'Originál dodán uživatelem 1. 12. 2026. Zboží již bylo naskladněno původním postupem.',
    'prepared','unknown',41156.69,0,
    'invoice','not_applicable','accountant_ready',
    'Dodávka baget a sendvičů pro Blučinu. Fyzické přijetí již proběhlo původním způsobem.',
    false,'manual_verified',now(),now(),now()
  )
  on conflict(source_provider,source_external_id) do update set
    source_payload=excluded.source_payload,supplier_name=excluded.supplier_name,
    supplier_company_id=excluded.supplier_company_id,supplier_tax_id=excluded.supplier_tax_id,
    document_number=excluded.document_number,issue_date=excluded.issue_date,
    taxable_date=excluded.taxable_date,due_date=excluded.due_date,
    net_amount=excluded.net_amount,vat_amount=excluded.vat_amount,total_amount=excluded.total_amount,
    bank_account=excluded.bank_account,bank_code=excluded.bank_code,iban=excluded.iban,
    variable_symbol=excluded.variable_symbol,constant_symbol=excluded.constant_symbol,
    category=excluded.category,category_key=excluded.category_key,cost_center=excluded.cost_center,
    status='handoff_ready',handoff_status='ready',accounting_status='prepared',
    processing_state='accountant_ready',accountant_queue_at=coalesce(finance_received_invoices.accountant_queue_at,now()),
    document_class='invoice',stock_receipt_status='not_applicable',requires_physical_receipt=false,
    operational_summary=excluded.operational_summary,accountant_note=excluded.accountant_note,
    note=excluded.note,updated_at=now()
  returning id,internal_number into v_invoice_id,v_internal_number;

  insert into public.finance_invoice_attachments(
    invoice_id,kind,storage_bucket,storage_path,file_name,mime_type,size_bytes,sha256,immutable
  ) values (
    v_invoice_id,'original','finance-private',
    'manual/2026/12/612ba663afa54ec2c9bc6ff6d34a8006a21bd94ef8423e3620a6caa3562513f2/FV610620120.pdf',
    'FV610620120.pdf','application/pdf',19824,
    '612ba663afa54ec2c9bc6ff6d34a8006a21bd94ef8423e3620a6caa3562513f2',true
  ) on conflict(invoice_id,sha256) do update set
    storage_bucket=excluded.storage_bucket,storage_path=excluded.storage_path,
    file_name=excluded.file_name,mime_type=excluded.mime_type,size_bytes=excluded.size_bytes;

  insert into public.finance_invoice_allocations(
    invoice_id,line_number,description,category,cost_center,vat_rate,net_amount,vat_amount,total_amount
  ) values
    (v_invoice_id,1,'401 00625 chicken strips · 153 ks','Suroviny','Blučina 627',12,5186.70,622.40,5809.10),
    (v_invoice_id,2,'403 00001 SN mlska · 325 ks','Suroviny','Blučina 627',12,7767.50,932.10,8699.60),
    (v_invoice_id,3,'403 00002 SN pořízek · 330 ks','Suroviny','Blučina 627',12,9372.00,1124.64,10496.64),
    (v_invoice_id,4,'403 00014 SN hamka · 125 ks','Suroviny','Blučina 627',12,3412.50,409.50,3822.00),
    (v_invoice_id,5,'403 00017 SN debrecín · 323 ks','Suroviny','Blučina 627',12,8394.77,1007.37,9402.14),
    (v_invoice_id,6,'403 00036 SN svačinka · 125 ks','Suroviny','Blučina 627',12,3362.50,403.50,3766.00),
    (v_invoice_id,7,'451 00625 chicken strips (vráceno) · -2 ks','Suroviny','Blučina 627',12,-67.80,-8.14,-75.94),
    (v_invoice_id,8,'453 00001 SN mlska (vráceno) · -4 ks','Suroviny','Blučina 627',12,-95.60,-11.47,-107.07),
    (v_invoice_id,9,'453 00002 SN pořízek (vráceno) · -1 ks','Suroviny','Blučina 627',12,-28.40,-3.41,-31.81),
    (v_invoice_id,10,'453 00014 SN hamka (vráceno) · -1 ks','Suroviny','Blučina 627',12,-27.30,-3.28,-30.58),
    (v_invoice_id,11,'453 00017 SN debrecín (vráceno) · -9 ks','Suroviny','Blučina 627',12,-233.91,-28.07,-261.98),
    (v_invoice_id,12,'453 00036 SN svačinka (vráceno) · -11 ks','Suroviny','Blučina 627',12,-295.90,-35.51,-331.41)
  on conflict(invoice_id,line_number) do update set
    description=excluded.description,category=excluded.category,cost_center=excluded.cost_center,
    vat_rate=excluded.vat_rate,net_amount=excluded.net_amount,vat_amount=excluded.vat_amount,total_amount=excluded.total_amount;

  -- Vytvoří/obnoví skutečný řádek fronty portálu účetní a zkontroluje,
  -- že je připojen originál a nezůstala žádná provozní akce.
  perform public.finance_recalculate_state_v2(v_invoice_id);

  insert into public.finance_invoice_events(invoice_id,event_type,note,metadata)
  select v_invoice_id,'manual_verified_accountant_ready',
    'Faktura BAPA 610620120 byla ověřena podle originálního PDF a připravena účetní. Bez nového skladového příjmu.',
    jsonb_build_object('internal_number',v_internal_number,'migration','finance_bapa_610620120_v42')
  where not exists(
    select 1 from public.finance_invoice_events
    where invoice_id=v_invoice_id and metadata->>'migration'='finance_bapa_610620120_v42'
  );
end;
$$;

notify pgrst,'reload schema';
commit;
