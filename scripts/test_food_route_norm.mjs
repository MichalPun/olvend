import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

const planner = read('routes-create.html')
const mobile = read('mobile.html')
const detail = read('routes-detail.html')
const dashboard = read('dashboard.html')
const forecastSql = read('database/food_route_next_day_forecast_v67.sql')
const secondsSql = read('database/route_service_seconds_v67.sql')

assert.match(planner, /id="foodSecondsPerUnitInput"[^>]+value="17\.5"/)
assert.match(planner, /get_food_route_fill_forecast_v67/)
assert.match(planner, /planned_add_units/)
assert.match(planner, /food_forecast_generated_at/)
assert.match(planner, /nextPlanningDate\.setDate\(nextPlanningDate\.getDate\(\) \+ 1\)/)
assert.doesNotMatch(planner, /food_service_minutes/)

for (const source of [planner, mobile, detail, dashboard]) {
  assert.match(source, /estimated_service_seconds/)
}

assert.match(forecastSql, /Europe\/Prague/)
assert.match(forecastSql, /arrival_at - p_as_of_at/)
assert.match(forecastSql, /planned_add_units/)
assert.match(secondsSql, /route_plan_stops/)
assert.match(secondsSql, /estimated_service_seconds/)

console.log('Food route norm checks passed.')
