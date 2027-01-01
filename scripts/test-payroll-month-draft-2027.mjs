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
  assert.deepEqual(longShift.issues,[])
  assert.deepEqual(longShift.meal.shifts,[])
  assert.equal(longShift.result.mealAllowance.amountCents,0)
  assert.match(output.notes.join(' '),/podmínek/)

  const waiting = payrollMonthDraft2027({...base,rawContracts,routes,snapshots:[],attendance})
  assert.match(waiting.issues.join(' '),/dokončený a uložený plán/)
  assert.equal(waiting.result,null)
  const weekend = payrollMonthDraft2027({...base,rawContracts,attendance:[],routes:[{...routes[0],planning_date:'2027-01-09'}],
    snapshots:[{...snapshots[0],work_date:'2027-01-09'}]})
  assert.match(weekend.issues.join(' '),/příplatek/)
})

test('po potvrzeném návratu se počítá samostatně plán DPP, odpracované HPP a paušál jen na HPP',()=>{
  const date='2027-01-04'
  const routes=[{id:12,planning_date:date,execution_status:'done'}]
  const snapshots=[{route_id:12,work_date:date,planned_minutes:120,frozen_at:date}]
  const dpp={...base.rawContracts[0],id:'dpp',employment_kind:'dpp',job_title:'Operátor',base_amount:12499}
  const rawContracts=[...base.rawContracts,dpp]
  const attendance=base.attendance.map(row=>row.attendance_date===date?{
    ...row,actual_end:date+'T18:30:00+01:00',payable_minutes:645,break_minutes:45,
    hpp_started_at:date+'T10:00:00+01:00',hpp_break_minutes:30,hpp_payable_minutes:480,hpp_contract_id:'hpp',
  }:row)
  const output=payrollMonthDraft2027({...base,attendance,rawContracts,routes,snapshots})
  assert.deepEqual(output.issues,[])
  assert.equal(output.rows.find(row=>row.id==='hpp').paidWorkMinutes,9600)
  assert.equal(output.rows.find(row=>row.id==='dpp').paidWorkMinutes,120)
  assert.equal(output.meal.shifts.find(row=>row.date===date).minutes,480)
  assert.equal(output.result.mealAllowance.amountCents,260000)

  const short=attendance.map(row=>row.attendance_date===date?{...row,actual_end:date+'T15:30:00+01:00',hpp_payable_minutes:300}:row)
  assert.equal(payrollMonthDraft2027({...base,attendance:short,rawContracts,routes,snapshots}).meal.shifts.some(row=>row.date===date),false)
  const corrupt=attendance.map(row=>row.attendance_date===date?{...row,hpp_payable_minutes:null}:row)
  assert.match(payrollMonthDraft2027({...base,attendance:corrupt,rawContracts,routes,snapshots}).issues.join(' '),/přestávky na HPP/)

  const taxed=payrollMonthDraft2027({...base,attendance,rawContracts,routes,snapshots,mealLimitCents:12950})
  assert.equal(taxed.result.mealAllowance.taxableCents,1000)
  assert.equal(taxed.result.mealAllowance.taxableByContract.every(row=>row.contractId==='hpp'),true)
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

test('dokončené trasy na jediném HPP se s docházkou nezdvojí a potvrzená celá směna naplní fond', () => {
  const rawContracts = [{ ...base.rawContracts[0], job_title:'Operátor' }]
  const routes = base.attendance.map(row=>({ id:row.id, planning_date:row.attendance_date, execution_status:'done' }))
  const snapshots = routes.map(route=>({ route_id:route.id, work_date:route.planning_date,
    planned_minutes:405, frozen_at:route.planning_date }))
  const input = { ...base,rawContracts,routes,snapshots }
  const output = payrollMonthDraft2027(input)
  assert.equal(output.sources.length, 20)
  assert.ok(output.sources.every(row=>row.contract_id==='hpp' && row.source_type==='route' && row.assigned_minutes===405))
  assert.equal(output.rows[0].paidWorkMinutes,9600)
  assert.doesNotMatch(output.issues.join(' '),/měsíčnímu fondu/)
  assert.match(output.issues.join(' '),/stravné z pracovní cesty/)

  const short = {
    ...input, attendance: input.attendance.map(row=>row.id === 4 ? {...row,payable_minutes:405} : row),
  }
  assert.equal(payrollMonthDraft2027(short).rows[0].paidWorkMinutes,9525)
  assert.match(payrollMonthDraft2027(short).issues.join(' '),/skutečnou směnou a fondem HPP/)
  const scheduled = {...input, routes:routes.map(route=>route.id===4 ? {...route,execution_status:'assigned'} : route)}
  assert.ok(!payrollMonthDraft2027(scheduled).sources.some(row=>row.work_date==='2027-01-04'))
})

test('dovolená operátora na pravidelném HPP přebírá celý pracovní den a hlídá přidělenou trasu', () => {
  const date = '2027-01-04'
  const rawContracts = [{ ...base.rawContracts[0], job_title:'Operátor' }]
  const input = {
    ...base, rawContracts, attendance:[], absences:[
      {id:7, status:'approved', request_type:'vacation', date_from:'2027-01-02', date_to:date},
    ],
  }
  const output = payrollMonthDraft2027(input)
  assert.deepEqual(output.sources,[
    {source_type:'vacation',source_id:7,work_date:date,contract_id:'hpp',assigned_minutes:480},
  ])
  assert.match(output.issues.join(' '),/průměrný nebo pravděpodobný výdělek/)
  const overlap = payrollMonthDraft2027({ ...input, routes:[{id:12,planning_date:date,execution_status:'assigned'}] })
  assert.match(overlap.issues.join(' '),/koliduje s celodenní dovolenou/)
})

test('publikovaný plán přiřadí existující docházku při souběhu, ruční přiřazení má přednost', () => {
  const date = '2027-01-04'
  const agreement = { ...base.rawContracts[0], id: 'dpp', employment_kind: 'dpp',
    job_title: 'Správce vozového parku', pay_type: 'hourly', base_amount: 250 }
  const input = {
    ...base,
    rawContracts: [...base.rawContracts, agreement],
    attendance: base.attendance.filter(row => row.attendance_date === date),
    plannedShifts: [{ plan_date: date, shift_type: 'manager_office', contract_id: 'dpp', planned_minutes: 120 }],
  }
  const withPlan = payrollMonthDraft2027(input)
  assert.equal(withPlan.sources[0].contract_id, 'dpp')
  assert.equal(withPlan.sources[0].assigned_minutes, 480)
  assert.equal(withPlan.sources[0].assignment_source, 'published_shift')
  const manuallyAssigned = payrollMonthDraft2027({
    ...input, allocations: [{ source_type: 'attendance', source_id: 4, work_date: date,
      contract_id: 'hpp', assigned_minutes: 480 }],
  })
  assert.equal(manuallyAssigned.sources[0].contract_id, 'hpp')
  assert.equal(manuallyAssigned.sources[0].assignment_source, undefined)
  assert.equal(payrollMonthDraft2027({ ...input, attendance: [] }).sources.length, 0)
  const conflict = payrollMonthDraft2027({
    ...input, plannedShifts: [...input.plannedShifts,
      { ...input.plannedShifts[0], contract_id: 'hpp' }],
  })
  assert.equal(conflict.sources.length, 0)
  assert.match(conflict.issues.join(' '), /Docházku přiřaďte/)
})
