begin;

create table if not exists public.signature_email_notifications (
  source text not null check (source in ('approval','payroll','payroll_roles')),
  workflow_id uuid not null,
  employee_id uuid not null references public.employees(id),
  status text not null default 'queued' check (status in ('queued','sending','sent','failed','cancelled')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claim_token uuid,
  mail_payload jsonb,
  sent_at timestamptz,
  last_error text,
  primary key (source,workflow_id,employee_id)
);
alter table public.signature_email_notifications add column if not exists mail_payload jsonb;
create index if not exists signature_email_notifications_due_idx
  on public.signature_email_notifications(next_attempt_at) where status in ('queued','sending');
alter table public.signature_email_notifications enable row level security;
revoke all on public.signature_email_notifications from public,anon,authenticated;
grant select,update on public.signature_email_notifications to service_role;

create or replace function public.enqueue_signature_email()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare source_name text; workflow uuid; recipient uuid;
begin
  if tg_table_name = 'approval_steps_v71' then
    if new.step_kind <> 'sign' or new.status <> 'pending' then return new; end if;
    source_name := 'approval'; workflow := new.case_id; recipient := new.assigned_employee_id;
  elsif tg_table_name = 'payroll_signature_steps' then
    if new.signed_at is not null then return new; end if;
    source_name := 'payroll_roles'; workflow := new.request_id; recipient := new.employee_id;
  else
    if new.role_signing or new.status not in ('prepared','sent','opened') then return new; end if;
    if tg_op = 'UPDATE' and old.status in ('prepared','sent','opened') then return new; end if;
    source_name := 'payroll'; workflow := new.id; recipient := new.employee_id;
  end if;
  insert into public.signature_email_notifications(source,workflow_id,employee_id,next_attempt_at)
    values(source_name,workflow,recipient,now()+interval '10 seconds') on conflict do nothing;
  return new;
end $$;
revoke all on function public.enqueue_signature_email() from public,anon,authenticated;
drop trigger if exists approval_signature_email on public.approval_steps_v71;
create trigger approval_signature_email after insert on public.approval_steps_v71 for each row execute function public.enqueue_signature_email();
drop trigger if exists payroll_signature_email on public.payroll_signing_requests;
create trigger payroll_signature_email after insert or update of status on public.payroll_signing_requests for each row execute function public.enqueue_signature_email();
drop trigger if exists payroll_role_signature_email on public.payroll_signature_steps;
create trigger payroll_role_signature_email after insert on public.payroll_signature_steps for each row execute function public.enqueue_signature_email();

create or replace view public.pending_signature_email_details with (security_invoker = true) as
  select 'approval'::text as source, c.id as workflow_id, s.assigned_employee_id as employee_id,
    c.title, null::timestamptz as expires_at,
    array_agg(distinct case s.assigned_role when 'chair' then 'Předseda sboru jednatelů' when 'director' then 'Jednatel' else 'Podpis dokumentu' end) as roles
  from public.approval_steps_v71 s join public.approval_cases_v71 c on c.id = s.case_id
  where s.status = 'pending' and s.step_kind = 'sign' and c.state = 'waiting_signature'
  group by c.id,s.assigned_employee_id
  union all
  select 'payroll', r.id,r.employee_id,d.title,r.expires_at,array['Podpis zaměstnance']
  from public.payroll_signing_requests r join public.payroll_employee_documents d on d.id = r.document_id
  where not r.role_signing and r.status in ('prepared','sent','opened') and d.lifecycle_state = 'sent_for_signature'
    and (r.expires_at is null or r.expires_at > now())
  union all
  select 'payroll_roles', r.id,s.employee_id,d.title,r.expires_at,
    array_agg(case s.signer_role when 'employee' then 'Za zaměstnance' when 'employer_chair' then 'Za OLMIKA jako předseda sboru jednatelů' else 'Za OLMIKA jako jednatel' end order by s.signer_role)
  from public.payroll_signature_steps s join public.payroll_signing_requests r on r.id = s.request_id
    join public.payroll_employee_documents d on d.id = r.document_id
  where r.role_signing and r.status in ('sent','opened') and d.lifecycle_state = 'sent_for_signature'
    and s.signed_at is null and r.expires_at > now()
  group by r.id,s.employee_id,d.id;
revoke all on public.pending_signature_email_details from public,anon,authenticated;
grant select on public.pending_signature_email_details to service_role;

create or replace function public.claim_signature_emails()
returns setof public.signature_email_notifications language sql security definer set search_path = public,pg_temp as $$
  with due as (
    select source,workflow_id,employee_id from public.signature_email_notifications
    where status in ('queued','sending') and next_attempt_at <= now()
    order by next_attempt_at for update skip locked limit 10
  )
  update public.signature_email_notifications n set status='sending',attempts=n.attempts+1,
    claim_token=gen_random_uuid(),next_attempt_at=now()+interval '5 minutes'
  from due where n.source=due.source and n.workflow_id=due.workflow_id and n.employee_id=due.employee_id
  returning n.*;
$$;
revoke all on function public.claim_signature_emails() from public,anon,authenticated;
grant execute on function public.claim_signature_emails() to service_role;

-- Keep the scheduler token in the vault. The edge function validates it using a service-only RPC.
create or replace function public.verify_signature_email_cron_token(p_token text)
returns boolean language sql stable security definer set search_path = public,pg_temp as $$
  select coalesce(length(p_token) >= 64 and exists (
    select 1 from vault.decrypted_secrets where name='signature_email_cron_token' and decrypted_secret=p_token
  ),false);
$$;
revoke all on function public.verify_signature_email_cron_token(text) from public,anon,authenticated;
grant execute on function public.verify_signature_email_cron_token(text) to service_role;

do $$ begin
  if not exists (select 1 from vault.secrets where name='signature_email_cron_token') then
    perform vault.create_secret(gen_random_uuid()::text || gen_random_uuid()::text,'signature_email_cron_token');
  end if;
end $$;

select cron.schedule('signature-email-notifications','* * * * *',$cron$
  select net.http_post(
    url := 'https://rerjlkrhiytgscjerqgs.supabase.co/functions/v1/signature-email-notifications',
    headers := jsonb_build_object('Content-Type','application/json','x-olvend-cron-token',(
      select decrypted_secret from vault.decrypted_secrets where name='signature_email_cron_token' limit 1
    )), body := '{}'::jsonb,timeout_milliseconds := 50000);
$cron$);
commit;
