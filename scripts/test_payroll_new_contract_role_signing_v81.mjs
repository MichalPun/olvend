import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const db = new PGlite()
const uuid = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const chair = uuid(1), otherDirector = uuid(2), employee = uuid(3)
const meeting = uuid(4), meetingPdf = uuid(5)
const sha = 'a'.repeat(64), meetingHash = 'b'.repeat(64)
const start = '2027-01-01'

await db.exec(`
  create role anon; create role authenticated; create role service_role;
  create table employees(id uuid primary key, role text, permissions jsonb, active boolean, auth_user_id uuid, email text);
  create table approval_authorities_v71(employee_id uuid, authority_role text, active_from date, active_to date);
  create table approval_cases_v71(id uuid primary key, case_number bigint, title text, case_type text, policy_code text,
    state text, completed_at timestamptz, subject_employee_id uuid);
  create table approval_case_documents_v71(id uuid, case_id uuid, document_kind text, sha256 text, mime_type text, locked_at timestamptz);
  create table approval_steps_v71(case_id uuid, document_id uuid, status text, document_sha256_at_action text,
    assigned_employee_id uuid, acted_by_employee_id uuid, acted_at timestamptz);
  create table payroll_employee_profiles(employee_id uuid, personal_email text);
  create table payroll_employment_contracts(id uuid primary key, employee_id uuid, employment_kind text, parent_contract_id uuid, valid_from date);
  create table payroll_employee_documents(id uuid primary key, employee_id uuid, contract_id uuid, document_type text,
    title text, lifecycle_state text, mime_type text, storage_bucket text, storage_path text, file_sha256 text,effective_from date,
    updated_by uuid, file_name text, signed_at timestamptz, signed_by_employee_id uuid, signature_method text, signature_evidence jsonb, locked_at timestamptz);
  create table payroll_signing_requests(id uuid primary key default gen_random_uuid(), document_id uuid, employee_id uuid,
    status text, expires_at timestamptz, sent_at timestamptz, document_regime text, delivery_email text, delivery_status text,
    evidence jsonb, updated_by uuid, completed_at timestamptz);
  insert into employees values ('${chair}','admin','{}',true,gen_random_uuid(),'a@olmika.cz'),
    ('${otherDirector}','employee','{}',true,gen_random_uuid(),'b@olmika.cz'),
    ('${employee}','employee','{}',true,gen_random_uuid(),'c@olmika.cz');
  insert into approval_authorities_v71 values ('${chair}','chair','2020-01-01',null),
    ('${otherDirector}','director','2020-01-01',null),('${employee}','director','2020-01-01',null);
  insert into payroll_employee_profiles values ('${chair}','chair@example.net'),('${employee}','staff@example.net');
  insert into approval_cases_v71 values ('${meeting}',42,'Zápis z valné hromady','board_contract','board_contract',
    'waiting_signature',null,'${employee}');
  insert into approval_case_documents_v71 values ('${meetingPdf}','${meeting}','primary','${meetingHash}','application/pdf',now());
  insert into approval_steps_v71 values ('${meeting}','${meetingPdf}','pending',null,'${chair}',null,null);
`)
for (const migration of ['payroll_signature_roles_v79.sql', 'payroll_new_contract_role_signing_v81.sql']) {
  await db.exec(await readFile(new URL(`../database/${migration}`, import.meta.url), 'utf8'))
}

const prepare = 'select payroll_prepare_role_signing($1,$2,$3,$4,$5,$6,$7,$8,$9) as id'
const prepareParams = (document, contract, director, approval, actor = chair) =>
  [document, contract, actor, director, `${document}.pdf`, sha, start, 'Zkušební smlouva', approval]
const addDocument = async ({ contract, document, person, kind, type, parent = null }) => {
  await db.query('insert into payroll_employment_contracts values ($1,$2,$3,$4,$5)', [contract, person, kind, parent, start])
  await db.query(`insert into payroll_employee_documents
      (id,employee_id,contract_id,document_type,title,lifecycle_state,mime_type,storage_bucket,storage_path,file_sha256,effective_from)
      values ($1,$2,$3,$4,'Návrh','prepared','application/pdf','payroll-employee-documents',$5,$6,$7)`,
    [document, person, parent ? null : contract, type, `${document}.pdf`, sha, start])
}

