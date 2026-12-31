begin;

-- Keep the same sequence even if a document already exists in the dashed format.
drop index if exists public.sales_documents_annual_series_unique;
create unique index sales_documents_annual_series_unique
on public.sales_documents (
  document_type,
  (regexp_replace(substring(note from '^\[rada:([^]]+)\]'), '^([A-Z]+[0-9]{2})-([0-9]+)$', E'\\1\\2'))
)
where issued_at >= timestamptz '2027-01-01 00:00:00+01:00';

create or replace function public.finance_check_issued_invoice_series_v1()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.document_type = 'invoice'
    and new.issued_at >= timestamptz '2027-01-01 00:00:00+01:00'
    and new.note ~ '^\[rada:FV[0-9]{2}-[0-9]+\]'
  then
    raise exception 'Faktury vydané od roku 2027 mají číslo bez pomlčky. Obnovte stránku a uložte doklad znovu.';
  end if;
  return new;
end;
$$;

revoke all on function public.finance_check_issued_invoice_series_v1() from public, anon, authenticated;
drop trigger if exists trg_finance_check_issued_invoice_series on public.sales_documents;
create trigger trg_finance_check_issued_invoice_series
before insert on public.sales_documents
for each row execute function public.finance_check_issued_invoice_series_v1();

commit;
