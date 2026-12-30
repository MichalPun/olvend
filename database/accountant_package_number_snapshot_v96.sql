begin;

create function public.finance_check_accountant_package_numbers_v1()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if new.export_format_version='olvend-money-fp-v1'
    and exists (
      select 1
      from jsonb_array_elements_text(coalesce(new.manifest->'invoice_ids','[]'::jsonb)) as requested(id)
      join public.finance_received_invoices i on i.id=requested.id::bigint
      where (new.manifest->'invoice_numbers'->>requested.id) is distinct from i.internal_number
        and (new.manifest ? 'invoice_numbers' or exists (
          select 1 from public.finance_invoice_events e where e.invoice_id=i.id
            and e.event_type='accountant_evidence_number_changed'
        ))
    )
  then
    raise exception 'Evidenční čísla dokladů se změnila během přípravy. Vytvořte balíček znovu.';
  end if;
  return new;
end;
$$;

revoke all on function public.finance_check_accountant_package_numbers_v1() from public,anon,authenticated;

create trigger finance_accountant_package_number_snapshot
before insert on public.finance_accounting_packages
for each row execute function public.finance_check_accountant_package_numbers_v1();

commit;
