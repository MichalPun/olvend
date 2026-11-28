begin;

-- Credit notes are not new expenses.  They reduce an earlier operating cost,
-- so the live budget ledger must accept non-zero negative correction entries.
alter table public.budget_expense_entries
  drop constraint if exists budget_expense_entries_amount_check;

alter table public.budget_expense_entries
  add constraint budget_expense_entries_amount_check check (amount <> 0);

comment on column public.budget_expense_entries.amount is
  'Provozní náklad bez DPH; záporná částka je dobropis nebo vratka snižující dřívější náklad.';

commit;
