select jsonb_pretty(jsonb_build_object(
  'dkv_invoice',(
    select to_jsonb(x) from (
      select id,internal_number,status,processing_state,handoff_status,accounting_status
      from public.finance_received_invoices where id=665
    ) x
  ),
  'dkv_question',(
    select to_jsonb(x) from (
      select id,status,answer from public.finance_ai_questions_v2 where id=71
    ) x
  ),
  'dkv_action',(
    select to_jsonb(x) from (
      select id,status,result from public.finance_ai_actions_v2 where id=54
    ) x
  ),
  'approval_invoices',(
    select count(*) from public.finance_received_invoices
    where processing_state='approval'
  ),
  'accountant_ready',(
    select count(*) from public.finance_received_invoices
    where processing_state='accountant_ready'
  ),
  'inbox_needs_review',(
    select count(*) from public.finance_document_intake_queue
    where status='needs_review'
  ),
  'bank_review',(
    select count(*) from public.finance_bank_transaction_overview_v2
    where workflow_state='review' and work_queue_scope='current'
  ),
  'bank_waiting_document',(
    select count(*) from public.finance_bank_transaction_overview_v2
    where workflow_state='waiting_document' and work_queue_scope='current'
  )
));
