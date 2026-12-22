import { sickCompensation2027 } from './payroll-allowances-2027.mjs'
import { calculateMonthlyTaxAdvance2027 } from './payroll-2027.mjs'

// Pro lednovou zkoušku používáme standardní režim českého zaměstnance
// a standardní sazbu zaměstnavatele. Zvláštní složky se potvrzují před uzavřením.
export const limits2027 = Object.freeze({
  dppCents: 1_250_000,
  smallCents: 500_000,
  healthMinimumCents: 2_490_000,
  socialAnnualCapCents: 247_982_400,
  minimumHourlyCents: 14_830,
  minimumMonthlyCents: 2_490_000,
})

const sum = (rows, get) => rows.reduce((total, row) => total + get(row), 0)
const rateUp = (cents, perMille) => Math.ceil(cents * perMille / 100_000)

function nonnegative(value, description) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(description)
  return value
}

function namedAmounts(items, description) {
  if (!Array.isArray(items)) throw new TypeError(description)
  return items.map((item) => {
    const { label, amountCents } = item ?? {}
    const name = typeof label === 'string' ? label.trim().replace(/\s+/g, ' ') : ''
    if (!name || name.length > 120 || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
      throw new RangeError(description)
    }
    return { label: name, amountCents }
  })
}

export function plannedMinutesForRoute(route) {
  const budget = route.route_payload?.route_time_budget || {}
  const planned = Number(budget.estimated_total_minutes)
  if (Number.isFinite(planned) && planned > 0) return Math.round(planned)
  const components = [
    budget.preparation_minutes,
    route.estimated_drive_minutes,
    route.estimated_service_seconds != null ? Number(route.estimated_service_seconds) / 60 : route.estimated_service_minutes,
    budget.waiting_minutes,
  ]
  if (components.every((value) => value == null)) return null
  const minutes = components.map((value) => Number(value ?? 0))
  if (minutes.some((value) => !Number.isFinite(value) || value < 0)) return null
  const total = Math.round(minutes.reduce((left, right) => left + right, 0))
  return total || null
}

export function vacationInHours({ kind, weeklyMinutes, entitlementWeeks, eligibleMinutes, continuousDays, carryMinutes, usedMinutes }) {
  if (kind === 'executive') return null
  const week = kind === 'dpp' || kind === 'dpc' ? 1_200 : nonnegative(weeklyMinutes, 'Chybí sjednaná týdenní pracovní doba.')
  if (week === 0 || !Number.isFinite(entitlementWeeks) || entitlementWeeks <= 0) throw new RangeError('Chybí rozsah roční dovolené.')
  nonnegative(eligibleMinutes, 'Chybí započitatelná doba pro dovolenou.')
  nonnegative(continuousDays, 'Chybí délka pracovního vztahu v kalendářním roce.')
  nonnegative(carryMinutes, 'Chybí ověřený převod dovolené.')
  nonnegative(usedMinutes, 'Chybí čerpání dovolené.')
  const weeksWorked = Math.floor(eligibleMinutes / week)
  const entitledHours = continuousDays < 28 || weeksWorked < 4 ? 0 : Math.ceil(weeksWorked * week * entitlementWeeks / (52 * 60))
  return { entitledHours, carryMinutes, usedMinutes, balanceMinutes: entitledHours * 60 + carryMinutes - usedMinutes }
}

