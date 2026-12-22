const COMPANY_MEAL_AMOUNT = 13_000
const DAY_MS = 86_400_000
const paidHolidays = new Set(['01-01','03-26','03-29','05-01','05-08','07-05','07-06','09-28','10-28','11-17','12-24','12-25','12-26'])
const stamp = date => Date.parse(date + 'T00:00:00Z')
const dayAt = value => new Date(value).toISOString().slice(0,10)
const verifiedShift = row => ['closed','approved'].includes(row.status) && ['not_required','approved'].includes(row.approval_status)

// Sdělení 185/2026 Sb.; § 192 odst. 2 ZP: denní hranice × 0,175, nahoru na haléře.
const sickLimits = [1723,2584,5167].map(value=>Math.ceil(value*175/10))

export function sickCompensation2027(minutes,averageCents) {
  if (!Number.isSafeInteger(minutes) || minutes < 0 || !Number.isSafeInteger(averageCents) || averageCents <= 0) {
    throw new Error('Doplňte ověřený průměrný výdělek a neodpracované minuty pro náhradu za nemoc.')
  }
  const [first,second,third] = sickLimits
  const weighted = Math.min(averageCents,first)*90
    + Math.min(Math.max(0,averageCents-first),second-first)*60
    + Math.min(Math.max(0,averageCents-second),third-second)*30
  const reducedHourlyCents = Math.round(weighted/100)
  const hourlyCents = Math.round(reducedHourlyCents*60/100)
  return Math.ceil(hourlyCents*minutes/6000)*100
}

export function sickCalendar2027(month,absences,workByDate,dailyMinutes) {
  const cases=absences.filter(row=>row.request_type==='sick' && row.status==='approved')
    .sort((a,b)=>a.date_from.localeCompare(b.date_from))
  const periods=[]
  for (const row of cases) {
    if (row.start_time || row.end_time) throw new Error('Částečnou směnu při nemoci zpracujte podle doloženého rozvrhu a data vzniku DPN.')
    const last=periods.at(-1)
    if (last && stamp(row.date_from)<=stamp(last.end)+DAY_MS) last.end=last.end>row.date_to?last.end:row.date_to
    else periods.push({start:row.date_from,end:row.date_to})
  }
  const calendar=[]
  for (const period of periods) {
    const workAtStart=workByDate(period.start)
    if (workAtStart && workAtStart!==dailyMinutes) throw new Error('První den nemoci s částečně odpracovanou směnou vyžaduje kontrolu.')
    const start=stamp(period.start)
    const lastEmployerDay=start+(workAtStart?14:13)*DAY_MS
    for (let day=start;day<=stamp(period.end);day+=DAY_MS) {
      const date=dayAt(day)
      if (!date.startsWith(month+'-')) continue
      const worked=workByDate(date)
      if (day===start && workAtStart) continue
      if (worked) throw new Error(`${date} · Překryv neschopenky s vykázanou prací.`)
      const weekday=new Date(day).getUTCDay()
      calendar.push({date,shiftMinutes:weekday===0 || weekday===6 ? 0 : dailyMinutes,employer:day<=lastEmployerDay})
    }
  }
  return calendar
}

export function proposedMealShifts2027(attendance) {
  const shifts=[]
  const missing=[]
  for (const row of attendance) {
    if (!verifiedShift(row) || !['work','business_trip'].includes(row.day_type)) continue
    const elapsed=(Date.parse(row.actual_end)-Date.parse(row.actual_start))/60_000
    if (!Number.isFinite(elapsed) || elapsed<=0) {
      if (row.payable_minutes>300) missing.push(row.attendance_date)
      continue
    }
    const minutes=Math.floor(elapsed)-(row.break_minutes ?? 0)
    if (minutes>300) shifts.push({date:row.attendance_date,minutes,travel:row.day_type==='business_trip'})
  }
  return {shifts,missing}
}

export function attendanceForPayroll2027(row) {
  if (!row.hpp_started_at) return row
  return { ...row, actual_start: row.hpp_started_at, payable_minutes: row.hpp_payable_minutes, break_minutes: row.hpp_break_minutes }
}

export function payrollMealFacts2027(attendance, allocations, contracts) {
  const hppIds = new Set(contracts.filter(row => row.employment_kind === 'hpp').map(row => row.id))
  const selectedAttendance = []
  const selectedAllocations = []
  for (const shift of attendance) {
    const day = shift.attendance_date
    const attendanceSource = allocations.find(row => row.source_type === 'attendance' &&
      row.work_date === day && String(row.source_id) === String(shift.id))
    const routeSources = attendanceSource ? [] : allocations.filter(row => row.source_type === 'route' && row.work_date === day)
    const routeSource = routeSources[0]
    const source = attendanceSource || (routeSource && routeSources.every(row => row.contract_id === routeSource.contract_id) ? routeSource : null)
    if (!source || !hppIds.has(source.contract_id) || (shift.hpp_started_at && shift.hpp_payable_minutes == null)) continue
    selectedAttendance.push(attendanceForPayroll2027(shift))
    selectedAllocations.push(source)
  }
  return { meal: proposedMealShifts2027(selectedAttendance), mealAllocations: selectedAllocations }
}

