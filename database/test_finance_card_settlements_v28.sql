begin;
select set_config('request.jwt.claim.role','service_role',true);

do $$
declare v_queue bigint;v_tx bigint;v_result jsonb;v_settlement bigint;v_liability bigint;
begin
  insert into public.finance_document_intake_queue(source_kind,file_name,mime_type,size_bytes,sha256,storage_path,status,document_kind)
  values('api','999999999_20990102_CZK.pdf','application/pdf',100,repeat('b',64),'tests/card-v28.pdf','extracting','unknown')
  returning id into v_queue;
  insert into public.finance_bank_transactions(provider,account_id,external_id,booked_on,amount,currency,counterparty_name,message,raw_payload)
  values('test','TEST-CARD','finance-v28-card','2099-01-02',12345.67,'CZK','Global Payments','Karetní zúčtování','{}') returning id into v_tx;
  select public.finance_import_card_settlement_v1(v_queue,jsonb_build_object(
    'provider','global_payments','merchant_id','999999999','settlement_date','2099-01-02','period_from','2099-01-01','period_to','2099-01-01','transaction_from','2099-01-01T00:00:00+01:00','transaction_to','2099-01-01T23:59:59+01:00',
    'payout_reference','TEST-1','bank_account_last4','8002','currency','CZK','transaction_count',10,'gross_amount',12445.67,
    'fee_amount',100,'dcc_income',0,'chargeback_amount',0,'net_amount',12345.67,'confidence',100,'warnings','[]'::jsonb,
    'terminals',jsonb_build_array(jsonb_build_object('terminal_id','TEST-TID','transaction_count',10,'gross_amount',12445.67,'fee_amount',100,'dcc_income',0,'gratuity_amount',0,'net_amount',12345.67))
  )) into v_result;
  v_settlement:=(v_result->>'settlement_id')::bigint;v_liability:=(v_result->>'fee_liability_id')::bigint;
  if (select status from public.finance_card_settlements_v1 where id=v_settlement)<>'matched' then raise exception 'Zúčtování se nespárovalo s bankou.'; end if;
  if (select payment_status from public.finance_liabilities where id=v_liability)<>'paid' then raise exception 'Sražená provize nesmí být otevřený závazek.'; end if;
  if (select actual_remaining_amount from public.finance_liabilities where id=v_liability)<>0 then raise exception 'Provize nesmí čekat k úhradě.'; end if;
  if (select control_state from public.finance_card_settlement_overview_v1 where id=v_settlement)<>'unmapped' then raise exception 'Nepropojený terminál musí být viditelný.'; end if;
  if coalesce((v_result->>'revenue_duplicated')::boolean,true) then raise exception 'Import nesmí duplikovat tržbu.'; end if;
end;
$$;
rollback;
