import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const { PGlite } = await import(process.env.PAYROLL_TEST_PGLITE_MODULE || '@electric-sql/pglite')
const db = new PGlite()
const id = value => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`
const worker = id(1), other = id(2), payroll = id(3), ownDraft = id(11), otherDraft = id(12)
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $fn$
    select nullif(current_setting('app.user',true),'')::uuid;
  $fn$;
  grant usage on schema auth to authenticated;
  create table public.employees(id uuid primary key, auth_user_id uuid, active boolean);
  create function public.has_payroll_card_access() returns boolean language sql stable as $fn$
    select auth.uid()='${payroll}'::uuid;
  $fn$;
  create table public.payroll_tax_declaration_versions(
    id uuid primary key, employee_id uuid references public.employees, tax_year int, version_no int default 1,
    form_version text default '28', status text default 'draft', document_id uuid, signed_at timestamptz,
    statement_data jsonb default '{"awaiting_employee_confirmation":true}', valid_from_month smallint, valid_to_month smallint,
    taxpayer_credit boolean default false, disability_credit_level smallint default 0, ztp_p_credit boolean default false,
    student_credit boolean default false, other_employer_declaration boolean default false, updated_by uuid
  );
  insert into public.employees values ('${worker}','${worker}',true),('${other}','${other}',true),('${payroll}','${payroll}',true);
  insert into public.payroll_tax_declaration_versions(id,employee_id,tax_year)
    values ('${ownDraft}','${worker}',2027),('${otherDraft}','${other}',2027);
`)
await db.exec(await readFile(new URL('../database/payroll_tax_self_service_v93.sql',import.meta.url), 'utf8'))

const actingAs = async employeeId => {
  await db.exec('reset role')
  await db.query("select set_config('app.user',$1,false)",[employeeId])
  await db.exec('set role authenticated')
}
const myChoices = async () => (await db.query('select public.payroll_get_my_tax_choices() as choices')).rows[0].choices
const submit = (draft, choice='olmika', month=1) => db.query(
  'select public.payroll_submit_my_tax_choices($1,$2,$3::smallint,true,1::smallint,false,true)',[draft,choice,month])
const review = (draft, accept, reason=null) => db.query('select public.payroll_review_tax_choices($1,$2,$3)',[draft,accept,reason])

await actingAs(worker)
assert.equal((await myChoices()).declaration_id, ownDraft)
assert.equal((await myChoices()).status, 'open')
assert.equal((await db.query('select count(*)::int as n from public.payroll_tax_self_service')).rows[0].n,0)
await assert.rejects(() => db.query('update public.payroll_tax_self_service set status=\'reviewed\''), /permission denied/)
await assert.rejects(() => submit(otherDraft), /není možné upravit/)
await assert.rejects(() => submit(ownDraft, 'olmika', 0), /Vyberte měsíc/)
await submit(ownDraft)
assert.equal((await myChoices()).status, 'submitted')
await assert.rejects(() => submit(ownDraft), /není možné upravit/)
await assert.rejects(() => review(ownDraft, true), /Přístup/)
await actingAs(other)
assert.equal((await myChoices()).declaration_id, otherDraft)
assert.equal((await myChoices()).status, 'open')
await submit(otherDraft, 'elsewhere', 6)
assert.equal((await myChoices()).from_month, null)
assert.equal((await myChoices()).claims_children, false)
await actingAs(payroll)
assert.equal((await db.query("select count(*)::int as n from public.payroll_tax_self_service where status='submitted'")).rows[0].n,2)
await review(ownDraft, false, 'Potvrďte období.')
await review(otherDraft, true)
await actingAs(worker)
assert.equal((await myChoices()).review_note, 'Potvrďte období.')
await submit(ownDraft, 'olmika', 3)
await actingAs(payroll)
await review(ownDraft, true)
await db.exec('reset role')
assert.deepEqual((await db.query('select status,taxpayer_credit,valid_from_month,document_id,signed_at from public.payroll_tax_declaration_versions order by id')).rows,[
  {status:'draft',taxpayer_credit:true,valid_from_month:3,document_id:null,signed_at:null},
  {status:'draft',taxpayer_credit:false,valid_from_month:null,document_id:null,signed_at:null},
])
await db.exec('set role anon')
await assert.rejects(() => myChoices(), /permission denied/)
await db.close()
console.log('Daňové volby: vlastní účet, kontrola a vrácení, nepovolený přístup i stav bez podpisu prošly.')
