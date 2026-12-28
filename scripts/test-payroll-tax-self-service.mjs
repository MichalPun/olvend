import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const { PGlite } = await import(process.env.PAYROLL_TEST_PGLITE_MODULE || '@electric-sql/pglite')
const db = new PGlite()
const id = value => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`
const worker = id(1), other = id(2), payroll = id(3), withoutMail = id(4), withoutAccount = id(5)
const ownDraft = id(11), otherDraft = id(12)
await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $fn$
    select nullif(current_setting('app.user',true),'')::uuid;
  $fn$;
  grant usage on schema auth to authenticated;
  create table public.employees(id uuid primary key, auth_user_id uuid, active boolean, name text, surname text, email text);
  create table public.payroll_employment_contracts(employee_id uuid, record_state text, signed_on date, valid_from date, valid_to date);
  create table public.signature_email_notifications(
    source text check (source in ('approval','payroll','payroll_roles','approval_copy')),
    workflow_id uuid, employee_id uuid, status text default 'queued',
    primary key (source,workflow_id,employee_id)
  );
  create function public.has_payroll_card_access() returns boolean language sql stable as $fn$
    select auth.uid()='${payroll}'::uuid;
  $fn$;
  create table public.payroll_tax_declaration_versions(
    id uuid primary key default gen_random_uuid(), employee_id uuid references public.employees, tax_year int, version_no int default 1,
    form_version text default '28', status text default 'draft', document_id uuid, signed_at timestamptz,
    statement_data jsonb default '{"awaiting_employee_confirmation":true}', valid_from_month smallint, valid_to_month smallint,
    taxpayer_credit boolean default false, disability_credit_level smallint default 0, ztp_p_credit boolean default false,
    student_credit boolean default false, other_employer_declaration boolean default false, updated_by uuid,
    unique(employee_id, tax_year, version_no)
  );
  insert into public.employees values
    ('${worker}','${worker}',true,'Martin','Malý','employee@example.org'),
    ('${other}','${other}',true,'Anna','Malá','other@example.org'),
    ('${payroll}','${payroll}',true,'Pavel','Malý','payroll@example.org'),
    ('${withoutMail}','${withoutMail}',true,'Jitka','Malá',null),
    ('${withoutAccount}',null,true,'Jiří','Nový','no-account@example.org');
  insert into public.payroll_employment_contracts
    select id,'locked','2026-12-01','2027-01-01',null from public.employees;
  insert into public.payroll_tax_declaration_versions(id,employee_id,tax_year)
    values ('${ownDraft}','${worker}',2027),('${otherDraft}','${other}',2027);
`)
await db.exec(await readFile(new URL('../database/payroll_tax_self_service_v93.sql',import.meta.url), 'utf8'))
await db.exec(await readFile(new URL('../database/payroll_tax_collection_notices_v94.sql',import.meta.url), 'utf8'))

const actingAs = async employeeId => {
  await db.exec('reset role')
  await db.query("select set_config('app.user',$1,false)",[employeeId])
  await db.exec('set role authenticated')
}
const myChoices = async () => (await db.query('select public.payroll_get_my_tax_choices() as choices')).rows[0].choices
const submit = (draft, choice='olmika', month=1, student=false) => db.query(
  'select public.payroll_submit_my_tax_choices($1,$2,$3::smallint,true,1::smallint,false,true,$4)',[draft,choice,month,student])
const collection = (recipients=null, year=2027) =>
  db.query('select * from public.payroll_start_tax_collection($1,$2::uuid[])',[year,recipients])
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
await assert.rejects(() => collection([worker]), /Přístup/)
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
await submit(ownDraft, 'olmika', 3, true)
await actingAs(payroll)
await review(ownDraft, true)
await db.exec('reset role')
assert.deepEqual((await db.query('select status,taxpayer_credit,valid_from_month,student_credit,document_id,signed_at from public.payroll_tax_declaration_versions order by id')).rows,[
  {status:'draft',taxpayer_credit:true,valid_from_month:3,student_credit:true,document_id:null,signed_at:null},
  {status:'draft',taxpayer_credit:false,valid_from_month:null,student_credit:false,document_id:null,signed_at:null},
])