export function mealTaxLimitForPeriod(rules,from,to) {
  if (rules.length!==1) return null
  const [rule]=rules
  const amount=rule.parameters?.upper_domestic_meal_czk
  if (rule.valid_from>from || (rule.valid_to && rule.valid_to<to) || !Number.isSafeInteger(amount) || amount<=0 ||
      !/^https:\/\/e-sbirka\.gov\.cz\/(?:sb\/|eli\/)/.test(rule.authority_url) || !rule.source_version) return null
  // 70 % z ověřené horní hranice za cestu 5 až 12 hodin.
  return amount*70
}

export function calculateMealAllowance2027(shifts,allocations,limitCents,travelDates=[],otherRelief=[]) {
  const taxableByContract=[]
  let exemptCents=0
  let taxableCents=0
  if (!Array.isArray(travelDates) || travelDates.some(date=>!shifts.some(shift=>shift.date===date))) {
    throw new Error('U stravenkového paušálu vyberte pracovní cestu pouze ze započtených směn.')
  }
  const usedByDate=new Map()
  if (!Array.isArray(otherRelief)) throw new Error('Zkontrolujte dříve poskytnutý příspěvek na stravování.')
  for (const item of otherRelief) {
    if (!item || !shifts.some(shift=>shift.date===item.date) || usedByDate.has(item.date)
        || !Number.isSafeInteger(item.amountCents) || item.amountCents<0) {
      throw new Error('Dříve poskytnutý příspěvek musí mít částku a jedinečné datum směny.')
    }
    usedByDate.set(item.date,item.amountCents)
  }
  for (const shift of shifts) {
    const taxable=shift.travel || travelDates.includes(shift.date)
    if (!taxable && (!Number.isSafeInteger(limitCents) || limitCents<=0)) {
      throw new Error('Chybí ověřený limit osvobození stravenkového paušálu pro tento měsíc.')
    }
    const exempt=taxable?0:Math.min(COMPANY_MEAL_AMOUNT,Math.max(0,limitCents-(usedByDate.get(shift.date)||0)))
    const difference=COMPANY_MEAL_AMOUNT-exempt
    exemptCents+=exempt
    taxableCents+=difference
    if (difference) {
      const ids=[...new Set(allocations.filter(row=>row.work_date===shift.date && ['route','attendance'].includes(row.source_type)).map(row=>row.contract_id))]
      if (ids.length!==1) throw new Error(`${shift.date} · Zdanitelný stravenkový paušál přiřaďte ke konkrétnímu úvazku.`)
      taxableByContract.push({contractId:ids[0],amountCents:difference})
    }
  }
  return { shifts:shifts.map(shift=>({...shift,travel:shift.travel || travelDates.includes(shift.date),otherReliefCents:usedByDate.get(shift.date)||0})),
    amountCents:shifts.length*COMPANY_MEAL_AMOUNT,exemptCents,taxableCents,taxableByContract }
}

export function allocateTaxableMeals2027(rows,mealAllowance) {
  return rows.map(row=>{
    const amountCents=mealAllowance.taxableByContract.filter(entry=>entry.contractId===row.id).reduce((total,entry)=>total+entry.amountCents,0)
    return amountCents?{...row,additionalEarnings:[...(row.additionalEarnings||[]),{label:'Stravenkový paušál – zdanitelná část',amountCents}]}:row
  })
}

export function regularSickReview2027(month,contracts,absences,attendance) {
  const ordinary=contracts.filter(contract=>['hpp','dpp','dpc'].includes(contract.employment_kind))
  const [contract]=ordinary
  const daily=contract?.work_pattern==='regular' && Number(contract?.schedule_days_per_week)===5
    ? Math.round(Number(contract.schedule_hours_per_week ?? contract.weekly_hours)*60/5) : 0
  const [year,index]=month.split('-').map(Number)
  const end=dayAt(Date.UTC(year,index,0))
  if (!absences.some(row=>row.request_type==='sick' && row.status==='approved' && row.date_to>=month+'-01' && row.date_from<=end)) return null
  if (contracts.length!==1 || ordinary.length!==1 || contract.employment_kind!=='hpp' || contract.small_scale_employment
      || contract.health_insurance_participation===false || !daily) {
    throw new Error('Náhradu za nemoc u souběhu úvazků nebo nepravidelného rozvrhu ověřte podle rozhodnutí a rozpisu směn.')
  }
  const workByDate=date=>{
    const row=attendance.find(item=>item.attendance_date===date && item.day_type==='work' && verifiedShift(item))
    return row?.payable_minutes || 0
  }
  const days=sickCalendar2027(month,absences,workByDate,daily)
  const covered=new Set(days.map(day=>day.date))
  const paidHolidayMinutes=[...paidHolidays].map(day=>'2027-'+day).filter(date=>{
    const weekday=new Date(stamp(date)).getUTCDay()
    return date.startsWith(month+'-') && !covered.has(date) && weekday>0 && weekday<6
  }).length*daily
  return { contractId:contract.id,days,paidHolidayMinutes,minutes:days.reduce((total,row)=>total+(row.employer?row.shiftMinutes:0),0) }
}

export function sickHealthMinimum2027(fullMinimum,month,sickDays) {
  const [year, value]=month.split('-').map(Number)
  const days=new Date(Date.UTC(year,value,0)).getUTCDate()
  return Math.round(fullMinimum*(days-sickDays)/days)
}
