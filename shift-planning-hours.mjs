const fixedHolidays = ['01-01', '05-01', '05-08', '07-05', '07-06', '09-28', '10-28', '11-17', '12-24', '12-25', '12-26']
const workKinds = new Set(['hpp', 'dpp', 'dpc'])
const leaveTypes = new Set(['day_off', 'holiday', 'vacation', 'sick'])

export function czechHolidays(year) {
  // Gregorian computus gives Easter Sunday for the calendar year.
  const cycle = year % 19
  const century = Math.floor(year / 100)
  const remainder = year % 100
  const correction = Math.floor((century + 8) / 25)
  const epact = (19 * cycle + century - Math.floor(century / 4) - Math.floor((century - correction + 1) / 3) + 15) % 30
  const weekday = (32 + 2 * (century % 4) + 2 * Math.floor(remainder / 4) - epact - remainder % 4) % 7
  const adjustment = Math.floor((cycle + 11 * epact + 22 * weekday) / 451)
  const easter = epact + weekday - 7 * adjustment + 114
  const easterMonth = Math.floor(easter / 31) - 1
  const easterDay = easter % 31 + 1
  const movableHolidays = [-2, 1].map(offset =>
    new Date(Date.UTC(year, easterMonth, easterDay + offset)).toISOString().slice(0, 10))
  return new Set([...fixedHolidays.map(day => `${year}-${day}`), ...movableHolidays])
}

export function shiftPlanScope(employee, contracts, hasRecordedContract = contracts.length > 0) {
  const workContracts = contracts.filter(row => workKinds.has(row.employment_kind))
  const [contract] = workContracts
  const scope = {
    from: employee.employment_start_date,
    to: employee.employment_end_date,
    dailyMinutes: null,
    weeklyHours: null,
    source: 'no-fund',
  }
  if (workContracts.length > 1) return { ...scope, source: 'multiple' }
  if (!contract) {
    const weeklyHours = Number(employee.contracted_weekly_hours)
    return hasRecordedContract || !(weeklyHours > 0) ? scope :
      { ...scope, dailyMinutes: weeklyHours * 12, weeklyHours, source: 'profile' }
  }
  const weeklyHours = Number(contract.schedule_hours_per_week ?? contract.weekly_hours)
  const regularWeek = !contract.changesInMonth && contract.employment_kind === 'hpp' && contract.work_pattern === 'regular'
    && Number(contract.schedule_days_per_week ?? 5) === 5 && weeklyHours > 0
  return {
    ...scope,
    from: contract.valid_from || scope.from,
    to: contract.valid_to || scope.to,
    weeklyHours: weeklyHours > 0 ? weeklyHours : null,
    dailyMinutes: regularWeek ? weeklyHours * 12 : null,
    source: contract.changesInMonth ? 'change' : regularWeek ? 'contract' : 'no-fund',
  }
}

export function onShiftPlanDate(scope, iso) {
  return (!scope.from || scope.from <= iso) && (!scope.to || iso <= scope.to)
}

function timeInMinutes(value) {
  if (!value) return null
  const [hours, minutes] = value.split(':').map(Number)
  return hours * 60 + minutes
}

function coveredMinutes(intervals, from = 0, to = 1440) {
  let total = 0
  let previousEnd = from
  for (const [start, end] of intervals) {
    const coveredStart = Math.max(start, previousEnd)
    const coveredEnd = Math.min(end, to)
    if (coveredEnd > coveredStart) {
      total += coveredEnd - coveredStart
      previousEnd = coveredEnd
    }
  }
  return total
}

export function approvedVacationOn(requests, iso) {
  return requests.filter(request => request.date_from <= iso && request.date_to >= iso)
}

export function shiftPlanBalance(scope, assignments) {
  let plannedMinutes = 0
  let fundMinutes = 0
  let holidayMinutes = 0
  let vacationMinutes = 0
  for (const { day, assignment, vacations } of assignments) {
    if (!onShiftPlanDate(scope, day.iso)) continue
    const saved = assignment?.status === 'cancelled' ? null : assignment
    const workMinutes = saved && !leaveTypes.has(saved.shift_type) ? Number(saved.planned_minutes || 0) : 0
    const dailyMinutes = day.isWeekend ? 0 : (scope.dailyMinutes ?? 0)
    fundMinutes += dailyMinutes
    if (day.isHoliday || saved?.shift_type === 'holiday') {
      plannedMinutes += workMinutes
      if (!workMinutes) holidayMinutes += dailyMinutes
      continue
    }
    const fullVacation = saved?.shift_type === 'vacation' || vacations.some(request => !request.start_time || !request.end_time)
    if (fullVacation) {
      vacationMinutes += dailyMinutes
      continue
    }
    const intervals = vacations.map(request => [timeInMinutes(request.start_time), timeInMinutes(request.end_time)])
      .sort(([startA], [startB]) => startA - startB)
    const workStart = timeInMinutes(saved?.planned_start)
    const workEnd = timeInMinutes(saved?.planned_end)
    const overlap = workMinutes && workStart !== null && workEnd !== null
      ? coveredMinutes(intervals, workStart, workEnd) : 0
    plannedMinutes += workMinutes - Math.min(workMinutes, overlap)
    vacationMinutes += Math.min(dailyMinutes, coveredMinutes(intervals))
  }
  const accountedMinutes = plannedMinutes + holidayMinutes + vacationMinutes
  return {
    plannedMinutes: Math.round(plannedMinutes),
    targetMinutes: scope.dailyMinutes === null ? null : Math.round(fundMinutes),
    holidayMinutes: Math.round(holidayMinutes),
    vacationMinutes: Math.round(vacationMinutes),
    accountedMinutes: Math.round(accountedMinutes),
    diffMinutes: scope.dailyMinutes === null ? null : Math.round(accountedMinutes - fundMinutes),
  }
}

