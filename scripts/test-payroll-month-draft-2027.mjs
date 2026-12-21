import { test } from 'node:test'
import assert from 'node:assert/strict'
import { payrollMonthDraft2027 } from '../backend/supabase/functions/_shared/payroll/payroll-month-draft-2027.mjs'
import { accountingPayrollSummary2027 } from '../payroll-accounting-report-2027.mjs'

const month = '2027-01'
const base = {
  month,to:'2027-01-31',mealLimitCents:13_000,
  profile:{data_verified_at:'2026-12-01',tax_residency_code:'CZ',health_insurer_code:'111'},
  rawContracts:[{
    id:'hpp',job_title:'Hlavní technik',employment_kind:'hpp',pay_type:'monthly',base_amount:31000,
    record_state:'locked',signed_on:'2026-12-20',valid_from:'2027-01-01',work_pattern:'regular',
    schedule_days_per_week:5,weekly_hours:40,small_scale_employment:false,
  }],
  statements:[{id:'tax',status:'signed',signed_at:'2026-12-20',taxpayer_credit:true}],
  earlier:[],routes:[],snapshots:[],absences:[],allocations:[],recurring:[],manualTime:[],
  attendance:Array.from({length:31},(_,index)=>index+1)
    .filter(day=>day!==1 && ![0,6].includes(new Date(Date.UTC(2027,0,day)).getUTCDay()))
    .map(day=>{
      const date='2027-01-'+String(day).padStart(2,'0')
      return {id:day,attendance_date:date,day_type:'work',status:'closed',approval_status:'not_required',payable_minutes:480,
        actual_start:date+'T07:00:00+01:00',actual_end:date+'T15:30:00+01:00',break_minutes:30}
    }),
}

test('schválené směny a svátek naplní řádný HPP, daňové prohlášení se načítá z karty',()=>{
  const output = payrollMonthDraft2027(base)
  assert.deepEqual(output.issues,[])
  assert.equal(output.result.grossCents,3_100_000)
  assert.equal(output.result.tax.taxpayerCreditCzk,2570)
  assert.equal(output.rows[0].paidHolidayMinutes,480)
  assert.equal(output.rows[0].paidWorkMinutes,9600)
  assert.equal(output.result.mealAllowance.amountCents,260000)
})

test('údaj z jízdy nezmění plánovanou mzdu a stejný den se nezapočte dvakrát',()=>{
  const rawContracts = [{...base.rawContracts[0],id:'dpp',employment_kind:'dpp',job_title:'Operátor',pay_type:'monthly',base_amount:12499}]
  const routes = [{id:12,planning_date:'2027-01-04',execution_status:'done',actual_drive_minutes:780}]
  const snapshots = [{route_id:12,work_date:'2027-01-04',planned_minutes:420,frozen_at:'2027-01-04'}]
  const attendance = base.attendance.filter(row=>row.attendance_date==='2027-01-04')
    .map(row=>({...row,actual_end:'2027-01-04T12:30:00+01:00'}))
  const output = payrollMonthDraft2027({...base,rawContracts,routes,snapshots,attendance})
  assert.deepEqual(output.issues,[])
  assert.equal(output.sources.length,1)
  assert.equal(output.rows[0].paidWorkMinutes,420)
  assert.equal(output.result.grossCents,1_249_900)
  assert.equal(output.result.details[0].socialInsured,false)
  const longShift=payrollMonthDraft2027({...base,rawContracts,routes,snapshots,attendance:base.attendance.filter(row=>row.id===4)})
  assert.match(longShift.issues.join(' '),/stravné z pracovní cesty/)
  assert.equal(longShift.meal.shifts[0].minutes,480)
  assert.match(output.notes.join(' '),/podmínek/)

  const waiting = payrollMonthDraft2027({...base,rawContracts,routes,snapshots:[],attendance})
  assert.match(waiting.issues.join(' '),/dokončený a uložený plán/)
  assert.equal(waiting.result,null)
  const weekend = payrollMonthDraft2027({...base,rawContracts,attendance:[],routes:[{...routes[0],planning_date:'2027-01-09'}],
    snapshots:[{...snapshots[0],work_date:'2027-01-09'}]})
  assert.match(weekend.issues.join(' '),/příplatek/)
})

test('chybějící den ani průměr na dovolenou se nedopočítá nulou',()=>{
  const attendance=base.attendance.filter(row=>row.attendance_date!=='2027-01-04')
  const missing=payrollMonthDraft2027({...base,attendance})
  assert.match(missing.issues.join(' '),/neodpovídá měsíčnímu fondu/)
  const leave=payrollMonthDraft2027({...base,attendance,absences:[{id:7,status:'approved',request_type:'vacation',date_from:'2027-01-04',date_to:'2027-01-04'}]})
  assert.equal(leave.rows[0].vacationMinutes,480)
  assert.match(leave.issues.join(' '),/průměrný nebo pravděpodobný výdělek/)
  assert.doesNotMatch(leave.issues.join(' '),/neodpovídá měsíčnímu fondu/)
  assert.equal(leave.result,null)
})

test('účetní souhrn přebírá čistou mzdu, daně, odvody a náklady z týchž výsledků',()=>{
  const {result} = payrollMonthDraft2027(base)
  const entries = [{employeeId:'a',employeeName:'Anna Ukázková',insurerCode:'111',settlement:result}]
  const summary=accountingPayrollSummary2027(month,entries)
  assert.equal(summary.grossCents,result.grossCents)
  assert.equal(summary.netCents,result.netCents)
  assert.equal(summary.payableCents,result.payableCents)
  assert.equal(summary.costsCents,summary.grossCents+(summary.socialEmployerCzk+summary.healthEmployerCzk)*100+summary.exemptIncomeCents+summary.sickPayCents)
  assert.equal(summary.insurers[0].employeeCzk,result.healthEmployeeCzk)
  assert.equal(summary.insurers[0].employerCzk,result.healthEmployerCzk)
  assert.throws(()=>accountingPayrollSummary2027(month,[...entries,...entries]),/jednoho měsíce/)
})
