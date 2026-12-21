import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const employee = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const admin = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
const inactiveAdmin = 'ffffffff-ffff-ffff-ffff-ffffffffffff'
const contract = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
const settlement = 'dddddddd-dddd-dddd-dddd-dddddddddddd'

test('zmrazený plán určuje mzdové minuty, tabulky vyžadují aktivní mzdovou roli a schválené PDF dostane mobilní stav právě jednou', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth; create schema storage;
      create function auth.uid() returns uuid language sql as $$ select coalesce(nullif(current_setting('app.actor',true),''),'${admin}')::uuid $$;
      create function public.has_payroll_card_access() returns boolean language sql as $$ select auth.uid() in ('${admin}'::uuid, '${inactiveAdmin}'::uuid) $$;
      create function public.has_payroll_access() returns boolean language sql as $$ select auth.uid() = '${admin}'::uuid $$;
      create table public.employees(id uuid primary key, auth_user_id uuid, role text, permissions jsonb, active boolean);
      create function public.security_active_employee() returns boolean language sql stable security definer
      set search_path=pg_catalog,public as $$ select exists (
        select 1 from public.employees where auth_user_id=auth.uid() and active is true
      ) $$;
      grant select on public.employees to authenticated;
      insert into public.employees values ('${employee}', '${employee}', 'operator', '{}', true), ('${admin}', '${admin}', 'admin','{}',true),
        ('${inactiveAdmin}', '${inactiveAdmin}', 'admin','{}',false);
      create table public.route_plans(id bigint primary key, planned_employee_id uuid, planning_date date, route_payload jsonb, execution_status text);
      create table public.payroll_employment_contracts(id uuid primary key, employee_id uuid, valid_from date, valid_to date, employment_kind text, version_group_id uuid, record_state text, job_title text);
      insert into public.payroll_employment_contracts values ('${contract}', '${employee}', '2027-01-01', null, 'dpp', '${contract}', 'locked', 'Operátor');
      create table public.attendance_days(id bigint primary key, employee_id uuid, attendance_date date, day_type text, status text, approval_status text, payable_minutes integer);
      create table public.hr_requests(id bigint, employee_id uuid, date_from date, date_to date, status text, request_type text, start_time time, end_time time);
      create table storage.objects(bucket_id text, name text);
      create table storage.buckets(id text primary key,name text, public boolean,file_size_limit bigint,allowed_mime_types text[]);
      grant usage on schema auth,storage to authenticated;
      grant select on storage.objects to authenticated;
      alter table storage.objects enable row level security;
    `)
    await db.exec(await readFile(new URL('../database/payroll_payslips_v20.sql', import.meta.url), 'utf8'))
    await db.exec(await readFile(new URL('../database/payroll_settlement_v82.sql', import.meta.url), 'utf8'))
    await db.exec(`
      insert into public.route_plans values (9, '${employee}', '2027-01-04', '{"route_time_budget":{"estimated_total_minutes":360}}', 'assigned');
      update public.route_plans set route_payload = '{"route_time_budget":{"estimated_total_minutes":385}}' where id = 9;
      update public.route_plans set execution_status = 'in_progress' where id = 9;
      update public.route_plans set execution_status = 'done', route_payload = '{"route_time_budget":{"estimated_total_minutes":570}}' where id = 9;
      insert into public.attendance_days values (1,'${employee}','2027-01-04','work','approved','approved',220);
      insert into public.attendance_days values (2,'${employee}','2027-01-05','work','approved','approved',260);
    `)
    await assert.rejects(db.query(`select public.payroll_allocate_day('attendance',1,'2027-01-04','${contract}')`), /ověřený čas/)
    await assert.rejects(db.query(`select public.payroll_allocate_day('attendance',2,'2027-01-05','${contract}')`), /není pro tento zdroj/)
    const assigned = await db.query(`select (public.payroll_allocate_day('route',9,'2027-01-04','${contract}')).assigned_minutes as minutes`)
    assert.equal(assigned.rows[0].minutes, 385)
    const other = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'
    await db.exec(`insert into public.payroll_employment_contracts values ('${other}', '${employee}', '2027-01-01', null, 'dpp', '${other}', 'locked', 'Operátor druhý');`)
    const noOverwrite = `select public.payroll_allocate_day('route',9,'2027-01-04','${other}',null,true)`
    await assert.rejects(db.query(noOverwrite), /Změnu přiřazení zdroje je třeba ověřit/)
    assert.equal((await db.query('select contract_id from public.payroll_day_allocations where source_id = 9')).rows[0].contract_id, contract)

    await db.exec(`
      insert into public.payroll_settlements_2027 (id,employee_id,period_month,inputs,result,source_snapshot,prepared_by)
      values ('${settlement}','${employee}','2027-01-01','{}','{}','{}','${admin}');
      insert into storage.objects values ('payroll-payslips', '${employee}/2027-01-01/${settlement}.pdf');
    `)
    await assert.rejects(db.query(`select public.payroll_publish_generated_slip('${settlement}','${employee}','jiný.pdf','výplatnice.pdf',3)`), /Přístup odepřen/)
    const call = `select public.payroll_publish_generated_slip('${settlement}','${admin}','${employee}/2027-01-01/${settlement}.pdf','vyplatnice.pdf',35000) as id`
    assert.equal((await db.query(call)).rows[0].id, (await db.query(call)).rows[0].id)
    assert.deepEqual((await db.query('select employee_id,status,mime_type from public.payroll_payslips')).rows,
      [{ employee_id: employee, status: 'published', mime_type: 'application/pdf' }])
    assert.equal((await db.query("select has_function_privilege('authenticated','public.payroll_publish_generated_slip(uuid,uuid,text,text,bigint)','execute') as can_publish")).rows[0].can_publish, false)
    await assert.rejects(db.query("update public.payroll_payslips set status = 'draft'"), /opravnou uzávěrkou/)
    const privateTables = ['payroll_route_plan_times', 'payroll_day_allocations', 'payroll_settlements_2027']
    for (const table of privateTables) {
      assert.equal((await db.query("select has_table_privilege('anon', $1, 'select') as allowed", [`public.${table}`])).rows[0].allowed, false)
    }
    await db.exec(`set role authenticated; set app.actor = '${admin}';`)
    for (const table of privateTables) {
      assert.equal((await db.query(`select * from public.${table}`)).rows.length, 1)
    }
    await db.exec(`set app.actor = '${inactiveAdmin}';`)
    for (const table of privateTables) {
      assert.equal((await db.query(`select * from public.${table}`)).rows.length, 0)
    }
    await db.exec(`set app.actor = '${employee}';`)
    for (const table of privateTables) {
      assert.equal((await db.query(`select * from public.${table}`)).rows.length, 0)
    }
    assert.equal((await db.query('select id from public.payroll_payslips')).rows.length, 1)
    assert.equal((await db.query('select name from storage.objects')).rows.length, 1)
    assert.ok((await db.query('select public.acknowledge_my_payslip(1) as read_at')).rows[0].read_at)
    await db.exec("set app.actor = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';")
    assert.equal((await db.query('select id from public.payroll_payslips')).rows.length, 0)
    assert.equal((await db.query('select name from storage.objects')).rows.length, 0)
  } finally {
    await db.close()
  }
})