for (const [kind, type, offset] of [['hpp', 'employment_contract', 10], ['dpp', 'dpp', 20]]) {
  const document = uuid(offset), contract = uuid(offset + 1)
  await addDocument({ contract, document, person: employee, kind, type })
  const args = prepareParams(document, contract, otherDirector, meeting)
  await assert.rejects(() => db.query(prepare, prepareParams(document, contract, otherDirector, meeting, employee)), /odepřen/)
  await assert.rejects(() => db.query(prepare, prepareParams(document, contract, otherDirector, null)), /dokončený spis/)
  await db.query("update approval_cases_v71 set state='waiting_signature',completed_at=null where id=$1", [meeting])
  await assert.rejects(() => db.query(prepare, args), /dokončený spis/)
  await assert.rejects(() => db.query("insert into payroll_signing_requests(document_id,employee_id,status) values($1,$2,'prepared')", [document, employee]), /tři podpisové role/)
  assert.equal((await db.query('select count(*)::int as total from payroll_signing_requests where document_id=$1', [document])).rows[0].total, 0)
  assert.equal((await db.query('select lifecycle_state from payroll_employee_documents where id=$1', [document])).rows[0].lifecycle_state, 'prepared')

  await db.query("update approval_cases_v71 set state='completed',completed_at=now() where id=$1", [meeting])
  await db.query("update approval_steps_v71 set status='signed', acted_at=now(), acted_by_employee_id=assigned_employee_id, document_sha256_at_action=$2 where case_id=$1", [meeting, sha])
  await assert.rejects(() => db.query(prepare, args), /dokončený spis/)
  await db.query('update approval_steps_v71 set document_sha256_at_action=$2 where case_id=$1', [meeting, meetingHash])
  await db.query('update approval_cases_v71 set subject_employee_id=$2 where id=$1', [meeting, otherDirector])
  await assert.rejects(() => db.query(prepare, args), /dokončený spis/)
  await db.query('update approval_cases_v71 set subject_employee_id=$2 where id=$1', [meeting, employee])
  await assert.rejects(() => db.query(prepare, prepareParams(document, contract, employee, meeting)), /jinou osobu/)
  await assert.rejects(() => db.query(prepare, args.with(5, meetingHash)), /neodpovídají/)

  const request = (await db.query(prepare, args)).rows[0].id
  const { rows } = await db.query('select * from payroll_signature_steps where request_id=$1', [request])
  const steps = Object.fromEntries(rows.map(step => [step.signer_role, step]))
  assert.deepEqual(Object.fromEntries(rows.map(step => [step.signer_role, step.employee_id])),
    { employee, employer_chair: chair, employer_director: otherDirector })
  const requestCheck = (await db.query('select status,evidence from payroll_signing_requests where id=$1', [request])).rows[0]
  assert.equal(requestCheck.status, 'sent')
  assert.equal(requestCheck.evidence.approval_document_sha256, meetingHash)
  assert.equal(requestCheck.evidence.source_sha256, sha)
  assert.equal(requestCheck.evidence.approval_case_id, meeting)
  await assert.rejects(() => db.query(prepare, args), /už existuje|neodpovídají/)
  await assert.rejects(() => db.query("update payroll_employee_documents set storage_path='changed' where id=$1", [document]), /uzamčen/)

  const sign = (role, actor, signatureHash) => db.query(
    'select payroll_accept_role_signature($1,$2,$3,$4,$5) as count',
    [steps[role].id, actor, sha, 'x'.repeat(660), JSON.stringify({ signature_sha256: signatureHash.repeat(64) })])
  await assert.rejects(() => sign('employee', otherDirector, 'c'), /nebyl přiřazen/)
  await assert.rejects(() => sign('employee', employee, 'c'), /otevření/)
  await db.query('update payroll_signature_steps set opened_at=now() where request_id=$1', [request])
  assert.equal((await sign('employee', employee, 'c')).rows[0].count, 1)
  assert.equal((await sign('employer_chair', chair, 'd')).rows[0].count, 2)
  const finish = () => db.query('select payroll_finalize_role_signing($1,$2,$3,$4) as completed',
    [request, `${employee}/${request}-signed.pdf`, sha, 'signed.pdf'])
  await assert.rejects(finish, /Chybí podpis/)
  assert.equal((await sign('employer_director', otherDirector, 'e')).rows[0].count, 3)
  assert.equal((await finish()).rows[0].completed, true)
  assert.equal((await finish()).rows[0].completed, false)
  assert.deepEqual((await db.query('select document_type,lifecycle_state from payroll_employee_documents where id=$1', [document])).rows[0],
    { document_type: type, lifecycle_state: 'signed' })
}

