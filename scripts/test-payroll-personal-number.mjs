import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const { PGlite } = await import(process.env.PAYROLL_TEST_PGLITE_MODULE || '@electric-sql/pglite')
const db = new PGlite()
const migration = await readFile(new URL('../database/payroll_personal_number.sql', import.meta.url), 'utf8')
await db.exec(`
  create role anon;
  create role authenticated;
  create table public.employees (id integer primary key);
  create table public.payroll_employee_profiles (
    employee_id integer primary key references public.employees(id),
    personal_number text unique, note text
  );
  insert into public.employees values (1), (2), (3), (4);
  insert into public.payroll_employee_profiles values (1, '01', null), (2, '00018', null), (3, null, null);
`)
await db.exec(migration)
const number = async id => (await db.query(
  'select personal_number from public.payroll_employee_profiles where employee_id=$1', [id]
)).rows[0]?.personal_number

assert.equal(await number(1), '01')
assert.equal(await number(2), '00018')
assert.equal(await number(3), '19')
await db.exec('insert into public.employees values (5)')
assert.equal(await number(5), '20')
await db.exec(`
  insert into public.payroll_employee_profiles (employee_id, note) values (5, 'updated')
  on conflict (employee_id) do update set note=excluded.note
`)
assert.equal(await number(5), '20')
await assert.rejects(db.exec("insert into public.payroll_employee_profiles values (4, '99', null)"), /OLVEND automaticky/)
await assert.rejects(db.exec("update public.payroll_employee_profiles set personal_number='99' where employee_id=5"), /OLVEND automaticky/)
await assert.rejects(db.exec('update public.payroll_employee_profiles set employee_id=4 where employee_id=5'), /vázané na zaměstnance/)
await db.exec('insert into public.payroll_employee_profiles (employee_id) values (4)')
assert.equal(await number(4), '21')

await db.exec(migration)
await db.exec('insert into public.employees values (6)')
assert.equal(await number(6), '22')
await db.exec("select setval('public.payroll_personal_number_seq',99,false)")
await db.exec('insert into public.employees values (7),(8)')
assert.equal(await number(7), '99')
assert.equal(await number(8), '100')
await db.close()

console.log('Osobní čísla se přidělují automaticky, zůstávají stejná při uložení a nelze je ručně změnit.')
