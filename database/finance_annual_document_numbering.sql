begin;

create or replace function public.finance_next_money_invoice_number_v1(p_issue_date date default null)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_date date := coalesce(p_issue_date, (now() at time zone 'Europe/Prague')::date);
  v_year text := to_char(v_date, 'YY');
  v_year_start date := date_trunc('year', v_date::timestamp)::date;
  v_next_year_start date := (v_year_start + interval '1 year')::date;
  v_number_pattern text := '^FP' || v_year || '([0-9]+)$';
  v_sequence integer;
begin
  perform pg_advisory_xact_lock(hashtext('finance-money-invoice-' || v_year));

  select coalesce(max(candidate), 0) + 1 into v_sequence
  from (
    select substring(i.internal_number from v_number_pattern)::integer as candidate
    from public.finance_received_invoices i
    where i.internal_number ~ v_number_pattern
    union all
    select substring(i.money_internal_number from v_number_pattern)::integer
    from public.finance_received_invoices i
    where i.money_internal_number ~ v_number_pattern
    union all
    select i.money_series_number
    from public.finance_received_invoices i
    where i.money_series = 'FPrr'
      and i.money_series_number is not null
      and i.issue_date >= v_year_start and i.issue_date < v_next_year_start
      and coalesce(i.money_internal_number, '') !~ '^FP[0-9]{2}[0-9]+$'
  ) as numbers;

  if v_sequence > 9999 then
    raise exception 'Číselná řada FP% je vyčerpaná.', v_year;
  end if;
  return 'FP' || v_year || lpad(v_sequence::text, 4, '0');
end;
$$;

comment on function public.finance_next_money_invoice_number_v1(date) is
  'Přidělí další interní číslo přijaté faktury ve formátu FPYYNNNN v rámci roku vystavení.';

-- When two users save a new document at the same time, only one can claim its number.
create unique index if not exists sales_documents_annual_series_unique
on public.sales_documents (document_type, (substring(note from '^\[rada:([^]]+)\]')))
where issued_at >= timestamptz '2027-01-01 00:00:00+01:00';

commit;
