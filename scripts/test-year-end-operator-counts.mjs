import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite')

test('operátor dokončí vlastní soupis, sklad a cizí údaje zůstanou vyhrazené', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $uid$
        select nullif(current_setting('app.actor',true),'')::uuid
      $uid$;
      create table public.employees(id uuid primary key,auth_user_id uuid,active boolean,role text);
      create table public.stock_locations(id bigint primary key,name text,active boolean,location_type text,vehicle_id bigint);
      create table public.vehicles(id bigint primary key,name text,plate text,active boolean);
      create table public.locations(id bigint primary key,name text);
      create table public.machines(id bigint primary key,evidence_number integer,name text,status text,location_id bigint,active boolean);
      create table public.machine_planogram_slots(machine_id bigint,current_units numeric,active boolean);
      create table public.machine_coffee_containers(machine_id bigint,current_quantity numeric,active boolean);
      create table public.products(id bigint primary key,name text,sku text,base_unit text,product_category text,usage_type text);
      create table public.stock_location_balances(stock_location_id bigint,product_id bigint,quantity_on_hand numeric);
      create table public.stock_year_end_snapshots(balance_on date primary key,cutoff_at timestamptz,captured_at timestamptz,evidence jsonb);
      create table public.shift_plans(id bigint primary key,status text);
      create table public.shift_plan_days(shift_plan_id bigint, employee_id uuid,vehicle_id bigint,status text,shift_type text,plan_date date);
      create table public.attendance_days(id bigint primary key,employee_id uuid,vehicle_id bigint,actual_start timestamptz,actual_end timestamptz,status text);
      create table public.vehicle_operation_logs(attendance_day_id bigint,employee_id uuid,vehicle_id bigint,status text,ended_at timestamptz,log_date date);

      insert into public.employees values
        ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001',true,'admin'),
        ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002',true,'operator'),
        ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000003',true,'operator');
      insert into public.stock_locations values (1,'BLUČINA',true,'warehouse',null),
        (2,'Auto A',true,'vehicle',1),(3,'Auto B',true,'vehicle',2),(4,'Auto C',true,'vehicle',3);
      insert into public.vehicles values (1,'Auto A','A',true),(2,'Auto B','B',true),(3,'Auto C','C',true);
      insert into public.machines values (1,124,'Automat','ok',null,true);
      insert into public.products values (1,'Bageta','T1','ks','food_ready',null),(2,'Voda','T2','ks','beverage_ready',null);
      insert into public.shift_plans values (1,'published'),(2,'draft');
      insert into public.shift_plan_days values
        (1,'00000000-0000-4000-8000-000000000002',1,'published','operator','2027-01-04'),
        (2,'00000000-0000-4000-8000-000000000002',2,'published','operator','2027-01-04'),
        (1,'00000000-0000-4000-8000-000000000003',2,'published','operator','2027-01-04');
      insert into public.attendance_days values (1,'00000000-0000-4000-8000-000000000002',3,now(),null,'open');
      insert into public.vehicle_operation_logs values
        (1,'00000000-0000-4000-8000-000000000002',3,'open',null,'2027-01-04');
      insert into public.stock_year_end_snapshots values ('2026-12-31','2026-12-31 23:00Z','2026-12-31 23:00Z',
        '{"machines":[{"id":1}],"balances":[{"stock_location_id":1,"product_id":1,"quantity_on_hand":5},{"stock_location_id":2,"product_id":1,"quantity_on_hand":9}]}');
    `)
    for (const migration of ['inventory_year_end_2026.sql', 'inventory_year_end_operator_counts_2026.sql', 'inventory_year_end_cutoff_adjustments_2026.sql']) {
      await db.exec(await readFile(new URL('../database/' + migration, import.meta.url), 'utf8'))
    }
    await db.exec(`
      insert into public.stock_year_end_cutoff_adjustments_2026 (location_id,movement_id,product_id,quantity_delta,source_label)
      values (1,101,1,-2,'Prosincový výdej'),(1,102,2,4,'Vratka do Blučiny');
      insert into public.stock_location_balances values (1,1,7),(1,2,4);
    `)
    const run = async (sql, params) => (await db.query(sql, params)).rows[0].result
    const read = id => run('select public.stock_year_end_2026($1) as result', [id])
    const save = (id, updatedAt, count, odometer, completed) =>
      run("select public.save_stock_year_end_2026($1,$2,$3,now(),$4,'',$5) as result",
        [id, updatedAt, JSON.stringify(count), odometer, completed])
    const actor = '00000000-0000-4000-8000-000000000002'
    await db.exec(`set role authenticated; set app.actor='${actor}'`)
    const overview = await read(null)
    assert.equal(overview.can_admin, false)
    assert.deepEqual(overview.sheets.map(sheet => sheet.id), [2, 4])
    assert.deepEqual(overview.review_machines, [])
    assert.equal(overview.machine_count, null)
    await assert.rejects(read(1), /není pro vaše vozidlo/)
    await assert.rejects(read(3), /není pro vaše vozidlo/)
    await assert.rejects(save(3, null, {}, 150000, true), /není pro vaše vozidlo/)
    await assert.rejects(db.query('select public.stock_year_end_2026(null,true)'), /dostupná správcům/)
    await assert.rejects(db.query('select public.stock_year_end_vehicle_access_2026($1,2)', [actor]), /permission denied/)
    const planned = await read(2)
    assert.equal(planned.items[0].product_category, 'food_ready')
    assert.equal(planned.items[0].book_quantity, 9)
    assert.deepEqual(planned.comparison_adjustments, [])
    await assert.rejects(db.query('select * from public.stock_year_end_cutoff_adjustments_2026'), /permission denied/)
    await assert.rejects(save(2, planned.updated_at, {1:8}, null, true), /tachometr/)
    await assert.rejects(save(2, planned.updated_at, {}, 91000, true), /všechny položky/)
    const saved = await save(2, planned.updated_at, {1:0,2:4}, 91000, true)
    assert.equal(saved.completed, true)
    assert.equal(saved.editable, false)
    assert.equal(saved.odometer, 91000)
    assert.deepEqual(saved.quantities, {'1':0,'2':4})
    assert.equal(saved.items[1].product_category, 'beverage_ready')
    await assert.rejects(save(2, saved.updated_at, {1:1}, 91001, true), /už je dokončena/)
    assert.equal((await read(4)).editable, true)
    await db.exec("reset role; set app.actor='00000000-0000-4000-8000-000000000001'; set role authenticated")
    const admin = await read(null)
    assert.equal(admin.sheets.length, 4)
    assert.equal(admin.review_machines.length, 1)
    assert.equal((await read(2)).counted_by_employee_id, actor)
    const original = await run('select public.stock_year_end_2026(null,true) as result')
    assert.equal(original.evidence.machines.length, 1)
    assert.equal(original.evidence.balances.find(balance => balance.stock_location_id === 1).quantity_on_hand, 5)
    const warehouse = await read(1)
    assert.deepEqual(warehouse.comparison_adjustments, [
      { source_label: 'Prosincový výdej', quantity: -2, unit: 'ks' },
      { source_label: 'Vratka do Blučiny', quantity: 4, unit: 'ks' },
    ])
    assert.deepEqual(warehouse.items.map(({ id, book_quantity, snapshot_quantity, adjustment_quantity }) =>
      [id, book_quantity, snapshot_quantity, adjustment_quantity]), [[1, 3, 5, -2], [2, 4, null, 4]])
    await assert.rejects(save(1, warehouse.updated_at, {1:3}, null, true), /všechny položky/)
    const finalWarehouse = await save(1, warehouse.updated_at, {1:3,2:4}, null, true)
    assert.equal(finalWarehouse.completed, true)
    assert.deepEqual(finalWarehouse.quantities, {'1':3,'2':4})
  } finally {
    await db.close()
  }
})
