import assert from 'node:assert/strict'
import fs from 'node:fs'

const mobile = fs.readFileSync(new URL('../mobile.html', import.meta.url), 'utf8')
const migration = fs.readFileSync(new URL('../database/confirm_manual_loads_negative_stock_v75.sql', import.meta.url), 'utf8')

const movementStart = mobile.indexOf('async function moveStockPreservingBatches')
const movementEnd = mobile.indexOf('async function applyStockMovementsAtomically', movementStart)
assert.ok(movementStart >= 0 && movementEnd > movementStart, 'Chybí sestavení skladových pohybů.')
const movement = mobile.slice(movementStart, movementEnd)

assert.match(movement, /batch_id: persistedBatchId \|\| null/,
  'Záporný zbytek připravené nakládky musí zachovat vybranou šarži a expiraci.')
assert.match(movement, /allow_negative_source: true/,
  'Záporný zbytek nakládky musí databázi výslovně povolit záporný zdroj.')

assert.match(migration, /create or replace function public\.apply_stock_movements_v13/)
assert.match(migration, /v_reference_type = 'mobile_stock_request'/)
assert.match(migration, /v_movement_type = 'load_vehicle'/)
assert.match(migration, /target_location\.vehicle_id = request\.vehicle_id/)
assert.match(migration, /source_location\.location_type = 'warehouse'/)
assert.match(migration, /target_location\.location_type = 'vehicle'/)
assert.match(migration, /coalesce\(item\.prepared_product_id, item\.product_id\) = v_product_id/,
  'Databáze musí doplnit šarži z dokladu i starší cachované verzi mobilu.')
assert.match(migration, /coalesce\(\(movement_row->>'allow_negative_source'\)::boolean, false\)/)
assert.doesNotMatch(migration, /or v_movement_type in \('fill_machine', 'waste', 'return'\)/,
  'Výjimka nesmí otevřít záporné stavy pro doplnění, odpisy ani vratky.')

console.log('OK: Ruční nakládka může evidovat záporný sklad, ale zachová šarži a je omezena na sklad → vlastní vozidlo.')
