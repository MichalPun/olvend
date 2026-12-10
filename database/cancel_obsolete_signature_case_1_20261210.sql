-- Jednorázové stažení první verze podpisového a schvalovacího řádu.
-- Dokument byl vrácen k připomínkám; nic se nemaže, auditní stopa zůstává.
begin;

do $$
declare
  v_case public.approval_cases_v71%rowtype;
  v_actor uuid;
  v_reason constant text:='Dokument byl vrácen jednatelům k náhledu a připomínkám; tato verze byla stažena z podpisu a bude nahrazena až po vypořádání připomínek.';
begin
  select * into v_case
  from public.approval_cases_v71
  where id='1b1b3858-2448-4803-9b2b-c0b2927142bf'
    and case_number=1
    and title='Podpisový a schvalovací řád OLMIKA 2026'
  for update;

  if not found then raise exception 'Ocekavany podpisovy spis c. 1 nebyl nalezen.'; end if;
  if v_case.state='cancelled' then return; end if;
  if v_case.state<>'waiting_signature' then
    raise exception 'Spis c. 1 ma neocekavany stav: %.',v_case.state;
  end if;
  v_actor:=v_case.requester_employee_id;

  insert into public.approval_events_v71(
    case_id,step_id,event_type,actor_employee_id,document_sha256,note,metadata
  )
  select
    s.case_id,s.id,'signature_invalidated',v_actor,s.document_sha256_at_action,v_reason,
    jsonb_build_object(
      'previous_status',s.status,
      'acted_by_employee_id',s.acted_by_employee_id,
      'acted_at',s.acted_at,
      'signature_method',s.signature_method,
      'maintenance_action','cancel_obsolete_signature_case_1_20261210'
    )
  from public.approval_steps_v71 s
  where s.case_id=v_case.id and s.status in ('signed','approved');

  update public.approval_steps_v71
  set status='cancelled'
  where case_id=v_case.id and status in ('pending','signed','approved');

  update public.approval_cases_v71
  set state='cancelled',cancelled_at=now(),completed_at=null,updated_at=now(),
      metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object(
        'cancel_reason',v_reason,
        'cancelled_by_employee_id',v_actor,
        'previous_state',v_case.state,
        'maintenance_action','cancel_obsolete_signature_case_1_20261210'
      )
  where id=v_case.id;

  insert into public.approval_events_v71(case_id,event_type,actor_employee_id,note,metadata)
  values(
    v_case.id,'case_cancelled',v_actor,v_reason,
    jsonb_build_object(
      'previous_state',v_case.state,
      'signatures_invalidated',true,
      'maintenance_action','cancel_obsolete_signature_case_1_20261210'
    )
  );
end $$;

commit;

select
  c.case_number,c.title,c.state,c.cancelled_at,
  count(distinct s.id) filter (where s.status='cancelled') as cancelled_steps,
  count(distinct s.id) filter (where s.status='pending') as pending_steps,
  count(distinct e.id) filter (where e.event_type='signature_invalidated') as invalidated_signatures
from public.approval_cases_v71 c
left join public.approval_steps_v71 s on s.case_id=c.id
left join public.approval_events_v71 e on e.case_id=c.id
where c.id='1b1b3858-2448-4803-9b2b-c0b2927142bf'
group by c.id;