function earningsForContract(row) {
  const { kind, payType } = row
  if (!['hpp', 'dpp', 'dpc', 'executive'].includes(kind)) throw new TypeError('Tento typ vztahu potřebuje samostatné nastavení mezd.')
  const rate = nonnegative(row.rateCents, 'Chybí sjednaná sazba.')
  const worked = nonnegative(row.paidWorkMinutes, 'Chybí přidělená docházka.')
  const holiday = nonnegative(row.paidHolidayMinutes, 'Chybí hodiny placených svátků.')
  const sickMinutes = nonnegative(row.sickMinutes ?? 0, 'Ověřte hodiny náhrady při nemoci.')
  const vacation = nonnegative(row.vacationMinutes, 'Chybí čerpání dovolené v měsíci.')
  const additionalEarnings = namedAmounts(row.additionalEarnings ?? [], 'Každá další zdanitelná složka potřebuje název a kladnou částku.')
  const bonusCents = sum(additionalEarnings, (item) => item.amountCents)
  if (row.bonusCents != null && row.bonusCents !== bonusCents) {
    throw new RangeError('Rozepište další zdanitelné složky podle názvu a částky.')
  }
  let baseCents
  if (kind === 'executive') {
    if (payType !== 'monthly' || worked || holiday || vacation || sickMinutes) throw new RangeError('Odměna jednatele vyžaduje samostatný měsíční podklad.')
    baseCents = rate
  } else if (payType === 'hourly') {
    if (worked && rate < limits2027.minimumHourlyCents) throw new RangeError('Hodinová sazba vyžaduje kontrolu minimální mzdy.')
    baseCents = Math.round(rate * worked / 60)
  } else if (payType === 'monthly' && kind === 'hpp') {
    const scheduled = nonnegative(row.scheduledMinutes, 'Chybí měsíční fond.')
    if (!scheduled || worked + holiday + vacation + sickMinutes > scheduled) throw new RangeError('Měsíční fond a započtené hodiny se neshodují.')
    baseCents = Math.round(rate * (worked + (row.holidayInMonthlyWage ? holiday : 0)) / scheduled)
  } else if (payType === 'monthly' && (kind === 'dpp' || kind === 'dpc')) {
    if (typeof row.monthlyAmountEarned !== 'boolean') throw new TypeError('Ověřte nárok na sjednanou měsíční odměnu dohody.')
    baseCents = row.monthlyAmountEarned ? rate : 0
    if (baseCents && !worked) throw new RangeError('Měsíční odměna bez vykázané práce vyžaduje kontrolu.')
  } else {
    throw new TypeError('Zvolený typ sazby není podporován.')
  }
  const compensated = vacation + (row.holidayInMonthlyWage && kind === 'hpp' && payType === 'monthly' ? 0 : holiday)
  const average = compensated ? nonnegative(row.averageHourlyCents, 'Chybí ověřený průměrný nebo pravděpodobný výdělek.') : 0
  if (compensated && average < limits2027.minimumHourlyCents) throw new RangeError('Ověřte minimální průměrný hodinový výdělek.')
  const vacationPayCents = Math.round(average * vacation / 60)
  const holidayPayCents = Math.round(average * (compensated - vacation) / 60)
  const vacationBalance = row.vacationLedger ? vacationInHours({ ...row.vacationLedger, kind }) : null
  if (sickMinutes && row.sickAverageHourlyCents < limits2027.minimumHourlyCents) throw new RangeError('Ověřte nejnižší použitelný průměrný hodinový výdělek pro nemoc.')
  const sickPayCents = sickMinutes ? sickCompensation2027(sickMinutes,row.sickAverageHourlyCents) : 0
  const earnedCents = baseCents + vacationPayCents + holidayPayCents + bonusCents
  // § 142 odst. 2 ZP. Zaokrouhluje se součet mzdových složek vztahu, nikoliv každá položka zvlášť.
  const grossCents = kind === 'executive' ? earnedCents : Math.ceil(earnedCents / 100) * 100
  return { ...row, baseCents, sickMinutes, sickPayCents, vacationPayCents, holidayPayCents, additionalEarnings, bonusCents, grossCents,
    roundingCents: grossCents - earnedCents, vacation: vacationBalance }
}

