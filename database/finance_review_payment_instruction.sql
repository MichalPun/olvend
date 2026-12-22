begin;

create or replace function public.finance_review_payment_instruction(
  p_instruction_id bigint, p_items jsonb, p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_instruction public.finance_payment_instructions_v3%rowtype;
  v_reviewed integer;
  v_amount numeric;
begin
  if not (public.security_active_employee() and public.finance_can_manage_v1()) then
    raise exception 'Přístup odepřen.' using errcode = '42501';
  end if;

  select * into v_instruction from public.finance_payment_instructions_v3
    where id = p_instruction_id for update;
  if not found then raise exception 'Podklad k úhradě nebyl nalezen.'; end if;
  if v_instruction.status = 'accepted' then
    return jsonb_build_object('status', 'already_accepted', 'created_liabilities', 0, 'payment_order_created', false);
  end if;
  if v_instruction.is_historical or v_instruction.status not in ('needs_review','ready') then
    raise exception 'Podklad již není ke kontrole.';
  end if;

  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Podklad musí obsahovat zkontrolované položky.';
  end if;
  if jsonb_array_length(p_items) = 0 then
    raise exception 'Podklad musí obsahovat zkontrolované položky.';
  end if;

  select count(*) into v_reviewed
  from public.finance_payment_instruction_items_v3 where instruction_id = p_instruction_id;
  if v_reviewed <> jsonb_array_length(p_items) then
    raise exception 'Položky podkladu se změnily. Obnovte přehled a zkontrolujte je znovu.';
  end if;

  with reviewed as (
    select * from jsonb_to_recordset(p_items) as input(
      id bigint, last_seen_at timestamptz, liability_type text, payee_name text, bank_account text,
      bank_code text, iban text, variable_symbol text, due_date date, amount numeric
    )
  )
  update public.finance_payment_instruction_items_v3 item set
    liability_type = reviewed.liability_type,
    payee_name = btrim(reviewed.payee_name),
    bank_account = nullif(btrim(reviewed.bank_account), ''),
    bank_code = nullif(btrim(reviewed.bank_code), ''),
    iban = nullif(btrim(reviewed.iban), ''),
    variable_symbol = nullif(btrim(reviewed.variable_symbol), ''),
    due_date = reviewed.due_date,
    amount = reviewed.amount,
    updated_at = clock_timestamp()
  from reviewed
  where item.instruction_id = p_instruction_id and item.id = reviewed.id
    and item.updated_at = reviewed.last_seen_at and item.liability_id is null
    and nullif(btrim(reviewed.payee_name), '') is not null
    and (nullif(btrim(reviewed.iban), '') is not null
      or (nullif(btrim(reviewed.bank_account), '') is not null and nullif(btrim(reviewed.bank_code), '') is not null))
    and isfinite(reviewed.due_date)
    and reviewed.amount > 0 and reviewed.amount < 10000000000000000;

  get diagnostics v_reviewed = row_count;
  if v_reviewed <> jsonb_array_length(p_items) then
    raise exception 'Položky podkladu nejsou úplné nebo se mezitím změnily. Ověřte údaje a obnovte přehled.';
  end if;

  select sum(amount) into v_amount from public.finance_payment_instruction_items_v3 where instruction_id = p_instruction_id;
  update public.finance_payment_instructions_v3 set total_amount = v_amount where id = p_instruction_id;
  return public.finance_materialize_payment_instruction_v1(p_instruction_id, false, p_note);
end;
$$;

revoke all on function public.finance_review_payment_instruction(bigint,jsonb,text) from public, anon, service_role;
grant execute on function public.finance_review_payment_instruction(bigint,jsonb,text) to authenticated;

notify pgrst, 'reload schema';
commit;
