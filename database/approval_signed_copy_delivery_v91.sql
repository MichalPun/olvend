begin;

alter table public.signature_email_notifications
  drop constraint if exists signature_email_notifications_source_check,
  add constraint signature_email_notifications_source_check
    check (source in ('approval','payroll','payroll_roles','approval_copy')),
  add column if not exists provider_message_id text;

create view public.approval_signed_copy_details_v91 with (security_invoker=true) as
select distinct c.id as workflow_id, s.assigned_employee_id as employee_id, c.title
from public.approval_cases_v71 c
join public.approval_steps_v71 s on s.case_id=c.id and s.step_kind='sign' and s.status='signed'
where c.case_type='board_contract' and c.subject_employee_id is not null
  and c.state='completed' and c.completed_at is not null
  and exists (
    select 1 from public.approval_steps_v71 subject_step where subject_step.case_id=c.id
      and subject_step.step_kind='sign' and subject_step.assigned_employee_id=c.subject_employee_id
      and subject_step.status='signed'
  ) and exists (
    select 1 from public.approval_steps_v71 company_step where company_step.case_id=c.id
      and company_step.step_kind='sign' and company_step.assigned_employee_id<>c.subject_employee_id
      and company_step.status='signed'
  ) and not exists (
    select 1 from public.approval_steps_v71 required
    left join public.approval_signature_evidence_v72 evidence on evidence.id=required.signature_evidence_id
      and evidence.step_id=required.id and evidence.case_id=required.case_id
      and evidence.document_id=required.document_id and evidence.employee_id=required.assigned_employee_id
      and evidence.document_sha256=required.document_sha256_at_action
      and evidence.used_at is not null and evidence.revoked_at is null
    where required.case_id=c.id and required.step_kind='sign'
      and (required.status<>'signed' or evidence.id is null)
  );
revoke all on public.approval_signed_copy_details_v91 from public,anon,authenticated;
grant select on public.approval_signed_copy_details_v91 to service_role;

-- Serialize the final state check in act_signature_step_v72 when two people sign
-- the same agreement at the same time.
create function public.lock_approval_contract_signature_v91()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare current_state text;
begin
  select state into current_state from public.approval_cases_v71
  where id=new.case_id and case_type='board_contract' and subject_employee_id is not null for update;
  if found and current_state<>'waiting_signature' then
    raise exception 'Smlouva právě nečeká na podpis.';
  end if;
  return new;
end;
$$;
revoke all on function public.lock_approval_contract_signature_v91() from public,anon,authenticated;

create trigger approval_contract_signature_lock_v91 before update of status on public.approval_steps_v71
for each row when (old.status is distinct from new.status and new.status='signed' and new.step_kind='sign')
execute function public.lock_approval_contract_signature_v91();

create function public.enqueue_approval_signed_copies_v91()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  insert into public.signature_email_notifications(source,workflow_id,employee_id,next_attempt_at)
  select 'approval_copy',workflow_id,employee_id,now()+interval '45 seconds'
  from public.approval_signed_copy_details_v91 where workflow_id=new.id
  on conflict do nothing;
  if found then
    insert into public.approval_events_v71(case_id,event_type,note)
    values(new.id,'signed_copy_queued','Podepsaná vyhotovení byla zařazena k odeslání.');
  end if;
  return new;
end;
$$;
revoke all on function public.enqueue_approval_signed_copies_v91() from public,anon,authenticated;

create trigger approval_signed_copy_email_v91 after update of state on public.approval_cases_v71
for each row when (old.state is distinct from new.state and new.state='completed' and new.case_type='board_contract')
execute function public.enqueue_approval_signed_copies_v91();

create function public.audit_approval_signed_copy_v91()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  insert into public.approval_events_v71(case_id,event_type,note,metadata)
  values(new.workflow_id,'signed_copy_'||new.status,
    case new.status when 'sent' then 'Finální podepsané vyhotovení převzala e-mailová služba.'
      when 'cancelled' then 'Odeslání podepsaného vyhotovení bylo zrušeno.'
      else 'Finální podepsané vyhotovení se nepodařilo odeslat.' end,
    jsonb_build_object('recipient_employee_id',new.employee_id));
  return new;
end;
$$;
revoke all on function public.audit_approval_signed_copy_v91() from public,anon,authenticated;

create trigger approval_signed_copy_audit_v91 after update of status on public.signature_email_notifications
for each row when (new.source='approval_copy' and old.status is distinct from new.status and new.status in ('sent','cancelled','failed'))
execute function public.audit_approval_signed_copy_v91();

commit;
