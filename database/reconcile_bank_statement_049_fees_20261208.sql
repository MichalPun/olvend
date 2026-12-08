begin;

do $$
declare
  v_count integer;
begin
  select count(*) into v_count
  from public.finance_bank_transactions
  where id in (1850, 1851, 1852)
    and resolution_type is null;

  if v_count <> 3 then
    raise exception 'Očekávány 3 nevyřešené bankovní poplatky, nalezeno %.', v_count;
  end if;
end;
$$;

update public.finance_bank_transactions
set resolution_type = 'bank_fee',
    resolution_note = case id
      when 1850 then 'Poplatek RB směnárna podle bankovního výpisu č. 49.'
      when 1851 then 'Souhrnný bankovní poplatek k účtu 6544188002 podle výpisu č. 49.'
      when 1852 then 'Poplatek Cash Collection podle bankovního výpisu č. 49.'
    end,
    resolved_at = now(),
    resolved_by = null
where id in (1850, 1851, 1852)
  and resolution_type is null;

commit;
