do $$
declare
  v_result jsonb;
  v_reference constant text := 'repair-mobile-stock-698-20261130';
begin
  if not exists (
    select 1
    from public.stock_movements_v13
    where reference_type = 'duplicate_mobile_repair'
      and reference_id = v_reference
  ) then
    select public.apply_stock_movements_v13(
      jsonb_agg(jsonb_build_object(
        'product_id', movement.product_id,
        'batch_id', movement.batch_id,
        'from_stock_location_id', movement.to_stock_location_id,
        'to_stock_location_id', movement.from_stock_location_id,
        'movement_type', 'return',
        'quantity_base_units', movement.quantity_base_units,
        'reference_type', 'duplicate_mobile_repair',
        'reference_id', v_reference,
        'note', 'Vrácení omylem podruhé potvrzené ranní nakládky #698'
      ))
    )
    into v_result
    from public.stock_movements_v13 movement
    where movement.reference_type = 'mobile_stock_request'
      and movement.reference_id = 'mobile-stock:698';

    if coalesce((v_result->>'inserted')::integer, 0) <> 3 then
      raise exception 'Oprava dokladu #698 nevytvořila očekávané 3 vratné pohyby: %', v_result;
    end if;
  end if;

  update public.mobile_stock_requests
  set status = 'cancelled',
      note = concat_ws(' · ', nullif(note, ''), 'Zrušeno 30. 11. 2026: omylem podruhé potvrzená ranní nakládka; zásoba vrácena referencí ' || v_reference)
  where id = 698
    and status <> 'cancelled';
end $$;
