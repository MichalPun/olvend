import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const { PGlite } = await import(process.env.SPARE_PGLITE_MODULE || '@electric-sql/pglite')
const db = new PGlite()
const buyer = '00000000-0000-0000-0000-000000000001'
const manager = '00000000-0000-0000-0000-000000000002'
const key = (n) => '10000000-0000-0000-0000-' + String(n).padStart(12, '0')

await db.exec(`
  create role anon; create role authenticated;
  create table employees(id uuid primary key, name text, surname text, active boolean, auth_user_id uuid);
  create table purchase_suppliers(id bigint primary key, name text, active boolean);
  create table stock_locations(id bigint primary key, location_type text, name text, active boolean);
  create table technical_jobs(id bigint primary key, title text, active boolean, status text, assigned_employee_id uuid);
  create table service_requests (like technical_jobs including all);
  create table products(id bigint primary key, name text, sku text, base_unit text, purchase_price numeric, product_category text, active boolean);
  create table stock_location_balances(product_id bigint, stock_location_id bigint, quantity_on_hand numeric, reserved_quantity numeric);
  create table purchase_product_profiles(product_id bigint, supplier_id bigint, active boolean, target_stock_quantity numeric);
  create table approval_cases_v71(id uuid primary key, case_number bigint, title text, state text, case_type text,
    currency text, amount_ex_vat numeric, recurring_12m_ex_vat numeric);
  create table purchase_orders(id bigint generated always as identity primary key, supplier_id bigint, order_scope text,
    status text, order_date date, received_stock_location_id bigint, note text, created_by uuid,
    invoice_number text, delivery_note_number text, document_type text default 'invoice');
  create table purchase_order_items(id bigint generated always as identity primary key, purchase_order_id bigint,
    product_id bigint, ordered_quantity numeric, received_quantity numeric default 0,
    unit_cost numeric, unique (purchase_order_id, product_id));
  create function current_employee_id() returns uuid language sql stable as $$
    select nullif(current_setting('app.employee_id',true),'')::uuid
  $$;
  create function has_manager_access() returns boolean language sql stable as $$
    select current_employee_id()='${manager}'::uuid
  $$;
  create function security_assert_active_employee() returns void language plpgsql as $$
  begin if current_employee_id() is null then raise exception 'inactive employee'; end if; end $$;
  insert into employees values ('${buyer}','Technik','A',true,'${buyer}'),('${manager}','Vedoucí','B',true,'${manager}');
  insert into purchase_suppliers values (1,'Dodavatel 1',true),(2,'Dodavatel 2',true);
  insert into stock_locations values (1,'warehouse','Technický sklad',true),(2,'warehouse','Druhý sklad',true);
  insert into service_requests values (1,'Servis A',true,'blocked','${buyer}');
  insert into technical_jobs values (1,'Zakázka B',true,'closed','${buyer}');
  insert into products values (1,'První díl','D1','ks',100,'spare_part',true),(2,'Druhý díl','D2','ks',100,'spare_part',true);
  insert into purchase_product_profiles values (1,1,true,5),(2,1,true,2);
  insert into stock_location_balances values (1,1,1,0),(2,1,0,0);
`)
await db.exec(await readFile(new URL('../database/spare_parts_purchase_budget_v78.sql', import.meta.url), 'utf8'))
await db.exec(`create or replace function public.spare_purchase_month_v78() returns date language sql stable as $$
  select current_setting('app.test_month')::date
$$;`)
await db.query("select set_config('app.test_month','2027-01-01',false)")

async function actor(id) {
  await db.query("select set_config('app.employee_id',$1,false)", [id])
}
async function configure(limit, orderLimit = 3000) {
  await db.query("select spare_purchase_configure_v78(date '2027-01-01',date '2027-02-01',$1,$2,$3::uuid[],array[1]::bigint[],'Schválení vedení')",
    [limit, orderLimit, '{' + buyer + '}'])
}
async function submit(n, { product = 1, cost = 2000, quantity = 1, supplier = 1, purpose = 'stock', job = null, service = null } = {}) {
  const { rows } = await db.query('select spare_purchase_submit_v78($1,$2,1,$3,$4,$5,$6,$7::jsonb) result',
    [key(n),supplier,purpose,job,service,'Doplnění nebo oprava',JSON.stringify([{ product_id: product, quantity, unit_net: cost }])])
  return rows[0].result
}
async function usage() {
  const { rows } = await db.query('select * from spare_purchase_usage_v78(spare_purchase_month_v78())')
  return Object.values(rows[0]).map(Number)
}

