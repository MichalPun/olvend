begin;

-- Ruční oprava řádku už sama znamená odpověď na původní otázku k produktu.
create or replace function public.finance_close_product_question_v1()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $$
begin
  if new.product_id is not null then
    update public.finance_ai_questions_v2
    set status='answered',
        answer=jsonb_build_object('value',new.product_id,'source','receipt_line_correction'),
        answered_at=coalesce(answered_at,now()),
        answered_by=coalesce(answered_by,auth.uid())
    where invoice_id=new.invoice_id
      and line_id=new.id
      and question_key='line_product_'||new.id
      and status='open';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_finance_close_product_question on public.finance_invoice_lines_v2;
create trigger trg_finance_close_product_question
after insert or update of product_id on public.finance_invoice_lines_v2
for each row
execute function public.finance_close_product_question_v1();

-- Před skutečným skladovým pohybem zavře jen prokazatelně zastaralé otázky
-- a zastaví příjem, pokud některý skladový řádek stále nemá kartu nebo sklad.
create or replace function public.finance_guard_stock_receipt_execution_v1()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $$
begin
  if new.action_type<>'stock_receipt' or new.status<>'executing' or old.status='executing' then
    return new;
  end if;

  update public.finance_ai_questions_v2 q
  set status='answered',
      answer=jsonb_build_object('value',l.product_id,'source','existing_invoice_line'),
      answered_at=coalesce(q.answered_at,now()),
      answered_by=coalesce(q.answered_by,auth.uid())
  from public.finance_invoice_lines_v2 l
  where q.invoice_id=new.invoice_id
    and q.line_id=l.id
    and q.question_key='line_product_'||l.id
    and q.status='open'
    and l.product_id is not null;

  if exists(
    select 1
    from public.finance_ai_questions_v2 q
    where q.invoice_id=new.invoice_id and q.status='open' and q.blocking
  ) then
    raise exception 'Skladový příjem nelze dokončit: doklad má nezodpovězené povinné otázky.';
  end if;

  if not exists(select 1 from jsonb_array_elements(coalesce(new.payload->'lines','[]'::jsonb))) then
    raise exception 'Skladový příjem nemá žádné skladové položky.';
  end if;

  if exists(
    select 1
    from jsonb_array_elements(coalesce(new.payload->'lines','[]'::jsonb)) item
    where nullif(item->>'product_id','') is null
       or nullif(coalesce(item->>'stock_location_id',new.payload->>'stock_location_id'),'') is null
       or coalesce(nullif(item->>'quantity_base_units','')::numeric,0)<=0
  ) then
    raise exception 'Skladový příjem nelze dokončit: některá položka nemá skladovou kartu, sklad nebo platné množství.';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_finance_guard_stock_receipt_execution on public.finance_ai_actions_v2;
create trigger trg_finance_guard_stock_receipt_execution
before update of status on public.finance_ai_actions_v2
for each row
execute function public.finance_guard_stock_receipt_execution_v1();

create or replace function public.finance_sync_stock_receipt_status_v1()
returns trigger
language plpgsql
security definer
set search_path=public,pg_temp
as $$
begin
  if new.action_type='stock_receipt' then
    update public.finance_received_invoices
    set stock_receipt_status=case
          when new.status='completed' then 'received'
          when new.status='waiting_delivery' then 'ready'
          when new.status in ('waiting_input','failed') then 'needs_mapping'
          else stock_receipt_status
        end,
        purchase_order_id=case
          when new.status='completed' and nullif(new.result->>'purchase_order_id','') is not null
            then (new.result->>'purchase_order_id')::bigint
          else purchase_order_id
        end,
        received_date=case when new.status='completed' then coalesce(received_date,current_date) else received_date end,
        updated_at=now()
    where id=new.invoice_id;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_finance_sync_stock_receipt_status on public.finance_ai_actions_v2;
create trigger trg_finance_sync_stock_receipt_status
after insert or update of status,result on public.finance_ai_actions_v2
for each row
execute function public.finance_sync_stock_receipt_status_v1();

comment on function public.finance_close_product_question_v1() is
  'Po přiřazení skladové karty automaticky uzavře odpovídající zastaralou AI otázku.';
comment on function public.finance_guard_stock_receipt_execution_v1() is
  'Nedovolí vytvořit skladové pohyby, dokud doklad obsahuje blokující otázku nebo neúplný skladový řádek.';
comment on function public.finance_sync_stock_receipt_status_v1() is
  'Udržuje stav skladového příjmu faktury shodný se skutečnou provozní akcí.';

notify pgrst,'reload schema';
commit;