await addDocument({ contract: uuid(30), document: uuid(31), person: chair, kind: 'hpp', type: 'other', parent: uuid(32) })
const amendmentRequest = (await db.query(prepare, prepareParams(uuid(31), uuid(30), otherDirector, 'Evidovaný dřívější podklad'))).rows[0].id
const amendmentSteps = (await db.query('select signer_role,employee_id from payroll_signature_steps where request_id=$1', [amendmentRequest])).rows
assert.deepEqual(Object.fromEntries(amendmentSteps.map(step => [step.signer_role, step.employee_id])),
  { employee: chair, employer_chair: chair, employer_director: otherDirector })
// A signed meeting record can be attached without altering its original case type.
await db.exec(`
  alter table approval_cases_v71 add column metadata jsonb;
  alter table approval_steps_v71 add column id uuid default gen_random_uuid();
  alter table approval_steps_v71 add column step_kind text;
  alter table approval_steps_v71 add column signature_evidence_id uuid;
  alter table payroll_employee_documents add column effective_to date;
  create table approval_signature_evidence_v72(id uuid primary key default gen_random_uuid(), case_id uuid,
    step_id uuid, document_id uuid, employee_id uuid, document_sha256 text, used_at timestamptz, revoked_at timestamptz);
`)
await db.exec(await readFile(new URL('../database/payroll_signed_minutes_release_v86.sql', import.meta.url), 'utf8'))
const minutes = uuid(40), minutesSource = uuid(41), minutesSigned = uuid(42)
const ending = uuid(43), originalContract = uuid(44), renewal = uuid(45), renewedContract = uuid(46)
const approvalSha = 'f'.repeat(64), renewalSha = '1'.repeat(64)
await db.exec(`
  insert into approval_cases_v71 values ('${minutes}',43,'Podepsaný zápis','other','expense_tier_1',
    'completed',now(),null,jsonb_build_object('signed_bundle_document_id','${minutesSigned}'));
  insert into approval_case_documents_v71 values
    ('${minutesSource}','${minutes}','primary','${meetingHash}','application/pdf',now()),
    ('${minutesSigned}','${minutes}','signed_bundle','${approvalSha}','application/pdf',now());
  insert into approval_steps_v71(case_id,document_id,status,document_sha256_at_action,
    assigned_employee_id,acted_by_employee_id,acted_at,step_kind)
  values ('${minutes}','${minutesSource}','signed','${meetingHash}','${chair}','${chair}',now(),'sign'),
    ('${minutes}','${minutesSource}','signed','${meetingHash}','${otherDirector}','${otherDirector}',now(),'sign');
  with inserted as (
    insert into approval_signature_evidence_v72(case_id,step_id,document_id,employee_id,document_sha256,used_at)
    select case_id,id,document_id,assigned_employee_id,document_sha256_at_action,now()
    from approval_steps_v71 where case_id='${minutes}' returning *
  )
  update approval_steps_v71 s set signature_evidence_id=i.id from inserted i where s.id=i.step_id;
`)
await addDocument({ contract: originalContract, document: ending, person: employee, kind: 'dpp', type: 'termination' })
await addDocument({ contract: renewedContract, document: renewal, person: employee, kind: 'dpp', type: 'dpp' })
await db.exec(`
  update payroll_employee_documents set effective_from=null,effective_to='2026-12-31' where id='${ending}';
  update payroll_employee_documents set file_sha256='${renewalSha}' where id='${renewal}';
  insert into payroll_minutes_signature_releases(document_id,case_id,minutes_sha256,signed_pdf_sha256,source_sha256,
    appendix,director_employee_id,prerequisite_document_id,confirmed_by)
  values ('${ending}','${minutes}','${meetingHash}','${approvalSha}','${sha}','B8','${otherDirector}',null,'${chair}'),
    ('${renewal}','${minutes}','${meetingHash}','${approvalSha}','${renewalSha}','B9','${otherDirector}','${ending}','${chair}');
`)
const endParams = prepareParams(ending, originalContract, otherDirector, minutes).with(6, '2026-12-31')
const renewParams = prepareParams(renewal, renewedContract, otherDirector, minutes).with(5, renewalSha)
await assert.rejects(() => db.query(prepare, renewParams), /Nejdřív musí být podepsána/)
await assert.rejects(() => db.query(prepare, endParams.with(3, employee)), /neodpovídají schválené příloze/)
await db.exec(`update approval_signature_evidence_v72 set revoked_at=now() where case_id='${minutes}' and employee_id='${chair}'`)
await assert.rejects(() => db.query(prepare, endParams), /neodpovídají schválené příloze/)
await db.exec(`update approval_signature_evidence_v72 set revoked_at=null where case_id='${minutes}'`)
await db.exec(`
  update employees set email='member@olmika.cz' where id='${employee}';
  update payroll_employee_profiles set personal_email='member@olmika.cz' where employee_id='${employee}';
`)
await assert.rejects(() => db.query(prepare, endParams), /soukromou adresu/)
await db.exec(`
  update employees set email='member@gmail.com' where id='${employee}';
  update payroll_employee_profiles set personal_email='member@gmail.com' where employee_id='${employee}';
`)
const endRequest = (await db.query(prepare, endParams)).rows[0].id
const endSteps = (await db.query('select * from payroll_signature_steps where request_id=$1', [endRequest])).rows
assert.equal(endSteps.length, 3)
await db.query('update payroll_signature_steps set opened_at=now() where request_id=$1', [endRequest])
const finishEnding = () => db.query('select payroll_finalize_role_signing($1,$2,$3,$4) as completed',
  [endRequest, `${employee}/${endRequest}-signed.pdf`, approvalSha, 'signed.pdf'])
