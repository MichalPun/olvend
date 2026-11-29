begin;
select set_config('request.jwt.claim.role','service_role',true);

do $$
declare
  v_commitment bigint;
  v_obligation bigint;
  v_liability bigint;
  v_result jsonb;
begin
  v_result:=public.finance_save_recurring_commitment_v3(jsonb_build_object(
    'name','TEST v30 nájem','commitment_type','rent','supplier_name','TEST Pronajímatel',
    'category_key','premises','amount',12345.67,'currency','CZK','frequency','monthly','every_n_months',1,
    'starts_on',(current_date+5)::text,'ends_on',(current_date+40)::text,'liability_lead_days',10,
    'requires_document',false,'active',true,
    'payment_details',jsonb_build_object('bank_account','123456789','bank_code','0100','variable_symbol','300001','message','TEST nájem')
  ));
  v_commitment:=(v_result->>'commitment_id')::bigint;
  if v_commitment is null then raise exception 'Pravidelný závazek se nevytvořil.'; end if;

  select id,liability_id into v_obligation,v_liability
  from public.finance_expected_obligations_v2 where commitment_id=v_commitment order by due_date limit 1;
  if v_obligation is null or v_liability is null then raise exception 'Nevznikla očekávaná splatnost a skutečný závazek.'; end if;
  if (select source_provider from public.finance_liabilities where id=v_liability)<>'recurring_commitment' then raise exception 'Závazek nemá správný zdroj.'; end if;
  if (select orderable_remaining_amount from public.finance_liabilities where id=v_liability)<>12345.67 then raise exception 'Částka závazku nesouhlasí.'; end if;
  if (select bank_account||'/'||bank_code from public.finance_liabilities where id=v_liability)<>'123456789/0100' then raise exception 'Platební údaje se nepřenesly.'; end if;
  if exists(select 1 from public.finance_payment_batch_items where liability_id=v_liability) then raise exception 'Automatika nesmí vytvořit platební příkaz.'; end if;

  perform public.finance_materialize_recurring_v2(current_date+60);
  if (select count(*) from public.finance_liabilities where source_provider='recurring_commitment' and source_external_id='expected:'||v_obligation)<>1 then raise exception 'Opakované spuštění vytvořilo duplicitu.'; end if;

  perform public.finance_set_recurring_active_v3(v_commitment,false);
  if (select active from public.finance_recurring_commitments_v2 where id=v_commitment) then raise exception 'Pozastavení se neuložilo.'; end if;
  if (select payment_status from public.finance_liabilities where id=v_liability)<>'cancelled' then raise exception 'Budoucí nezaplacený závazek se při pozastavení nezrušil.'; end if;

  perform public.finance_set_recurring_active_v3(v_commitment,true);
  if (select payment_status from public.finance_liabilities where id=v_liability)<>'unpaid' then raise exception 'Obnovení nevrátilo bezpečný závazek.'; end if;

  perform public.finance_skip_expected_obligation_v3(v_obligation,'TEST přeskočení');
  if (select status from public.finance_expected_obligations_v2 where id=v_obligation)<>'skipped' then raise exception 'Splatnost se nepřeskočila.'; end if;
  if (select payment_status from public.finance_liabilities where id=v_liability)<>'cancelled' then raise exception 'Přeskočení nezrušilo otevřený závazek.'; end if;
end $$;

do $$ begin
  if not exists(select 1 from cron.job where jobname='finance-recurring-daily-v3' and active) then raise exception 'Denní automatika není aktivní.'; end if;
end $$;

rollback;
