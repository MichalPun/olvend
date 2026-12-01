begin;

alter table public.finance_document_intake_queue
  drop constraint if exists finance_document_intake_queue_document_kind_check;
alter table public.finance_document_intake_queue
  add constraint finance_document_intake_queue_document_kind_check
  check(document_kind in ('unknown','invoice','payment_instruction','bank_statement','card_settlement','supporting_attachment','non_financial'));

-- Podpisy, loga, reklamní bannery a e-mailové hlavičky nejsou výjimky,
-- které by měl člověk ručně zpracovávat. Originál zůstává uložený.
update public.finance_document_intake_queue set
  document_kind='non_financial',status='ignored',processed_at=now(),error_message=null,
  extracted_payload=coalesce(extracted_payload,'{}'::jsonb)||jsonb_build_object(
    'disposition','automatic_ignore','routing_fix','finance_intake_noise_routing_v38','routed_at',now()
  )
where invoice_id is null and status='needs_review' and sha256 in (
  'db1f2d81fc12f0ff5bdd069337bb63eba13beaa40662c2e03cd895461553e8a1',
  '0c1c132efd54d738c6e06e1c767043937d866dc92067dc8d2c495617261d821d',
  'b1a9e82f98e71f4c7d6cdd3cd997b771cbe0b12b9cfa04f83127191e5d9ef183',
  '68de94cf3c5ddc958022989259515addcf57296b3cce2e346db311bdff2eda64',
  '342a547494d0bd8a8d37df575e7f16339d39b9806c80b0cae586bb09da904d7b'
);

do $$
declare v_queue public.finance_document_intake_queue%rowtype; v_invoice_id bigint;
begin
  select * into v_queue from public.finance_document_intake_queue
  where sha256='464f36b6545f70a438e1b3372d3d2790ba0f2d8601e7958e539f916c19cb5803'
  for update;
  if v_queue.id is not null and v_queue.invoice_id is null and v_queue.status='needs_review' then
    select id into v_invoice_id from public.finance_received_invoices
    where document_number='1102621640' order by id desc limit 1;
    if v_invoice_id is null then raise exception 'Cílová faktura 1102621640 nebyla nalezena.'; end if;
    insert into public.finance_invoice_attachments(
      invoice_id,kind,storage_bucket,storage_path,file_name,mime_type,size_bytes,sha256,immutable
    ) values (
      v_invoice_id,'supporting','finance-private',v_queue.storage_path,v_queue.file_name,
      v_queue.mime_type,v_queue.size_bytes,v_queue.sha256,true
    ) on conflict(invoice_id,sha256) do nothing;
    update public.finance_document_intake_queue set
      document_kind='supporting_attachment',status='invoice_created',invoice_id=v_invoice_id,
      processed_at=now(),error_message=null,
      extracted_payload=coalesce(extracted_payload,'{}'::jsonb)||jsonb_build_object(
        'disposition','attached_to_invoice','related_document_number','1102621640',
        'routing_fix','finance_intake_noise_routing_v38','routed_at',now()
      )
    where id=v_queue.id;
    insert into public.finance_invoice_events(invoice_id,event_type,note,metadata)
    values(v_invoice_id,'intake_attachment_assigned','Doplňující příloha byla automaticky přiřazena k existující faktuře.',
      jsonb_build_object('queue_id',v_queue.id,'file_name',v_queue.file_name,'match_method','document_number'));
  end if;
end;
$$;

notify pgrst,'reload schema';
commit;