await actingAs(payroll)
const preview = (await collection()).rows
assert.equal(preview.find(person => person.employee_id === payroll).eligible,true)
assert.equal(preview.find(person => person.employee_id === withoutAccount).notice_status,'no_account')
await assert.rejects(() => collection(null,2028), /ověřte a nastavte/)
const all = [worker,other,payroll,withoutMail,withoutAccount]
const started = (await collection(all)).rows
assert.equal(started.find(person => person.employee_id === payroll).notice_status,'queued')
assert.equal(started.find(person => person.employee_id === withoutMail).notice_status,'mobile_only')
await collection(all)
await db.exec('reset role')
assert.deepEqual((await db.query('select source,employee_id from public.signature_email_notifications')).rows, [
  {source:'payroll_tax_collection',employee_id:payroll},
])
assert.equal((await db.query('select count(*)::int as n from public.payroll_tax_self_service')).rows[0].n,4)

await db.exec('set role anon')
await assert.rejects(() => myChoices(), /permission denied/)
await db.exec('reset role')
const automaticQuestions = await readFile(new URL('../database/payroll_tax_automatic_questions_v95.sql', import.meta.url), 'utf8')
await db.exec(automaticQuestions.replace('current_date', "date '2026-12-28'"))
assert.equal((await db.query('select count(*)::int as n from public.payroll_tax_self_service')).rows[0].n, 4)
await assert.rejects(async () => {
  await actingAs(worker)
  await db.query('select public.payroll_ensure_tax_question_2027($1)', [other])
}, /permission denied/)
await db.exec('reset role')

const newHire = id(6), laterAccount = id(7), former = id(8), signed = id(9), existing = id(10)
await db.exec(`
  insert into public.employees values
    ('${newHire}','${newHire}',true,'Nový','Člověk',null),
    ('${laterAccount}',null,true,'Pozdější','Účet',null),
    ('${former}','${former}',true,'Bývalý','Člověk',null),
    ('${signed}','${signed}',true,'Podepsaný','Člověk',null),
    ('${existing}','${existing}',true,'Ruční','Návrh',null);
  insert into public.payroll_tax_declaration_versions (employee_id,tax_year,status,statement_data) values
    ('${signed}',2027,'signed','{}'), ('${existing}',2027,'draft','{}');
  insert into public.payroll_employment_contracts values
    ('${newHire}','draft',null,'2027-01-01',null),
    ('${laterAccount}','locked',null,'2027-02-01',null),
    ('${former}','locked',null,'2026-07-01','2026-12-31'),
    ('${signed}','locked',null,'2027-03-01',null),
    ('${existing}','locked',null,'2027-04-01',null);
`)
await actingAs(newHire)
assert.equal(await myChoices(), null)
await db.exec('reset role')
await db.query("update public.payroll_employment_contracts set record_state='locked' where employee_id=$1", [newHire])
await actingAs(newHire)
const automatic = await myChoices()
assert.equal(automatic.status, 'open')
assert.equal(automatic.choice, null)
assert.equal(automatic.tax_year, 2027)
await submit(automatic.declaration_id, 'decline')
await db.exec('reset role')
await db.query("update public.payroll_employment_contracts set valid_from='2027-01-02' where employee_id=$1", [newHire])
await actingAs(newHire)
assert.equal((await myChoices()).choice, 'decline')
await db.exec('reset role')
await db.query('update public.employees set auth_user_id=$1 where id=$1', [laterAccount])
await actingAs(laterAccount)
assert.equal((await myChoices()).status, 'open')
for (const employee of [former, signed, existing]) {
  await actingAs(employee)
  assert.equal(await myChoices(), null)
}
await db.exec('reset role')
assert.equal((await db.query('select count(*)::int as n from public.signature_email_notifications')).rows[0].n, 1)
await db.close()
console.log('Daňové volby: vlastní účet, kontrola a vrácení, nepovolený přístup i automatické otevření bez e-mailu prošly.')
