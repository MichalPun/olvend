begin;

-- Historické bankovní importy zůstávají v neměnné evidenci, ale nesmí se
-- tvářit jako nová pracovní fronta. Hranici už používá AI třídění banky.
create or replace view public.finance_bank_transaction_overview_v2
with (security_invoker=true) as
select v.*,t.resolution_type,t.resolution_note,t.resolved_at,t.resolved_by,
  case
    when v.match_state in ('matched','income') then v.match_state
    when t.resolution_type='missing_document' then 'waiting_document'
    when t.resolution_type is not null then 'resolved'
    else v.match_state
  end as workflow_state,
  case t.resolution_type
    when 'own_transfer' then 'Vlastní převod'
    when 'bank_fee' then 'Bankovní poplatek'
    when 'card_settlement' then 'Souhrnná karetní platba'
    when 'cash_operation' then 'Hotovostní operace'
    when 'missing_document' then 'Čeká na doklad'
    when 'other' then 'Jiné ruční vyřešení'
    else null end as resolution_label,
  greatest(current_date-v.booked_on,0) as age_days,
  case when t.imported_at>=coalesce(
    (select s.bank_ai_cutover_at from public.finance_ai_settings_v2 s where s.id=true),
    'infinity'::timestamptz
  ) then 'current' else 'history' end as work_queue_scope
from public.finance_bank_transaction_overview_v1 v
join public.finance_bank_transactions t on t.id=v.id;

grant select on public.finance_bank_transaction_overview_v2 to authenticated;
comment on column public.finance_bank_transaction_overview_v2.work_queue_scope is
  'current = nový řízený proces; history = starý import uložený beze změny a skrytý z pracovní fronty.';

notify pgrst,'reload schema';
commit;
