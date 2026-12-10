-- OLVEND: bezpečné stažení podpisového spisu se zachováním auditní stopy.
begin;

create or replace function public.cancel_signature_case_v71(p_case_id uuid,p_reason text)
returns void
language plpgsql
security definer
set search_path=public
as $$
declare
  v_employee uuid:=public.current_employee_id();
  v_case public.approval_cases_v71%rowtype;
  v_reason text:=nullif(btrim(p_reason),'');
begin
  perform public.security_assert_active_employee();
  if not public.has_manager_access() then
    raise exception 'Spis muze stahnout pouze vedeni.' using errcode='42501';
  end if;
  if v_reason is null then
    raise exception 'Duvod stazeni spisu je povinny.';
  end if;

  select * into v_case
  from public.approval_cases_v71
  where id=p_case_id
  for update;

  if not found then raise exception 'Podpisovy spis nebyl nalezen.'; end if;
  if v_case.state='completed' then
    raise exception 'Dokonceny podpisovy spis nelze stahnout timto postupem.';
  end if;
  if v_case.state='cancelled' then return; end if;

  insert into public.approval_events_v71(
    case_id,step_id,event_type,actor_employee_id,document_sha256,note,metadata
  )
  select
    s.case_id,s.id,'signature_invalidated',v_employee,s.document_sha256_at_action,v_reason,
    jsonb_build_object(
      'previous_status',s.status,
      'acted_by_employee_id',s.acted_by_employee_id,
      'acted_at',s.acted_at,
      'signature_method',s.signature_method
    )
  from public.approval_steps_v71 s
  where s.case_id=p_case_id and s.status in ('signed','approved');

  update public.approval_steps_v71
  set status='cancelled'
  where case_id=p_case_id and status in ('pending','signed','approved');

  update public.approval_cases_v71
  set state='cancelled',cancelled_at=now(),completed_at=null,updated_at=now(),
      metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object(
        'cancel_reason',v_reason,
        'cancelled_by_employee_id',v_employee,
        'previous_state',v_case.state
      )
  where id=p_case_id;

  insert into public.approval_events_v71(case_id,event_type,actor_employee_id,note,metadata)
  values(
    p_case_id,'case_cancelled',v_employee,v_reason,
    jsonb_build_object('previous_state',v_case.state,'signatures_invalidated',true)
  );
end $$;

revoke all on function public.cancel_signature_case_v71(uuid,text) from public,anon;
grant execute on function public.cancel_signature_case_v71(uuid,text) to authenticated;

commit;