for (const [index, step] of endSteps.entries()) {
  await db.query('select payroll_accept_role_signature($1,$2,$3,$4,$5)',
    [step.id, step.employee_id, sha, 'x'.repeat(660), JSON.stringify({ signature_sha256: String(index).repeat(64) })])
  assert.equal((await db.query('select count(*)::int as total from payroll_signing_requests where document_id=$1', [renewal])).rows[0].total, 0)
}
assert.equal((await finishEnding()).rows[0].completed, true)
assert.equal((await finishEnding()).rows[0].completed, false)
const renewalRequests = (await db.query('select status,evidence from payroll_signing_requests where document_id=$1', [renewal])).rows
assert.equal(renewalRequests.length, 1)
assert.equal(renewalRequests[0].status, 'sent')
assert.equal(renewalRequests[0].evidence.approval_appendix, 'B9')
assert.equal(renewalRequests[0].evidence.source_sha256, renewalSha)
assert.deepEqual((await db.query('select document_type,lifecycle_state from payroll_employee_documents where id=$1', [ending])).rows[0],
  { document_type: 'termination', lifecycle_state: 'signed' })
await db.close()
console.log('HPP a DPP: kontrola spisu valné hromady, tři podpisy, uzamčení PDF a kompatibilita dodatku prošly.')
