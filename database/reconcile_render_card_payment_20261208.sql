begin;

do $$
declare
  v_tx public.finance_bank_transactions%rowtype;
  v_invoice public.finance_received_invoices%rowtype;
  v_receipt public.finance_received_invoices%rowtype;
begin
  select * into strict v_tx
  from public.finance_bank_transactions
  where id = 1864
    and amount = -22.32
    and currency = 'CZK'
    and message ilike '%RENDER.COM%'
  for update;

  select * into strict v_invoice
  from public.finance_received_invoices
  where id = 644
    and document_number = 'PHP28SUU-0005'
    and total_amount = 1.00
    and currency = 'USD'
  for update;

  select * into strict v_receipt
  from public.finance_received_invoices
  where id = 645
    and document_number = '2166-2635'
    and document_type = 'other'
  for update;

  insert into public.finance_payment_matches(
    invoice_id, bank_transaction_id, matched_amount,
    bank_amount, bank_currency, target_amount, target_currency,
    match_method, confidence, status, confirmed_at, confirmed_by, note
  ) values (
    v_invoice.id, v_tx.id, 1.00,
    22.32, 'CZK', 1.00, 'USD',
    'manual', 100, 'confirmed', now(), null,
    'Jednoznačné spárování faktury Render PHP28SUU-0005 s kartovou platbou 1,00 USD / 22,32 Kč dne 1. 12. 2026.'
  )
  on conflict (invoice_id, bank_transaction_id) where invoice_id is not null
  do update set
    matched_amount = excluded.matched_amount,
    bank_amount = excluded.bank_amount,
    bank_currency = excluded.bank_currency,
    target_amount = excluded.target_amount,
    target_currency = excluded.target_currency,
    match_method = excluded.match_method,
    confidence = excluded.confidence,
    status = excluded.status,
    confirmed_at = excluded.confirmed_at,
    confirmed_by = excluded.confirmed_by,
    note = excluded.note;

  update public.finance_bank_transactions
  set resolution_type = null,
      resolution_note = null,
      resolved_at = null,
      resolved_by = null
  where id = v_tx.id;

  perform public.finance_refresh_payment_target_v1('invoice', v_invoice.id);

  update public.finance_received_invoices
  set duplicate_of_invoice_id = v_invoice.id,
      processing_state = 'cancelled',
      status = 'cancelled',
      payment_status = 'cancelled',
      operational_remaining_amount = 0,
      accountant_note = concat_ws(' · ', nullif(accountant_note, ''),
        'Jde o potvrzení úhrady faktury PHP28SUU-0005, nikoli o samostatnou fakturu.'),
      updated_at = now()
  where id = v_receipt.id;

  update public.finance_document_intake_queue
  set status = 'ignored',
      processed_at = coalesce(processed_at, now()),
      error_message = null
  where id = 115;
end;
$$;

commit;
