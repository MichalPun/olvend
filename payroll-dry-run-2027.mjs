import { calculateMealAllowance2027, sickHealthMinimum2027 } from './backend/supabase/functions/_shared/payroll/payroll-allowances-2027.mjs'
import { settlePayroll2027, limits2027 } from './payroll-settlement-2027.mjs'

const salary = {
  id: 'hpp', kind: 'hpp', title: 'Hlavní technik', payType: 'monthly', rateCents: 3_100_000,
  scheduledMinutes: 10_080, paidWorkMinutes: 9_120, paidHolidayMinutes: 480, holidayInMonthlyWage: true,
  vacationMinutes: 480, averageHourlyCents: 19_000, bonusCents: 0, socialSmallScale: false, source: 'attendance',
  vacationLedger: { weeklyMinutes: 2_400, entitlementWeeks: 5, eligibleMinutes: 10_080, continuousDays: 31, carryMinutes: 480, usedMinutes: 480 },
}
const operator = {
  id: 'operator', kind: 'dpp', title: 'Operátor', payType: 'monthly', rateCents: 1_249_900,
  paidWorkMinutes: 1_200, paidHolidayMinutes: 0, vacationMinutes: 0, monthlyAmountEarned: true, bonusCents: 0,
  source: 'route', vacationLedger: { entitlementWeeks: 4, eligibleMinutes: 1_200, continuousDays: 31, carryMinutes: 0, usedMinutes: 0 },
}
const executive = {
  id: 'executive', kind: 'executive', title: 'Jednatel', payType: 'monthly', rateCents: 300_000,
  paidWorkMinutes: 0, paidHolidayMinutes: 0, vacationMinutes: 0, bonusCents: 0, socialSmallScale: true,
}
const maintenance = {
  ...operator, id: 'maintenance', title: 'Údržba', payType: 'hourly', rateCents: 30_000, paidWorkMinutes: 630,
  source: 'attendance', vacationLedger: { ...operator.vacationLedger, eligibleMinutes: 630 },
}
const common = {
  month: '2027-01', socialBaseYearToDateCents: 0, healthMinimumCents: limits2027.healthMinimumCents,
  tax: { declarationSigned: true, taxpayerCredit: true },
}
export const samplePayer = { number: '1234567800', name: 'Zkušební plátce s.r.o.', street: 'Ukázková', houseNumber: '12', city: 'Brno', postalCode: '60200' }
export const sampleHealthEvents = [{ code: 'P', date: '2027-01-01', insuranceNumber: '1111111111', firstName: 'Jana',
  lastName: 'Novotná', street: 'Ukázková 12', city: 'Brno', postalCode: '60200' }]

export function januaryDryRun({withAllowances=false}={}) {
  const ordinarySalary=withAllowances ? {...salary,paidWorkMinutes:salary.paidWorkMinutes-480,sickMinutes:480,sickAverageHourlyCents:22_000} : salary
  const shifts=Array.from({length:18},(_,index)=>({date:'2027-01-'+String(index+4).padStart(2,'0'),minutes:480,travel:false}))
  // Fiktivní limit v ukázce. Produkce jej bere z ověřené vyhlášky v ročních pravidlech.
  const benefits=withAllowances ? {
    mealAllowance:calculateMealAllowance2027(shifts,[],13_000),
    exemptReviewed:true,exemptIncome:[{label:'Doložená cestovní náhrada',amountCents:29_000}],
    healthMinimumCents:sickHealthMinimum2027(limits2027.healthMinimumCents,common.month,1),
  } : {}
  return [
    { employeeId: 'sample-1', employeeName: 'Jana Novotná', paymentMethod:'bank', insurerCode: '111',
      settlement: settlePayroll2027({ ...common, ...benefits, contracts: withAllowances ? [ordinarySalary] : [ordinarySalary, operator, executive] }) },
    { employeeId: 'sample-2', employeeName: 'Pavel Dvořák', paymentMethod:'bank', insurerCode: '111',
      settlement: settlePayroll2027({ ...common, contracts: [{ ...salary, paidWorkMinutes: 9_600, vacationMinutes: 0,
        vacationLedger: { ...salary.vacationLedger, carryMinutes: 0, usedMinutes: 0 } }, operator, executive] }) },
    { employeeId: 'sample-3', employeeName: 'Karel Malý', paymentMethod:'cash', insurerCode: '111',
      settlement: settlePayroll2027({ ...common, healthMinimumCents: 0,
        tax: { declarationSigned: false, taxpayerCredit: false }, contracts: [maintenance, executive] }) },
  ]
}