await actor(buyer)
const inactive = await submit(1)
assert.equal(inactive.status,'draft')
assert.match(inactive.reasons.join(' '),/čeká na schválení/)
assert.deepEqual(await usage(),[0,0])
await assert.rejects(() => configure(10000),/pouze vedení/)

await actor(manager)
await configure(10000)
await db.query("select spare_purchase_decide_v78($1,'cancel','Test storna')", [inactive.order_id])
await actor(buyer)
const stock = await submit(2)
assert.equal(stock.status,'ordered')
assert.deepEqual(await submit(2),stock)
assert.deepEqual(await usage(),[2000,0])
const combined = await submit(3)
assert.equal(combined.status,'draft')
assert.match(combined.reasons.join(' '),/Související nákupy/)
await assert.rejects(() => db.query("update purchase_orders set status='ordered' where id=$1",[combined.order_id]),/řízený nákup/)
await assert.rejects(() => db.query("select spare_purchase_decide_v78($1,'release','Vlastní schválení')",[combined.order_id]),/jiná osoba/)
await assert.rejects(() => db.query('update purchase_order_items set unit_cost=1 where purchase_order_id=$1',[stock.order_id]),/při příjmu/)

const repair = await submit(4,{ product:2,cost:500,purpose:'repair',service:1 })
assert.equal(repair.status,'ordered')
await assert.rejects(() => submit(5,{ product:2,purpose:'repair',job:1 }),/otevřený servisní zásah/)
await db.query('update purchase_order_items set received_quantity=1 where purchase_order_id=$1',[stock.order_id])
await db.query("update purchase_orders set status='received' where id=$1",[stock.order_id])
assert.deepEqual(await usage(),[2500,2000])
await assert.rejects(() => db.query("select spare_purchase_decide_v78($1,'cancel','Přijato')", [stock.order_id]),/bez příjmu/)
const noBudget = await submit(6,{product:2,cost:7600})
assert.equal(noBudget.status,'draft')
assert.match(noBudget.reasons.join(' '),/překročil strop rozpočtu za celé období/)
await actor(manager)
await assert.rejects(() => db.query("select spare_purchase_decide_v78($1,'release','Výjimka')",[noBudget.order_id]),/dostatečného rozpočtu pro celé období/)
await configure(10500)
await db.query("select spare_purchase_decide_v78($1,'release','Výjimka schválena')",[noBudget.order_id])
assert.deepEqual(await usage(),[10100,2000])
await db.query("select spare_purchase_decide_v78($1,'cancel','Dodavatel potvrdil storno')",[noBudget.order_id])
assert.deepEqual(await usage(),[2500,2000])

await actor(buyer)
const noProfile = await submit(7,{product:1,cost:100,supplier:2,quantity:8})
assert.equal(noProfile.status,'draft')
assert.match(noProfile.reasons.join(' '),/cílový stav/)
assert.match(noProfile.reasons.join(' '),/Dodavatel/)
const { rows } = await db.query('select spare_purchase_workspace_v78(spare_purchase_month_v78()) data')
assert.equal(rows[0].data.manager,false)
assert.equal(rows[0].data.availability.find((row) => row.product_id===2).incoming,1)
assert.equal(rows[0].data.availability.find((row) => row.product_id===2).recorded,true)
assert.equal(rows[0].data.budget.limit_net,10500)
assert.equal(rows[0].data.changes.length,0)
await actor(manager)
await assert.rejects(() => db.query(
  "select spare_purchase_configure_v78(date '2027-02-01',date '2027-03-01',10000,3000,$1::uuid[],array[1]::bigint[],'Překryv')",
  ['{' + buyer + '}']), /již existuje jiný rozpočet/)
await actor(buyer)
await db.query("select set_config('app.test_month','2027-02-01',false)")
const nextMonth = await submit(8, { product:2,cost:2000 })
assert.equal(nextMonth.status,'ordered')
const runout = await submit(9, { product:1,cost:6500 })
assert.match(runout.reasons.join(' '),/překročil strop rozpočtu za celé období/)
const february = (await db.query('select spare_purchase_workspace_v78(spare_purchase_month_v78()) data')).rows[0].data
assert.equal(february.usage.committed,4500)
assert.equal(february.month_usage.committed,2000)
assert.equal(february.budget.month_start,'2027-01-01')
assert.equal(february.budget.month_end,'2027-02-01')
await actor(manager)
await configure(12000)
assert.equal((await db.query('select spare_purchase_workspace_v78(spare_purchase_month_v78()) data')).rows[0].data.budget.limit_net,12000)
await db.close()
console.log('Spare purchase budget integration checks passed.')
