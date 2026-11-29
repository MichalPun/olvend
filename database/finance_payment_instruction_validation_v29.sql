begin;

create or replace function public.finance_validate_payment_instruction_liability_v1()
returns trigger language plpgsql set search_path=public,pg_temp as $$
declare v_item public.finance_payment_instruction_items_v3%rowtype;
begin
  if new.source_provider<>'payment_instruction' then return new; end if;
  select * into v_item from public.finance_payment_instruction_items_v3 where id=new.source_payment_instruction_item_id;
  if not found then raise exception 'Závazek nemá zdrojovou položku podkladu účetní.'; end if;
  if coalesce(trim(v_item.bank_account),'')='' and coalesce(trim(v_item.iban),'')='' then
    raise exception 'U položky podkladu chybí bankovní účet nebo IBAN.';
  end if;
  if v_item.due_date is null then raise exception 'U položky podkladu chybí datum splatnosti.'; end if;
  return new;
end;
$$;

drop trigger if exists finance_validate_payment_instruction_liability_trigger on public.finance_liabilities;
create trigger finance_validate_payment_instruction_liability_trigger
before insert or update of source_payment_instruction_item_id on public.finance_liabilities
for each row execute function public.finance_validate_payment_instruction_liability_v1();

comment on function public.finance_validate_payment_instruction_liability_v1() is
  'Nedovolí převzít podklad účetní do závazků, dokud chybí účet/IBAN nebo splatnost.';
commit;
