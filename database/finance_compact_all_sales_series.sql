begin;

create or replace function public.finance_check_issued_invoice_series_v1()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_series text := substring(new.note from '^\[rada:([^]]+)\]');
begin
  if new.document_type in ('invoice', 'advance_invoice', 'credit_note', 'cash_receipt')
    and new.issued_at >= timestamptz '2027-01-01 00:00:00+01:00'
    and v_series is not null
    and v_series !~ (
      '^[A-Z]+' || to_char(new.issued_at at time zone 'Europe/Prague', 'YY') || '[0-9]{4}$'
    )
  then
    raise exception 'Vydané doklady od roku 2027 mají číslo s rokem a čtyřmi pořadovými číslicemi bez pomlčky. Obnovte stránku a uložte doklad znovu.';
  end if;
  return new;
end;
$$;

commit;
