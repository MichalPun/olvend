import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const person = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const other = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
const admin = 'cccccccc-cccc-cccc-cccc-cccccccccccc'
const inactive = 'dddddddd-dddd-dddd-dddd-dddddddddddd'
const dpp = '77015295-1f59-48a2-ac1c-c290abfaf612'
const second = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'
const hpp = 'ffffffff-ffff-ffff-ffff-ffffffffffff'

test('měsíční plán DPP, evidence skutečné práce, přelom roku a omezení přístupu', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth;
      create function auth.uid() returns uuid language sql as $$ select current_setting('fixture.actor')::uuid $$;
      create function public.security_active_employee() returns boolean language sql as $$ select auth.uid() <> '${inactive}'::uuid $$;
      create function public.has_payroll_card_access() returns boolean language sql as $$ select auth.uid() in ('${admin}'::uuid,'${inactive}'::uuid) $$;
      create table public.employees(id uuid primary key, auth_user_id uuid, name text, surname text, active boolean);
      insert into public.employees values ('${person}','${person}','Test','DPP',true), ('${other}','${other}','Test','Jiná osoba',true),
        ('${admin}','${admin}','Test','Admin',true), ('${inactive}','${inactive}','Test','Neaktivní',false);
      create table public.payroll_employment_contracts(id uuid primary key, employee_id uuid, employment_kind text,
        version_group_id uuid, version_no int, valid_from date, valid_to date, signed_on date, record_state text, job_title text);
      insert into public.payroll_employment_contracts values
        ('${dpp}','${person}','dpp',null,1,'2024-01-01',null,'2024-01-01','locked','Operátor'),
        ('${second}','${person}','dpp',null,1,'2024-01-01',null,'2024-01-01','locked','Druhá dohoda'),
        ('${hpp}','${person}','hpp',null,1,'2024-01-01',null,'2024-01-01','locked','HPP');
      create table public.route_plans(id bigint primary key, planned_employee_id uuid, planning_date date, title text,
        execution_status text, route_payload jsonb);
      create table public.payroll_route_plan_times(route_id bigint, employee_id uuid, work_date date, planned_minutes integer);
      create table public.payroll_day_allocations(source_type text, source_id bigint, employee_id uuid, work_date date, contract_id uuid);
      create table public.payroll_contract_time_entries(employee_id uuid, contract_id uuid, work_date date, minutes int,
        source_type text, source_id text, note text, updated_by uuid, unique (contract_id,work_date,source_type,source_id));
      insert into public.route_plans values
        (1,'${person}','2025-01-05','A','done','{"route_time_budget":{"estimated_total_minutes":500.12}}'),
        (2,'${person}','2025-01-06','B','assigned','{"route_time_budget":{"estimated_total_minutes":410}}'),
        (3,'${person}','2025-01-07','C','cancelled','{"route_time_budget":{"estimated_total_minutes":900}}'),
        (4,'${person}','2025-01-08','D','done','{}'),
        (5,'${person}','2025-02-01','E','done','{"route_time_budget":{"estimated_total_minutes":300}}'),
        (6,'${person}','2025-01-10','F','assigned','{}'),
        (7,'${person}','2025-01-13','G','done','{"route_time_budget":{"estimated_total_minutes":90}}');
      insert into public.payroll_route_plan_times values (1,'${person}','2025-01-05',545);
      insert into public.payroll_day_allocations values ('route',1,'${person}','2025-01-05','${dpp}'),
        ('route',7,'${person}','2025-01-13','${hpp}'), ('vacation',1,'${person}','2025-01-05','${dpp}');
      insert into public.payroll_contract_time_entries values
        ('${person}','${second}','2025-01-04',120,'import','employee record',null,null),
        ('${person}','${dpp}','2024-12-31',500,'import','employee record',null,null),
        ('${person}','${hpp}','2025-01-05',600,'import','employee record',null,null);
    `)
    await db.exec(await readFile(new URL('../database/payroll_dpp_planning.sql', import.meta.url), 'utf8'))
    assert.equal((await db.query('select starts_on::text from public.payroll_dpp_planning_people')).rows[0].starts_on, '2027-01-01')
    await db.exec(`update public.payroll_dpp_planning_people set starts_on = '2024-01-01';
      set role authenticated; set fixture.actor = '${admin}';`)
    const overview = async (date = '2025-01-05') =>
      (await db.query('select public.payroll_dpp_planning_overview($1) as value', [date])).rows[0].value
    const mark = (id, day, value) => db.query('select public.payroll_set_dpp_route_mark($1,$2,$3,$4)', [id, person, day, value])
    const record = (contract, day, minutes) => db.query('select public.payroll_record_dpp_actual($1,$2,$3,$4)', [contract, day, minutes, 'Schválená docházka'])

    assert.equal((await overview()).people[0].actual_minutes, 120)
    assert.equal((await overview()).people[0].unconfirmed_days, 1)
    await mark(2, '2025-01-06', true)
    await mark(4, '2025-01-08', true)
    await mark(5, '2025-02-01', true)
    await assert.rejects(mark(3, '2025-01-07', true), /Trasa už v tomto plánu není/)
    const before = (await overview()).people[0]
    assert.equal(before.planned_minutes, 955)
    assert.equal(before.missing_plan, 1)
    assert.equal(before.unmarked, 1)
    assert.equal(before.unconfirmed_days, 3)

    await record(dpp, '2025-01-05', 470)
    await record(dpp, '2025-01-05', 480)
    await assert.rejects(record(second, '2025-01-04', 15), /jiný záznam práce/)
    await assert.rejects(record(hpp, '2025-01-05', 10), /podepsaná DPP/)
    await assert.rejects(record(dpp, '2099-01-05', 10), /skutečný den/)
    const after = await overview()
    assert.equal(after.people[0].planned_minutes, 955)
    assert.equal(after.people[0].actual_minutes, 600)
    assert.equal(after.people[0].unconfirmed_days, 2)
    assert.equal(after.people[0].agreements.find(row => row.id === dpp).minutes, 480)
    assert.equal((await overview('2025-02-07')).people[0].planned_minutes, 300)
    assert.equal((await overview('2024-12-31')).people[0].actual_minutes, 500)
    await record(dpp, '2025-01-05', 0)
    assert.equal((await overview()).people[0].actual_minutes, 120)
    await assert.rejects(db.query('select * from public.payroll_dpp_route_marks'), /permission denied/)

    await db.exec(`reset role; update public.route_plans set planned_employee_id = '${other}' where id = 2; set role authenticated;`)
    assert.equal((await overview()).people[0].planned_minutes, 545)
    await db.exec(`set fixture.actor = '${person}';`)
    assert.deepEqual(await overview(), { people: [], routes: [] })
    await assert.rejects(mark(1, '2025-01-05', true), /Přístup odepřen/)
    await db.exec(`set fixture.actor = '${inactive}';`)
    assert.deepEqual(await overview(), { people: [], routes: [] })
    await assert.rejects(record(dpp, '2025-01-05', 20), /Přístup odepřen/)
    await db.exec('set role anon;')
    await assert.rejects(overview(), /permission denied/)
  } finally {
    await db.close()
  }
})
