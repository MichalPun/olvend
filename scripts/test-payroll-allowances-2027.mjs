import { test } from 'node:test'
import assert from 'node:assert/strict'
import { allocateTaxableMeals2027, calculateMealAllowance2027, mealTaxLimitForPeriod, payrollMealFacts2027, proposedMealShifts2027, sickCalendar2027,
  sickCompensation2027,sickHealthMinimum2027 } from '../backend/supabase/functions/_shared/payroll/payroll-allowances-2027.mjs'
import { settlePayroll2027 } from '../payroll-settlement-2027.mjs'
import { januaryDryRun } from '../payroll-dry-run-2027.mjs'
import { accountingPayrollSummary2027 } from '../payroll-accounting-report-2027.mjs'

test('130 Kč se poskytne až nad pět skutečných hodin, s odečtením přestávky',()=>{
  const base={status:'closed',approval_status:'approved',day_type:'work',actual_start:'2027-01-04T07:00:00+01:00'}
  const {shifts,missing}=proposedMealShifts2027([
    {...base,attendance_date:'2027-01-04',actual_end:'2027-01-04T12:30:00+01:00',break_minutes:30},
    {...base,attendance_date:'2027-01-05',actual_end:'2027-01-04T12:31:00+01:00',break_minutes:30},
    {...base,attendance_date:'2027-01-06',actual_end:null,payable_minutes:480},
    {...base,attendance_date:'2027-01-07',status:'open',actual_end:'2027-01-04T14:00:00+01:00'},
    {...base,attendance_date:'2027-01-08',day_type:'sick',actual_end:'2027-01-04T14:00:00+01:00'},
  ])
  assert.deepEqual(shifts.map(row=>row.minutes),[301])
  assert.deepEqual(missing,['2027-01-06'])
  assert.throws(()=>calculateMealAllowance2027(shifts,[],null),/ověřený limit/)
  assert.equal(calculateMealAllowance2027(shifts,[],13_000).amountCents,13_000)
})

test('směna operátora na HPP může založit paušál i při výpočtu mzdy z plánu trasy',()=>{
  const date='2027-01-04'
  const attendance=[{id:1,attendance_date:date,status:'closed',approval_status:'approved',day_type:'work',
    actual_start:date+'T07:00:00+01:00',actual_end:date+'T13:00:00+01:00',break_minutes:30}]
  const source={source_type:'route',source_id:12,work_date:date,contract_id:'operator'}
  const hpp=payrollMealFacts2027(attendance,[source],[{id:'operator',employment_kind:'hpp'}])
  assert.equal(hpp.meal.shifts[0].minutes,330)
  assert.deepEqual(hpp.mealAllocations,[source])
  const dpp=payrollMealFacts2027(attendance,[source],[{id:'operator',employment_kind:'dpp'}])
  assert.deepEqual(dpp.meal.shifts,[])
})

test('strop sráží pouze osvobození, pracovní cesta a nadlimit vstupují do zdanitelné mzdy',()=>{
  const dates=['2027-01-05','2027-01-06']
  const rows=dates.map((date,index)=>({date,minutes:360,travel:index===0}))
  const allocations=dates.map(work_date=>({work_date,source_type:'attendance',contract_id:'hpp'}))
  const meal=calculateMealAllowance2027(rows,allocations,12_950)
  assert.equal(meal.amountCents,26_000)
  assert.equal(meal.exemptCents,12_950)
  assert.equal(meal.taxableCents,13_050)
  assert.equal(calculateMealAllowance2027(rows,allocations,12_950,[],[{date:dates[1],amountCents:2000}]).exemptCents,10_950)
  assert.equal(allocateTaxableMeals2027([{id:'hpp'}],meal)[0].additionalEarnings[0].amountCents,13_050)
  assert.throws(()=>calculateMealAllowance2027(rows,[],12_950),/konkrétnímu úvazku/)
  const rule={valid_from:'2027-01-01',valid_to:'2027-12-31',parameters:{upper_domestic_meal_czk:192},
    authority_url:'https://e-sbirka.gov.cz/sb/2026/test',source_version:'model'}
  assert.equal(mealTaxLimitForPeriod([rule],'2027-01-01','2027-01-31'),13_440)
  assert.equal(mealTaxLimitForPeriod([rule,rule],'2027-01-01','2027-01-31'),null)
})

test('zaměstnavatel hradí rozvržené hodiny jen v prvních čtrnácti dnech a po plně odpracovaném prvním dni se počátek posune',()=>{
  const absence={date_from:'2026-12-27',date_to:'2027-01-18',status:'approved',request_type:'sick'}
  const days=sickCalendar2027('2027-01',[absence],()=>0,480)
  assert.equal(days.length,18)
  assert.equal(days.find(item=>item.date==='2027-01-09').employer,true)
  assert.equal(days.find(item=>item.date==='2027-01-10').employer,false)
  assert.equal(days.find(item=>item.date==='2027-01-09').shiftMinutes,0)
  const shifted=sickCalendar2027('2027-01',[absence],date=>date==='2026-12-27'?480:0,480)
  assert.equal(shifted.find(item=>item.date==='2027-01-10').employer,true)
  assert.equal(sickCompensation2027(480,22_000),95_100)
  assert.equal(sickCompensation2027(480,100_000),238_800)
  assert.ok(sickHealthMinimum2027(2_490_000,'2027-01',18)<2_490_000)
})

test('náhrada za nemoc, osvobozený paušál a ostatní osvobozené peněžní příjmy sedí v součtu k výplatě',()=>{
  const [entry]=januaryDryRun({withAllowances:true})
  const {settlement}=entry
  assert.ok(settlement.sickPayCents>0)
  assert.equal(settlement.mealAllowance.amountCents,234_000)
  assert.equal(settlement.exemptIncomeCents,263_000)
  assert.equal(settlement.payableCents,settlement.netCents+settlement.sickPayCents+settlement.exemptIncomeCents)
  assert.equal(settlement.details[0].grossCents,settlement.healthActualBaseCents)
  const summary=accountingPayrollSummary2027('2027-01',[entry])
  assert.equal(summary.costsCents,summary.grossCents+summary.sickPayCents+summary.exemptIncomeCents+(summary.socialEmployerCzk+summary.healthEmployerCzk)*100)
  assert.equal(summary.payableCents,settlement.payableCents)
  assert.equal(summary.sickPayCents,settlement.sickPayCents)
  assert.throws(()=>settlePayroll2027({month:'2027-01',contracts:settlement.details,healthMinimumCents:0,socialBaseYearToDateCents:0,
    tax:{declarationSigned:true},exemptIncome:[{label:'Náhrada',amountCents:1000}]}),/doložení/)
})