export function settlePayroll2027({ month, contracts, tax, healthMinimumCents, socialBaseYearToDateCents,
  otherDeductions = [], deductionsReviewed = false, exemptIncome = [], exemptReviewed = false, mealAllowance = null }) {
  if (!Array.isArray(contracts) || !contracts.length || new Set(contracts.map((row) => row.id)).size !== contracts.length ||
    contracts.some((row) => !row.id)) throw new TypeError('Každý samostatný vztah musí mít jeden zúčtovací řádek.')
  nonnegative(healthMinimumCents, 'Chybí ověřené zdravotní minimum pro osobu a měsíc.')
  nonnegative(socialBaseYearToDateCents, 'Chybí dosavadní sociální vyměřovací základ.')
  const rows = contracts.map(earningsForContract)
  const dppTotal = sum(rows.filter((row) => row.kind === 'dpp'), (row) => row.grossCents)
  const dpcTotal = sum(rows.filter((row) => row.kind === 'dpc'), (row) => row.grossCents)
  const smallTotal = sum(rows.filter((row) => row.kind !== 'dpp' && row.socialSmallScale), (row) => row.grossCents)
  const details = rows.map((row) => {
    if (row.kind !== 'dpp' && typeof row.socialSmallScale !== 'boolean') throw new TypeError('Doplňte režim sociálního pojištění podle smlouvy.')
    const socialInsured = row.kind === 'dpp' ? dppTotal >= limits2027.dppCents :
      !row.socialSmallScale || smallTotal >= limits2027.smallCents
    const healthInsured = row.kind === 'dpp' ? dppTotal >= limits2027.dppCents :
      row.kind === 'dpc' ? dpcTotal >= limits2027.smallCents : true
    return { ...row, socialInsured, healthInsured }
  })

  const socialGrossCents = sum(details.filter((row) => row.socialInsured), (row) => row.grossCents)
  const socialBaseCents = Math.min(socialGrossCents, Math.max(0, limits2027.socialAnnualCapCents - socialBaseYearToDateCents))
  const healthActualBaseCents = sum(details.filter((row) => row.healthInsured), (row) => row.grossCents)
  const healthBaseCents = details.some((row) => row.healthInsured) ? Math.max(healthActualBaseCents, healthMinimumCents) : 0
  const socialEmployeeCzk = rateUp(socialBaseCents, 71)
  const healthTotalCzk = rateUp(healthBaseCents, 135)
  const healthActualTotalCzk = rateUp(healthActualBaseCents, 135)
  const healthMinimumAdjustmentCzk = healthTotalCzk - healthActualTotalCzk
  // Zaokrouhlení celkového pojistného a poté jedné třetiny u zaměstnance.
  const healthEmployeeCzk = Math.ceil(healthActualTotalCzk / 3) + healthMinimumAdjustmentCzk
  const healthEmployerCzk = healthTotalCzk - healthEmployeeCzk
  const taxResult = calculateMonthlyTaxAdvance2027({
    ...tax,
    month,
    earnings: details.map((row) => ({ kind: row.kind, taxableCents: row.grossCents })),
  })
  const grossCents = sum(details, (row) => row.grossCents)
  const netCents = grossCents - (taxResult.totalAdvanceCzk + healthEmployeeCzk + socialEmployeeCzk) * 100
  if (netCents < 0) throw new RangeError('Srážky převyšují hrubý příjem. Výplata vyžaduje kontrolu.')
  const deductions = namedAmounts(otherDeductions, 'Každá další srážka potřebuje název a kladnou částku.')
  if (deductions.length && deductionsReviewed !== true) throw new RangeError('Potvrďte kontrolu dalších srážek.')
  const approvedExempt = namedAmounts(exemptIncome, 'Doplňte právní důvod a částku nezdanitelného peněžního příjmu.')
  if (approvedExempt.length && !exemptReviewed) throw new RangeError('Potvrďte doložení nezdanitelných peněžních příjmů.')
  const mealAllowanceExemptCents = nonnegative(mealAllowance?.exemptCents ?? 0,'Chybí částka osvobozeného paušálu.')
  const sickPayCents = sum(details, row => row.sickPayCents)
  const exemptIncomeCents = sum(approvedExempt, item => item.amountCents) + mealAllowanceExemptCents
  const payableCents = netCents + sickPayCents + exemptIncomeCents - sum(deductions, item => item.amountCents)
  if (payableCents < 0) throw new RangeError('Další srážky převyšují čistý příjem.')
  return { month, details, grossCents, netCents, payableCents, otherDeductions: deductions, sickPayCents, exemptIncomeCents, exemptIncome:approvedExempt, mealAllowance,
    tax: taxResult, socialBaseCents, socialEmployeeCzk, healthActualBaseCents,
    healthBaseCents, healthEmployeeCzk, healthEmployerCzk, healthTotalCzk, healthMinimumAdjustmentCzk }
}

export function aggregatePayroll2027(employees) {
  return {
    socialEmployerCzk: rateUp(sum(employees, ({ settlement }) => settlement.socialBaseCents), 248),
    socialEmployeeCzk: sum(employees, ({ settlement }) => settlement.socialEmployeeCzk),
    healthTotalCzk: sum(employees, ({ settlement }) => settlement.healthTotalCzk),
    ordinaryTaxCzk: sum(employees, ({ settlement }) => settlement.tax.regularAdvanceCzk),
    separateTaxCzk: sum(employees, ({ settlement }) => settlement.tax.separateDppAdvanceCzk + settlement.tax.separateOtherAdvanceCzk),
    netCents: sum(employees, ({ settlement }) => settlement.netCents),
  }
}