export function effectiveShiftContractVersions(contracts) {
  const currentVersions = new Map(contracts.filter(row => row.current_version && row.record_state === 'locked')
    .map(row => [row.version_group_id || row.id, Number(row.version_no)]))
  // A withdrawn amendment can have a higher version number than the restored contract.
  return contracts.filter(row => row.record_state !== 'superseded'
    || !(Number(row.version_no) > (currentVersions.get(row.version_group_id || row.id) ?? Infinity)))
}

export function shiftContractsOn(contracts, employeeId, iso) {
  const employeeContracts = contracts.filter(row => row.employee_id === employeeId)
  const versions = effectiveShiftContractVersions(employeeContracts)
    .filter(row => workKinds.has(row.employment_kind)
      && ['locked', 'superseded'].includes(row.record_state) && row.valid_from && row.valid_from <= iso)
    .sort((a, b) => b.valid_from.localeCompare(a.valid_from) || Number(b.version_no || 0) - Number(a.version_no || 0))
  const byRelation = new Map()
  for (const version of versions) {
    const relation = version.version_group_id || version.id
    if (!byRelation.has(relation)) byRelation.set(relation, version)
  }
  return [...byRelation.values()].filter(row => !row.valid_to || row.valid_to >= iso)
}

export function shiftPlanHppBalances(employee, relationships, versions, assignments) {
  const hppContracts = relationships.filter(contract => contract.employment_kind === 'hpp')
  if (!hppContracts.length) return []

  const relationId = contract => contract.version_group_id || contract.id
  const relationsByVersion = new Map(versions.map(contract => [contract.id, relationId(contract)]))
  const days = assignments.map(entry => {
    const eligible = shiftContractsOn(versions, employee.id, entry.day.iso)
    const assignment = entry.assignment
    const assignedRelation = assignment?.contract_id
      ? relationsByVersion.get(assignment.contract_id)
      : eligible.length === 1 ? relationId(eligible[0]) : null
    const activeHpp = eligible.filter(contract => contract.employment_kind === 'hpp')
    return { entry, assignment, assignedRelation, activeHpp }
  })

  return hppContracts.map(contract => {
    const scope = shiftPlanScope(employee, [contract])
    const relation = relationId(contract)
    let vacationNeedsContract = false
    const contractDays = days.map(({ entry, assignment, assignedRelation, activeHpp }) => {
      const explicitVacation = assignment?.shift_type === 'vacation' && assignment.status !== 'cancelled'
      const onlyHpp = activeHpp.length === 1 && relationId(activeHpp[0]) === relation
      const ambiguousVacation = activeHpp.length > 1 && (entry.vacations.length || explicitVacation)
        && !entry.day.isHoliday && !entry.day.isWeekend && onShiftPlanDate(scope, entry.day.iso)
      vacationNeedsContract ||= Boolean(ambiguousVacation)

      const workForContract = assignedRelation === relation && !leaveTypes.has(assignment?.shift_type)
      const leaveForContract = assignment?.shift_type === 'holiday' || (explicitVacation && onlyHpp)
      return { ...entry, assignment: workForContract || leaveForContract ? assignment : null, vacations: onlyHpp ? entry.vacations : [] }
    })
    return { contract, scope, vacationNeedsContract, ...shiftPlanBalance(scope, contractDays) }
  })
}

export function assignableShiftContract(contracts, { employeeId, iso, shiftType, requestedId, preserveId }) {
  if (leaveTypes.has(shiftType)) return null
  const options = shiftContractsOn(contracts, employeeId, iso)
  if (requestedId) {
    const original = contracts.find(row => row.id === requestedId && row.employee_id === employeeId)
    const active = options.find(row => row.id === requestedId ||
      (original?.version_group_id && row.version_group_id === original.version_group_id))
    if (active) return active.id
    if (!original && requestedId === preserveId) return preserveId
    throw new Error('Dříve vybraný úvazek v den směny neplatí. Vyberte platný úvazek.')
  }
  if (options.length > 1) throw new Error('Zaměstnanec má v den směny více úvazků. Vyberte jeden pro tuto směnu.')
  return options[0]?.id || null
}
