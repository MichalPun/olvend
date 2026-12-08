begin;

alter table public.finance_received_invoices
  drop constraint if exists finance_received_invoices_payment_evidence_check;

alter table public.finance_received_invoices
  add constraint finance_received_invoices_payment_evidence_check
  check (payment_evidence = any (array['money_s3','bank','cash','offset','advance','manual','mixed','unknown']));

comment on column public.finance_received_invoices.payment_evidence is
  'Původ důkazu úhrady; advance znamená úplné nebo částečné vypořádání dříve uhrazenou zálohou.';

commit;
