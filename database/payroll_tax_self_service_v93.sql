begin;

create table public.payroll_tax_self_service (
  declaration_id uuid primary key references public.payroll_tax_declaration_versions(id) on delete cascade,
  status text not null default 'open' check (status in ('open','submitted','returned','reviewed')),
  choice text check (choice in ('olmika','elsewhere','decline')),
  from_month smallint check (from_month between 1 and 12),
  taxpayer_credit boolean not null default false,
  disability_level smallint not null default 0 check (disability_level in (0,1,3)),
  ztp_p_credit boolean not null default false,
  claims_children boolean not null default false,
  submitted_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid references public.employees(id),
  review_note text
);

alter table public.payroll_tax_self_service enable row level security;
revoke all on public.payroll_tax_self_service from public, anon, authenticated;
grant select on public.payroll_tax_self_service to authenticated, service_role;
create policy "Payroll staff read submitted tax choices" on public.payroll_tax_self_service
for select to authenticated using (public.has_payroll_card_access());

create function public.payroll_get_my_tax_choices()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(s) - 'reviewed_by' || jsonb_build_object('tax_year',d.tax_year)
  from public.payroll_tax_self_service s
  join public.payroll_tax_declaration_versions d on d.id=s.declaration_id
  join public.employees e on e.id=d.employee_id
  where e.auth_user_id=auth.uid() and e.active is not false and d.status<>'superseded'
  order by d.tax_year desc,d.version_no desc limit 1;
$$;

create function public.payroll_submit_my_tax_choices(
  p_declaration_id uuid, p_choice text, p_from_month smallint,
  p_taxpayer_credit boolean, p_disability_level smallint, p_ztp_p_credit boolean, p_claims_children boolean
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_choice is null or p_choice not in ('olmika','elsewhere','decline') then
    raise exception 'Vyberte, kde chcete učinit prohlášení.';
  end if;
  if p_choice='olmika' and (p_from_month is null or p_from_month not between 1 and 12 or
      p_disability_level is null or p_disability_level not in (0,1,3) or
      p_taxpayer_credit is null or p_ztp_p_credit is null or p_claims_children is null) then
    raise exception 'Vyberte měsíc a zkontrolujte slevy.';
  end if;
  update public.payroll_tax_self_service s set status='submitted', choice=p_choice,
    from_month=case when p_choice='olmika' then p_from_month end,
    taxpayer_credit=p_choice='olmika' and coalesce(p_taxpayer_credit,false),
    disability_level=case when p_choice='olmika' then p_disability_level else 0 end,
    ztp_p_credit=p_choice='olmika' and coalesce(p_ztp_p_credit,false),
    claims_children=p_choice='olmika' and coalesce(p_claims_children,false),
    submitted_at=now(), reviewed_at=null, reviewed_by=null, review_note=null
  from public.payroll_tax_declaration_versions d join public.employees e on e.id=d.employee_id
  where s.declaration_id=p_declaration_id and d.id=s.declaration_id and d.status='draft' and d.document_id is null
    and e.auth_user_id=auth.uid() and e.active is not false and s.status in ('open','returned');
  if not found then raise exception 'Tento návrh není možné upravit.'; end if;
end;
$$;

create function public.payroll_review_tax_choices(p_declaration_id uuid, p_accept boolean, p_note text default null)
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
      student_credit=false, other_employer_declaration=false, updated_by=reviewer
    where id=p_declaration_id and status='draft' and document_id is null;
    if not found then raise exception 'Rozpracované prohlášení se změnilo.'; end if;
  end if;
  update public.payroll_tax_self_service set status=case when p_accept then 'reviewed' else 'returned' end,
    review_note=case when p_accept then null else btrim(p_note) end, reviewed_at=now(), reviewed_by=reviewer
  where declaration_id=p_declaration_id;
end;
$$;

revoke all on function public.payroll_get_my_tax_choices() from public, anon;
revoke all on function public.payroll_submit_my_tax_choices(uuid,text,smallint,boolean,smallint,boolean,boolean) from public, anon;
revoke all on function public.payroll_review_tax_choices(uuid,boolean,text) from public, anon;
grant execute on function public.payroll_get_my_tax_choices() to authenticated;
grant execute on function public.payroll_submit_my_tax_choices(uuid,text,smallint,boolean,smallint,boolean,boolean) to authenticated;
grant execute on function public.payroll_review_tax_choices(uuid,boolean,text) to authenticated;

insert into public.payroll_tax_self_service (declaration_id)
select d.id from public.payroll_tax_declaration_versions d join public.employees e on e.id=d.employee_id
where d.tax_year=2027 and d.form_version='28' and d.status='draft' and d.document_id is null
  and d.statement_data->>'awaiting_employee_confirmation'='true' and e.active is not false and e.auth_user_id is not null;

commit;
