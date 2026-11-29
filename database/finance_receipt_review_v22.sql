-- Safe correction of a prepared AI stock receipt before any stock movement exists.

create or replace function public.finance_correct_invoice_receipt_line_v1(
  p_line_id bigint,
  p_product_id bigint,
  p_base_units_per_invoice_unit numeric,
  p_stock_location_id bigint,
  p_remember boolean default true,
  p_note text default null
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_line public.finance_invoice_lines_v2;
  v_invoice public.finance_received_invoices;
  v_action public.finance_ai_actions_v2;
  v_product public.products;
  v_location public.stock_locations;
  v_supplier_id bigint;
  v_mapping_id bigint;
  v_state text;
begin
  if not public.finance_operational_manage_v2() then
    raise exception 'Přístup odepřen.' using errcode='42501';
  end if;
  if coalesce(p_base_units_per_invoice_unit,0)<=0 then
    raise exception 'Počet kusů v jednom fakturačním balení musí být větší než nula.';
  end if;

  select * into v_line from public.finance_invoice_lines_v2 where id=p_line_id for update;
  if v_line.id is null then raise exception 'Položka faktury neexistuje.'; end if;
  select * into v_invoice from public.finance_received_invoices where id=v_line.invoice_id for update;
  if v_invoice.purchase_order_id is not null or v_invoice.stock_receipt_status in ('ordered','received') then
    raise exception 'Skladový příjem už byl vytvořen a položku nelze tímto způsobem změnit.';
  end if;
  select * into v_action from public.finance_ai_actions_v2
  where invoice_id=v_invoice.id and action_type='stock_receipt' and status<>'completed'
  order by id desc limit 1 for update;
  if v_action.id is null then raise exception 'Doklad nemá rozpracovaný skladový příjem.'; end if;
  select * into v_product from public.products where id=p_product_id and active=true;
  if v_product.id is null then raise exception 'Vybraná skladová karta není aktivní.'; end if;
  select * into v_location from public.stock_locations where id=p_stock_location_id and active=true;
  if v_location.id is null then raise exception 'Vybraný sklad není aktivní.'; end if;

  update public.finance_invoice_lines_v2 l set
    product_id=v_product.id,
    target_stock_location_id=v_location.id,
    base_units_per_invoice_unit=p_base_units_per_invoice_unit,
    confidence=100,
    warnings=coalesce((select jsonb_agg(w) from jsonb_array_elements_text(coalesce(l.warnings,'[]'::jsonb)) w
      where w !~* 'Položka není spárovaná se skladovou kartou'),'[]'::jsonb),
    updated_at=now()
  where l.id=v_line.id
  returning * into v_line;

  select ps.id into v_supplier_id from public.purchase_suppliers ps
  where (v_invoice.supplier_company_id is not null and ps.company_id=v_invoice.supplier_company_id)
     or public.olvend_contact_norm(ps.name)=public.olvend_contact_norm(v_invoice.supplier_name)
  order by case when ps.company_id=v_invoice.supplier_company_id then 0 else 1 end limit 1;

  if p_remember and v_supplier_id is not null and coalesce(v_line.supplier_item_code,v_line.ean) is not null then
    insert into public.supplier_product_mappings(
      supplier_id,product_id,supplier_item_code,ean,supplier_item_name,invoice_unit_code,
      base_units_per_invoice_unit,last_unit_price,last_seen_at,active
    ) values(
      v_supplier_id,v_product.id,coalesce(v_line.supplier_item_code,'EAN:'||v_line.ean),v_line.ean,
      v_line.description,v_line.unit_code,v_line.base_units_per_invoice_unit,v_line.unit_price_net,now(),true
    ) on conflict(supplier_id,supplier_item_code) do update set
      product_id=excluded.product_id,ean=excluded.ean,supplier_item_name=excluded.supplier_item_name,
      invoice_unit_code=excluded.invoice_unit_code,base_units_per_invoice_unit=excluded.base_units_per_invoice_unit,
      last_unit_price=excluded.last_unit_price,last_seen_at=now(),active=true
    returning id into v_mapping_id;
    update public.finance_invoice_lines_v2 set supplier_mapping_id=v_mapping_id,updated_at=now() where id=v_line.id;
  end if;

  update public.finance_ai_actions_v2 a set
    payload=jsonb_set(
      jsonb_set(
        jsonb_set(a.payload,'{stock_location_id}',to_jsonb(v_location.id),true),
        '{warehouse_id}',to_jsonb(v_location.warehouse_id),true
      ),
      '{lines}',
      coalesce((select jsonb_agg(jsonb_build_object(
        'line_id',l.id,'line_number',l.line_number,'product_id',l.product_id,
        'stock_location_id',coalesce(l.target_stock_location_id,v_location.id),
        'quantity_base_units',l.quantity*l.base_units_per_invoice_unit,
        'unit_cost',case when l.unit_price_net is null then null else l.unit_price_net/l.base_units_per_invoice_unit end,
        'lot_code',l.lot_code,'best_before_date',l.best_before_date,'use_by_date',l.use_by_date
      ) order by l.line_number) from public.finance_invoice_lines_v2 l where l.invoice_id=v_invoice.id),'[]'::jsonb),true
    ),
    status=case when exists(select 1 from public.finance_invoice_lines_v2 l
      where l.invoice_id=v_invoice.id and (l.product_id is null or coalesce(l.target_stock_location_id,v_location.id) is null))
      then 'waiting_input' else 'waiting_delivery' end,
    error_message=null,updated_at=now()
  where a.id=v_action.id;

  insert into public.finance_invoice_events(invoice_id,event_type,note,metadata,actor_user_id)
  values(v_invoice.id,'stock_receipt_line_corrected',coalesce(nullif(trim(p_note),''),'Ruční oprava skladového příjmu před potvrzením.'),
    jsonb_build_object('line_id',v_line.id,'product_id',v_product.id,'product_name',v_product.name,
      'base_units_per_invoice_unit',p_base_units_per_invoice_unit,'stock_location_id',v_location.id,
      'remembered',p_remember,'supplier_mapping_id',v_mapping_id),auth.uid());

  v_state:=public.finance_recalculate_state_v2(v_invoice.id);
  return jsonb_build_object('ok',true,'invoice_id',v_invoice.id,'line_id',v_line.id,
    'product_id',v_product.id,'product_name',v_product.name,'stock_location_id',v_location.id,
    'stock_location_name',v_location.name,'base_units_per_invoice_unit',p_base_units_per_invoice_unit,
    'quantity_base_units',v_line.quantity*p_base_units_per_invoice_unit,'processing_state',v_state);
end;
$$;

revoke all on function public.finance_correct_invoice_receipt_line_v1(bigint,bigint,numeric,bigint,boolean,text) from public,anon;
grant execute on function public.finance_correct_invoice_receipt_line_v1(bigint,bigint,numeric,bigint,boolean,text) to authenticated,service_role;

