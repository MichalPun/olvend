begin;

create or replace function public.finance_manual_match_bank_transaction_v1(
  p_bank_transaction_id bigint,
  p_target_kind text,
  p_target_id bigint,
  p_amount numeric,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path=public,pg_temp
as $$
declare
  v_tx public.finance_bank_transactions%rowtype;
  v_tx_available numeric(18,2);
  v_target_available numeric(18,2);
  v_target_currency text;
  v_existing_id bigint;
begin
  if not public.finance_can_manage_v1() then
    raise exception 'Přístup odepřen.' using errcode='42501';
  end if;
  if p_target_kind is null or p_target_kind not in ('invoice','liability') then
    raise exception 'Vyberte fakturu nebo závazek.';
  end if;
  if coalesce(p_amount,0)<=0 or p_amount::text in ('NaN','Infinity','-Infinity') then
    raise exception 'Částka musí být vyšší než nula.';
  end if;

  select * into v_tx
  from public.finance_bank_transactions
  where id=p_bank_transaction_id
  for update;
  if not found then raise exception 'Bankovní pohyb nebyl nalezen.'; end if;
  if v_tx.amount>=0 then raise exception 'Příchozí pohyb nelze přiřadit k přijaté faktuře ani závazku.'; end if;

  select greatest(abs(v_tx.amount)-coalesce(sum(coalesce(m.bank_amount,m.matched_amount)),0),0)
    into v_tx_available
  from public.finance_payment_matches m
  where m.bank_transaction_id=v_tx.id and m.status='confirmed';

  if p_target_kind='invoice' then
    select greatest(coalesce(i.operational_remaining_amount,abs(i.total_amount)-i.bank_confirmed_amount),0),i.currency
      into v_target_available,v_target_currency
    from public.finance_received_invoices i where i.id=p_target_id for update;
    if not found then raise exception 'Faktura nebyla nalezena.'; end if;
  else
    select greatest(l.actual_remaining_amount-l.bank_confirmed_amount,0),l.currency
      into v_target_available,v_target_currency
    from public.finance_liabilities l where l.id=p_target_id for update;
    if not found then raise exception 'Závazek nebyl nalezen.'; end if;
  end if;

  if upper(v_target_currency) is distinct from upper(v_tx.currency) then
    raise exception 'Ruční párování vyžaduje stejnou měnu platby a dokladu.';
  end if;
  if p_amount>v_tx_available+.01 then
    raise exception 'Z pohybu zbývá přiřadit pouze % %.',v_tx_available,v_tx.currency;
  end if;
  if p_amount>v_target_available+.01 then
    raise exception 'Na vybraném dokladu zbývá pouze % %.',v_target_available,v_target_currency;
  end if;

  if p_target_kind='invoice' then
    select id into v_existing_id from public.finance_payment_matches
    where invoice_id=p_target_id and bank_transaction_id=v_tx.id;
    if v_existing_id is not null then
      update public.finance_payment_matches set
        matched_amount=p_amount,match_method='manual',confidence=100,status='confirmed',
        confirmed_at=now(),confirmed_by=auth.uid(),note=nullif(trim(p_note),'')
      where id=v_existing_id and status='rejected';
      if not found then raise exception 'Tento pohyb už je s fakturou spárovaný.'; end if;
    else
      insert into public.finance_payment_matches(
        invoice_id,bank_transaction_id,matched_amount,match_method,confidence,status,
        confirmed_at,confirmed_by,note
      ) values(p_target_id,v_tx.id,p_amount,'manual',100,'confirmed',now(),auth.uid(),nullif(trim(p_note),''));
    end if;
  else
    select id into v_existing_id from public.finance_payment_matches
    where liability_id=p_target_id and bank_transaction_id=v_tx.id;
    if v_existing_id is not null then
      update public.finance_payment_matches set
        matched_amount=p_amount,match_method='manual',confidence=100,status='confirmed',
        confirmed_at=now(),confirmed_by=auth.uid(),note=nullif(trim(p_note),'')
      where id=v_existing_id and status='rejected';
      if not found then raise exception 'Tento pohyb už je se závazkem spárovaný.'; end if;
    else
      insert into public.finance_payment_matches(
        liability_id,bank_transaction_id,matched_amount,match_method,confidence,status,
        confirmed_at,confirmed_by,note
      ) values(p_target_id,v_tx.id,p_amount,'manual',100,'confirmed',now(),auth.uid(),nullif(trim(p_note),''));
    end if;
  end if;

  perform public.finance_refresh_payment_target_v1(p_target_kind,p_target_id);
  return jsonb_build_object(
    'bank_transaction_id',v_tx.id,'target_kind',p_target_kind,'target_id',p_target_id,
    'matched_amount',p_amount,'remaining_amount',greatest(v_tx_available-p_amount,0)
  );
end;
$$;

commit;
