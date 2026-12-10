import assert from 'node:assert/strict'
import fs from 'node:fs'

const mobile = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const migration = fs.readFileSync(new URL('../database/confirm_ready_loads_negative_stock_v74.sql', import.meta.url), 'utf8')

const confirmationStart = mobile.indexOf('async function confirmReadyStockRequest(requestId)')
const confirmationEnd = mobile.indexOf('async function loadWholeVehicleForUnload', confirmationStart)
assert.ok(confirmationStart >= 0 && confirmationEnd > confirmationStart, 'Chybí funkce potvrzení připravené nakládky.')
const confirmation = mobile.slice(confirmationStart, confirmationEnd)

assert.match(confirmation, /supabase\.rpc\('confirm_prepared_mobile_stock_request_v74'/)
assert.doesNotMatch(confirmation, /applyStockRequestToInventory\(/, 'Připravenou nakládku nesmí potvrzovat stará klientská cesta.')
assert.doesNotMatch(confirmation, /from\('mobile_stock_request_items'\)\s*\.update/, 'Položky se nesmí uložit dřív než skladové pohyby.')

assert.match(migration, /create or replace function public\.confirm_prepared_mobile_stock_request_v74/)
assert.match(migration, /create or replace function public\.apply_prepared_vehicle_load_movements_v74/)
assert.match(migration, /revoke all on function public\.apply_prepared_vehicle_load_movements_v74\(jsonb\) from public, anon, authenticated/)
assert.match(migration, /location_type = 'warehouse'/)
assert.match(migration, /location_type = 'vehicle'/)
assert.match(migration, /'allow_negative_source', true/)
assert.match(migration, /package\.units_per_package/)
assert.match(migration, /v_request\.employee_id is distinct from v_actor/)
assert.match(migration, /'42', 10/)
assert.match(migration, /'143', 10/)
assert.match(migration, /where request_id = 728 and product_id = 42/)
assert.match(migration, /where id = 8367 and request_id = 728 and product_id = 143/)

console.log('OK: Připravená nakládka se potvrzuje serverově, po baleních a bez blokace mínusem skladu.')
