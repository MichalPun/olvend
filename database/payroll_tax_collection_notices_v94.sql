begin;

alter table public.payroll_tax_self_service add column student_credit boolean not null default false;
drop function public.payroll_submit_my_tax_choices(uuid,text,smallint,boolean,smallint,boolean,boolean);

create function public.payroll_submit_my_tax_choices(
  p_declaration_id uuid, p_choice text, p_from_month smallint,
  p_taxpayer_credit boolean, p_disability_level smallint, p_ztp_p_credit boolean, p_claims_children boolean,
  p_student_credit boolean default false
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_choice is null or p_choice not in ('olmika','elsewhere','decline') then
    raise exception 'Vyberte, kde chcete učinit prohlášení.';
  end if;
  if p_choice='olmika' and (p_from_month is null or p_from_month not between 1 and 12 or
      p_disability_level is null or p_disability_level not in (0,1,3) or
      p_taxpayer_credit is null or p_ztp_p_credit is null or p_claims_children is null or p_student_credit is null) then
    raise exception 'Vyberte měsíc a zkontrolujte slevy.';
  end if;
  update public.payroll_tax_self_service s set status='submitted', choice=p_choice,
    from_month=case when p_choice='olmika' then p_from_month end,
    taxpayer_credit=p_choice='olmika' and coalesce(p_taxpayer_credit,false),
    disability_level=case when p_choice='olmika' then p_disability_level else 0 end,
    ztp_p_credit=p_choice='olmika' and coalesce(p_ztp_p_credit,false),
    student_credit=p_choice='olmika' and p_student_credit and d.form_version='28',
    claims_children=p_choice='olmika' and coalesce(p_claims_children,false),
    submitted_at=now(), reviewed_at=null, reviewed_by=null, review_note=null
  from public.payroll_tax_declaration_versions d join public.employees e on e.id=d.employee_id
  where s.declaration_id=p_declaration_id and d.id=s.declaration_id and d.status='draft' and d.document_id is null
    and e.auth_user_id=auth.uid() and e.active is not false and s.status in ('open','returned');
  if not found then raise exception 'Tento návrh není možné upravit.'; end if;
end;
$$;

create or replace function public.payroll_review_tax_choices(p_declaration_id uuid, p_accept boolean, p_note text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  proposal public.payroll_tax_self_service%rowtype;
  reviewer uuid;
begin
  if not public.has_payroll_card_access() then raise exception 'Přístup ke kontrole byl odepřen.'; end if;
  select id into reviewer from public.employees where auth_user_id=auth.uid() and active is not false limit 1;
  if reviewer is null or p_accept is null then raise exception 'Chybí oprávněný uživatel nebo výsledek kontroly.'; end if;
  if p_accept is false and (nullif(btrim(p_note),'') is null or length(p_note)>500) then
    raise exception 'Napište stručně, co má zaměstnanec doplnit.';
  end if;
  select * into proposal from public.payroll_tax_self_service where declaration_id=p_declaration_id for update;
  if not found or not (proposal.status='submitted' or (proposal.status='reviewed' and not p_accept)) then
    raise exception 'Odpověď není dostupná k této změně.';
  end if;
  if not exists(select from public.payroll_tax_declaration_versions
    where id=p_declaration_id and status='draft' and document_id is null) then
    raise exception 'Rozpracované prohlášení se změnilo.';
  end if;
  if p_accept and proposal.choice='olmika' then
    update public.payroll_tax_declaration_versions set
      valid_from_month=proposal.from_month, valid_to_month=null, taxpayer_credit=proposal.taxpayer_credit,
      disability_credit_level=proposal.disability_level, ztp_p_credit=proposal.ztp_p_credit,
      student_credit=proposal.student_credit, other_employer_declaration=false, updated_by=reviewer
    where id=p_declaration_id and status='draft' and document_id is null;
    if not found then raise exception 'Rozpracované prohlášení se změnilo.'; end if;
  end if;
  update public.payroll_tax_self_service set status=case when p_accept then 'reviewed' else 'returned' end,
    review_note=case when p_accept then null else btrim(p_note) end, reviewed_at=now(), reviewed_by=reviewer
  where declaration_id=p_declaration_id;
end;
$$;

revoke all on function public.payroll_submit_my_tax_choices(uuid,text,smallint,boolean,smallint,boolean,boolean,boolean) from public, anon;
revoke all on function public.payroll_review_tax_choices(uuid,boolean,text) from public, anon;
grant execute on function public.payroll_submit_my_tax_choices(uuid,text,smallint,boolean,smallint,boolean,boolean,boolean) to authenticated;
grant execute on function public.payroll_review_tax_choices(uuid,boolean,text) to authenticated;

alter table public.signature_email_notifications
  drop constraint signature_email_notifications_source_check,
  add constraint signature_email_notifications_source_check
    check (source in ('approval','payroll','payroll_roles','approval_copy','payroll_tax_collection'));

create view public.pending_payroll_tax_collection_emails with (security_invoker = true) as
select d.id as workflow_id, d.employee_id, d.tax_year
from public.payroll_tax_self_service s
join public.payroll_tax_declaration_versions d on d.id=s.declaration_id
where s.status in ('open','returned') and d.status='draft' and d.document_id is null
and not exists (select from public.payroll_tax_declaration_versions successor where successor.employee_id=d.employee_id
  and successor.tax_year=d.tax_year and successor.version_no>d.version_no);
revoke all on public.pending_payroll_tax_collection_emails from public,anon,authenticated;
grant select on public.pending_payroll_tax_collection_emails to service_role;

create function public.payroll_start_tax_collection(p_year integer, p_employee_ids uuid[] default null)
returns table(employee_id uuid, employee_name text, eligible boolean, notice_status text)
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  reviewer uuid;
  -- Finanční správa verified model for this period. Add the next verified year here.
  form_version_for_year text := case p_year when 2027 then '28' end;
  first_day date;
  last_day date;
begin
  if not public.has_payroll_card_access() then raise exception 'Přístup ke mzdovým kartám byl odepřen.'; end if;
  select e.id into reviewer from public.employees e where e.auth_user_id=auth.uid() and e.active is not false limit 1;
  if reviewer is null then raise exception 'Chybí účet mzdové účtárny.'; end if;
  if form_version_for_year is null then raise exception 'Pro tento rok nejdřív ověřte a nastavte vzor Finanční správy.'; end if;
  first_day := make_date(p_year,1,1);
  last_day := make_date(p_year,12,31);

  if p_employee_ids is not null then
    -- Serializes two payroll users validating and publishing the same year at once.
    perform pg_advisory_xact_lock(9425457,p_year);
    insert into public.payroll_tax_declaration_versions as target(employee_id,tax_year,form_version,statement_data,updated_by)
    select e.id,p_year,form_version_for_year,'{"awaiting_employee_confirmation":true}'::jsonb,reviewer
    from public.employees e
    where e.id=any(p_employee_ids) and e.active is not false and e.auth_user_id is not null
      and exists (select from public.payroll_employment_contracts c where c.employee_id=e.id
        and c.record_state<>'superseded' and (c.record_state='locked' or c.signed_on is not null)
        and c.valid_from<=last_day and coalesce(c.valid_to,last_day)>=first_day)
      and not exists (select from public.payroll_tax_declaration_versions d
        where d.employee_id=e.id and d.tax_year=p_year)
    on conflict do nothing;

    insert into public.payroll_tax_self_service (declaration_id)
    select d.id
    from public.payroll_tax_declaration_versions d join public.employees e on e.id=d.employee_id
    where e.id=any(p_employee_ids) and e.active is not false and e.auth_user_id is not null
      and d.tax_year=p_year and d.form_version=form_version_for_year and d.status='draft' and d.document_id is null
      and not exists (select from public.payroll_tax_declaration_versions successor where successor.employee_id=e.id
        and successor.tax_year=p_year and successor.version_no>d.version_no)
      and exists (select from public.payroll_employment_contracts c where c.employee_id=e.id
        and c.record_state<>'superseded' and (c.record_state='locked' or c.signed_on is not null)
        and c.valid_from<=last_day and coalesce(c.valid_to,last_day)>=first_day)
    on conflict do nothing;

    insert into public.signature_email_notifications (source,workflow_id,employee_id)
    select 'payroll_tax_collection',p.workflow_id,e.id
    from public.pending_payroll_tax_collection_emails p
    join public.employees e on e.id=p.employee_id
    where p.tax_year=p_year and e.id=any(p_employee_ids) and e.active is not false and e.auth_user_id is not null
      and btrim(e.email) ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    on conflict do nothing;
  end if;

  return query
  select e.id,concat_ws(' ',e.name,e.surname),
    e.auth_user_id is not null and (d.id is null or (d.form_version=form_version_for_year and d.status='draft'
      and d.document_id is null and coalesce(s.status,'open') in ('open','returned'))),
    case
      when notice.status is not null then notice.status
      when e.auth_user_id is null then 'no_account'
      when s.status in ('submitted','reviewed') or d.status in ('signed','sent_for_signature','prepared') then 'completed'
      when coalesce(btrim(e.email),'') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
        then case when s.declaration_id is null then 'missing_email' else 'mobile_only' end
      else 'ready'
    end
  from public.employees e
  left join lateral (select d2.id,d2.form_version,d2.status,d2.document_id
    from public.payroll_tax_declaration_versions d2
    where d2.employee_id=e.id and d2.tax_year=p_year order by d2.version_no desc limit 1) d on true
  left join public.payroll_tax_self_service s on s.declaration_id=d.id
  left join public.signature_email_notifications notice on notice.source='payroll_tax_collection'
    and notice.workflow_id=d.id and notice.employee_id=e.id
  where e.active is not false
    and (s.declaration_id is not null or exists(select from public.payroll_employment_contracts c
      where c.employee_id=e.id and c.record_state<>'superseded' and (c.record_state='locked' or c.signed_on is not null)
        and c.valid_from<=last_day and coalesce(c.valid_to,last_day)>=first_day))
  order by e.surname,e.name;
end;
$$;
revoke all on function public.payroll_start_tax_collection(integer,uuid[]) from public,anon;
grant execute on function public.payroll_start_tax_collection(integer,uuid[]) to authenticated;

commit;
