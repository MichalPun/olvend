begin;

create table if not exists public.assistant_morning_digest_settings (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  recipient_email text not null check (recipient_email = lower(trim(recipient_email)) and position('@' in recipient_email) > 1),
  send_time time not null default time '07:00',
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.assistant_morning_digest_runs (
  employee_id uuid not null references public.employees(id) on delete cascade,
  local_day date not null,
  status text not null check (status in ('sending', 'sent', 'failed')),
  attempts integer not null check (attempts between 1 and 5),
  lease_id uuid not null,
  attempted_at timestamptz not null,
  payload jsonb not null,
  provider_id text,
  sent_at timestamptz,
  last_error text,
  primary key (employee_id, local_day)
);

alter table public.assistant_morning_digest_settings enable row level security;
alter table public.assistant_morning_digest_runs enable row level security;
revoke all on public.assistant_morning_digest_settings, public.assistant_morning_digest_runs from public, anon, authenticated;
grant select on public.assistant_morning_digest_settings to service_role;
grant select, insert, update on public.assistant_morning_digest_runs to service_role;
grant select on public.stock_year_end_counts_2026 to service_role;

create or replace function public.assistant_morning_digest_recipients_v1(p_preview boolean default false)
returns table (employee_id uuid, recipient_email text, local_day date, send_time time)
language sql stable security invoker
set search_path = pg_catalog, public
as $$
  with clock as (select now() at time zone 'Europe/Prague' as local_now)
  select setting.employee_id, setting.recipient_email, clock.local_now::date, setting.send_time
  from public.assistant_morning_digest_settings setting
  join public.employees employee on employee.id = setting.employee_id
  cross join clock
  left join public.assistant_morning_digest_runs run
    on run.employee_id = setting.employee_id and run.local_day = clock.local_now::date
  where setting.enabled and employee.active and employee.auth_user_id is not null
    and lower(trim(employee.role)) = 'admin'
    and lower(trim(employee.email)) = setting.recipient_email
    and (
      p_preview or (
        clock.local_now >= clock.local_now::date + setting.send_time
        and clock.local_now < clock.local_now::date + setting.send_time + interval '2 hours'
        and (run.employee_id is null or (
          run.status <> 'sent' and run.attempts < 5
          and (run.status = 'failed' or run.attempted_at <= now() - interval '10 minutes')
        ))
      )
    )
  order by setting.employee_id;
$$;

create or replace function public.claim_assistant_morning_digest_v1(
  p_employee_id uuid, p_local_day date, p_payload jsonb
) returns setof public.assistant_morning_digest_runs
language sql volatile security invoker
set search_path = pg_catalog, public
as $$
  insert into public.assistant_morning_digest_runs as run
    (employee_id, local_day, status, attempts, lease_id, attempted_at, payload)
  select recipient.employee_id, recipient.local_day, 'sending', 1, gen_random_uuid(), now(), p_payload
  from public.assistant_morning_digest_recipients_v1(false) recipient
  where recipient.employee_id = p_employee_id and recipient.local_day = p_local_day
    and p_payload -> 'to' = jsonb_build_array(recipient.recipient_email)
  on conflict (employee_id, local_day) do update
    set status = 'sending', attempts = run.attempts + 1, lease_id = gen_random_uuid(),
        attempted_at = now(), last_error = null
    where run.status <> 'sent' and run.attempts < 5
      and (run.status = 'failed' or run.attempted_at <= now() - interval '10 minutes')
      and run.payload -> 'to' = excluded.payload -> 'to'
  returning run.*;
$$;

create or replace function public.verify_assistant_morning_digest_token_v1(p_token text)
returns boolean language sql stable security definer
set search_path = pg_catalog, public
as $$
  select coalesce(length(p_token) >= 64 and exists (
    select 1 from vault.decrypted_secrets
    where name = 'assistant_morning_digest_cron_token' and decrypted_secret = p_token
  ), false);
$$;

revoke all on function public.assistant_morning_digest_recipients_v1(boolean),
  public.claim_assistant_morning_digest_v1(uuid,date,jsonb),
  public.verify_assistant_morning_digest_token_v1(text) from public, anon, authenticated;
grant execute on function public.assistant_morning_digest_recipients_v1(boolean),
  public.claim_assistant_morning_digest_v1(uuid,date,jsonb),
  public.verify_assistant_morning_digest_token_v1(text) to service_role;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'assistant_morning_digest_cron_token') then
    perform vault.create_secret(gen_random_uuid()::text || gen_random_uuid()::text, 'assistant_morning_digest_cron_token');
  end if;
end;
$$;

-- pg_cron runs in UTC. The due check applies Prague time, including daylight saving.
select cron.schedule('olvend-assistant-morning-digest', '*/10 * * * *', $cron$
  select net.http_post(
    url := 'https://rerjlkrhiytgscjerqgs.supabase.co/functions/v1/assistant-morning-digest',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-olvend-cron-token', secret.decrypted_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 45000
  )
  from vault.decrypted_secrets secret
  where secret.name = 'assistant_morning_digest_cron_token'
    and exists (select 1 from public.assistant_morning_digest_recipients_v1(false));
$cron$);

notify pgrst, 'reload schema';
commit;
