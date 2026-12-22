import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { signatureEmail, signedCopyEmail } from '../backend/supabase/functions/signature-email-notifications/email.mjs';
const { PGlite } = await import(process.env.SIGNATURE_TEST_PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
const id = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2,'0')}`;
await db.exec(`
create role anon; create role authenticated; create role service_role;
create schema vault; create schema cron;
create table vault.secrets(name text); create table vault.decrypted_secrets(name text,decrypted_secret text);
create function vault.create_secret(text,text) returns void language plpgsql as $$begin insert into vault.decrypted_secrets values($2,$1);end$$;
create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
create table employees(id uuid primary key);
create table approval_cases_v71(id uuid primary key,title text,state text);
create table approval_steps_v71(case_id uuid,assigned_employee_id uuid,step_kind text,status text,assigned_role text);
create table payroll_employee_documents(id uuid primary key,title text,lifecycle_state text);
create table payroll_signing_requests(id uuid primary key,document_id uuid,employee_id uuid,role_signing bool,status text,expires_at timestamptz);
create table payroll_signature_steps(id uuid primary key,request_id uuid,employee_id uuid,signer_role text,signed_at timestamptz);
insert into employees values ('${id(1)}'),('${id(2)}'),('${id(3)}');
`);
await db.exec(await readFile(new URL('../database/signature_email_notifications_v80.sql', import.meta.url), 'utf8'));
await db.exec(`
insert into approval_cases_v71 values ('${id(4)}','Směrnice','waiting_signature');
insert into approval_steps_v71 values ('${id(4)}','${id(1)}','sign','pending','chair'),
 ('${id(4)}','${id(2)}','sign','pending','director'),('${id(4)}','${id(3)}','approve','pending',null);
insert into payroll_employee_documents values ('${id(5)}','Dodatek č. 2','sent_for_signature'),('${id(8)}','Prohlášení','sent_for_signature');
insert into payroll_signing_requests values ('${id(6)}','${id(5)}','${id(1)}',true,'sent',now()+interval '1 day'),
 ('${id(7)}','${id(8)}','${id(3)}',false,'prepared',null);
insert into payroll_signature_steps values ('${id(9)}','${id(6)}','${id(1)}','employee',null),
 ('${id(10)}','${id(6)}','${id(1)}','employer_chair',null),('${id(11)}','${id(6)}','${id(2)}','employer_director',null);
update payroll_signing_requests set status='opened' where id='${id(7)}';
`);
const grouped = (await db.query('select * from signature_email_notifications')).rows;
assert.equal(grouped.length,5);
assert.equal(grouped.filter(row=>row.workflow_id===id(6)&&row.employee_id===id(1)).length,1);
const got = (await db.query('select * from pending_signature_email_details where employee_id=$1 and workflow_id=$2',[id(1),id(6)])).rows[0];
assert.deepEqual(got.roles,['Za zaměstnance','Za OLMIKA jako předseda sboru jednatelů']);
assert.equal((await db.query('select * from claim_signature_emails()')).rows.length,0);
await db.exec("update signature_email_notifications set next_attempt_at=now()-interval '1 minute'");
assert.equal((await db.query('select * from claim_signature_emails()')).rows.length,5);
assert.equal((await db.query('select * from claim_signature_emails()')).rows.length,0);
await db.exec("update approval_cases_v71 set state='cancelled'");
assert.equal((await db.query("select * from pending_signature_email_details where source='approval'")).rows.length,0);
const common = { title:'<img onerror=alert(1)>', roles:got.roles, appUrl:'https://olvend.onrender.com' };
const noDate = signatureEmail(common);
assert.ok(noDate.html.includes('&lt;img'));
assert.ok(!noDate.html.includes('Podepište do'));
assert.ok(noDate.text.includes('https://olvend.onrender.com/mobile.html?section=podpisy'));
assert.ok(signatureEmail({...common,expiresAt:'2026-12-22T15:00:00Z'}).html.includes('16:00'));
const copy = signedCopyEmail('<script>')
assert.ok(copy.html.includes('&lt;script&gt;'))
assert.ok(!copy.text.includes('Podepište'))

// A final copy is queued only after the two parties finish all required steps.
await db.exec(`
alter table approval_cases_v71 add column case_type text, add column subject_employee_id uuid, add column completed_at timestamptz;
alter table approval_steps_v71 add column document_id uuid, add column id uuid,
  add column document_sha256_at_action text, add column signature_evidence_id uuid;
create table approval_signature_evidence_v72(id uuid,step_id uuid,case_id uuid,document_id uuid,employee_id uuid,
  document_sha256 text,used_at timestamptz,revoked_at timestamptz);
create table approval_events_v71(case_id uuid,event_type text,note text,metadata jsonb);
`)
await db.exec(await readFile(new URL('../database/approval_signed_copy_delivery_v91.sql', import.meta.url), 'utf8'))
await db.exec(`
insert into approval_cases_v71 values ('${id(20)}','Výkon funkce','waiting_signature','board_contract','${id(1)}',null);
insert into approval_steps_v71 values
 ('${id(20)}','${id(1)}','sign','signed','Za sebe','${id(21)}','${id(22)}','source-hash','${id(23)}'),
 ('${id(20)}','${id(2)}','sign','pending','Za OLMIKA','${id(21)}','${id(24)}',null,null);
insert into approval_signature_evidence_v72 values
 ('${id(23)}','${id(22)}','${id(20)}','${id(21)}','${id(1)}','source-hash',now(),null);
update signature_email_notifications set status='cancelled' where workflow_id='${id(20)}';
`)
const copies = () => db.query("select employee_id,status from signature_email_notifications where source='approval_copy' order by employee_id").then(result => result.rows)
assert.deepEqual(await copies(), [])
await db.exec(`update approval_cases_v71 set state='completed',completed_at=now() where id='${id(20)}';`)
assert.deepEqual(await copies(), [])
await db.exec(`
update approval_cases_v71 set state='waiting_signature' where id='${id(20)}';
update approval_steps_v71 set status='signed',document_sha256_at_action='source-hash',signature_evidence_id='${id(25)}' where id='${id(24)}';
insert into approval_signature_evidence_v72 values
 ('${id(25)}','${id(24)}','${id(20)}','${id(21)}','${id(2)}','source-hash',now(),null);
update approval_cases_v71 set state='completed',completed_at=now() where id='${id(20)}';
update approval_cases_v71 set state='completed' where id='${id(20)}';
`)
assert.deepEqual(await copies(), [{ employee_id:id(1), status:'queued' }, { employee_id:id(2), status:'queued' }])
assert.equal((await db.query("select count(*)::int as n from signature_email_notifications where source='approval' and workflow_id=$1 and status='cancelled'",[id(20)])).rows[0].n,1)
await db.exec(`update signature_email_notifications set status='sent',provider_message_id='message-id' where source='approval_copy' and employee_id='${id(1)}';`)
const { rows: audit } = await db.query('select event_type,metadata from approval_events_v71 where case_id=$1 order by event_type',[id(20)])
assert.deepEqual(audit, [{ event_type:'signed_copy_queued', metadata:null },{ event_type:'signed_copy_sent', metadata:{ recipient_employee_id:id(1) } }])
const { rows: security } = await db.query("select has_table_privilege('authenticated','public.approval_signed_copy_details_v91','select') as allowed")
assert.equal(security[0].allowed,false)
await db.close();
console.log('Notification tests: all flows, per-recipient deduplication, delayed dequeue, cancellation, completed copies, access restrictions, audit status and safe rendering passed.');
