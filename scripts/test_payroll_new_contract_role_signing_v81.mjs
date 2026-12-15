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
  create table approval_cases_v71(id uuid, case_number bigint, title text, case_type text, policy_code text,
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
await db.close()
console.log('HPP a DPP: kontrola spisu valné hromady, tři podpisy, uzamčení PDF a kompatibilita dodatku prošly.')
