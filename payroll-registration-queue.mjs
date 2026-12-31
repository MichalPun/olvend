import { registrationKind } from './payroll-cssz-registration.mjs'

const datePattern = /^\d{4}-\d{2}-\d{2}$/
const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/
const date = new Intl.DateTimeFormat('cs-CZ', { dateStyle: 'medium', timeZone: 'UTC' })
const startLabel = 'Přihláška'
const endLabel = 'Ověřit odhlášku'
const evidenceLabel = 'Ověřit evidenci ČSSZ'

function addDays(day, offset) {
  const utc = new Date(day + 'T00:00:00Z')
  utc.setUTCDate(utc.getUTCDate() + offset)
  return utc.toISOString().slice(0, 10)
}

export function endConfirmation(contract, record) {
  const confirmation = record?.endConfirmation
  if (datePattern.test(contract.valid_to) && confirmation?.endDate === contract.valid_to &&
      ['employer', 'registry'].includes(confirmation.source)) return confirmation
}

export function endConfirmationLabel(confirmation) {
  return confirmation.source === 'registry' ? 'Skončení potvrzeno exportem ČSSZ.' : 'Odhlášeno mimo OLVEND podle potvrzení zaměstnavatele.'
}

function submissionTask(submission) {
  if (submission?.state === 'cssz_rejected') return {
    state: 'attention', canRetry: true, note: 'ČSSZ podání zamítla. Zkontrolujte opravené podklady a podejte znovu.',
  }
  if (submission?.state === 'cssz_accepted') return {
    state: 'waiting', note: 'ČSSZ podání přijala. Záznam čeká na doplnění výsledku do mzdové karty.',
  }
  if (submission?.state === 'sent') return {
    state: 'waiting', note: `Podáno do ISDS · ${submission.message_id}. Čeká na výsledek ČSSZ.`,
  }
  if (submission?.state === 'sending') return {
    state: 'attention', note: 'Ověřte stav ve složce Odeslané. Výsledek odeslání není potvrzený.',
  }
  if (submission?.state === 'rejected') return { state: 'attention', note: 'ISDS podání odmítlo. Zkontrolujte podklady.' }
}

export function csszTasksForMonth(month, contracts, drafts = [], { employees = [], includeCompleted = false, submissionStates = [] } = {}) {
  if (!monthPattern.test(month)) return []
  const from = month + '-01'
  const [year, value] = month.split('-').map(Number)
  const to = new Date(Date.UTC(year, value, 0)).toISOString().slice(0, 10)
  const oldestEnd = addDays(from, -8)
  const latestStart = addDays(to, 8)
  const saved = new Map(drafts.map(draft => [`${draft.contract_id}:${draft.action}`, draft]))
  const submissions = new Map(submissionStates.map(submission => [`${submission.contract_id}:${submission.action}`, submission]))
  const inactivePeople = new Set(employees.filter(person => person.active === false).map(person => person.id))
  const firstDates = new Map()
  for (const contract of contracts) {
    if (!contract.version_group_id || !datePattern.test(contract.valid_from)) continue
    const old = firstDates.get(contract.version_group_id)
    if (!old || contract.valid_from < old) firstDates.set(contract.version_group_id, contract.valid_from)
  }
  const tasks = []
  for (const contract of contracts) {
    if (!contract.current_version || !Object.hasOwn(registrationKind, contract.employment_kind)) continue
    const first = firstDates.get(contract.version_group_id) || contract.valid_from
    const startDraft = saved.get(contract.id + ':start')
    const eventDate = startDraft?.fields?.eventDate
    const start = datePattern.test(eventDate) ? eventDate : first
    const end = contract.valid_to
    const endInPeriod = datePattern.test(end) && end >= oldestEnd && end <= to
    if (endInPeriod) {
      const draft = saved.get(contract.id + ':end')
      const confirmation = endConfirmation(contract, draft?.fields || draft)
      if (confirmation && includeCompleted) {
        tasks.push({ contract, date: end, action: 'end', label: 'Vyřízená odhláška', note: endConfirmationLabel(confirmation) })
      }
      if (!confirmation) {
        const submission = submissionTask(submissions.get(contract.id + ':end'))
        tasks.push({ contract, date: end, action: 'end', label: submission?.state === 'waiting' ? 'Odhláška' : endLabel,
          state: 'attention', saved: Boolean(draft) && (!submission || submission.canRetry === true),
          note: contract.jmhz_employment_id ? 'Ověřte, zda už je skončení evidováno u ČSSZ.' : 'Ověřte, zda už je odhlášeno. Pro nové podání je potřeba ID zaměstnání.',
          ...submission })
      }
    }
    const endsBeforeMonth = datePattern.test(end) && end < from
    if (contract.jmhz_employment_id || contract.status === 'ended' || endsBeforeMonth ||
      (datePattern.test(start) && start > latestStart)) continue
    const savedStart = Boolean(startDraft)
    if (inactivePeople.has(contract.employee_id) && contract.status === 'draft' &&
      contract.record_state === 'draft' && !start && !end && !contract.signed_on && !savedStart) continue
    const newStart = datePattern.test(start) && start >= from && start >= '2027-01-01' && contract.valid_from === first
    const label = newStart ? startLabel : evidenceLabel
    const note = contract.record_state !== 'locked' ? 'Úvazek čeká na uzamčení na mzdové kartě.'
      : newStart ? 'Doplňte a ověřte podklady k přihlášce.' : 'U tohoto vztahu chybí ID zaměstnání nebo doložený začátek.'
    const submission = submissionTask(submissions.get(contract.id + ':start'))
    tasks.push({ contract, date: start, action: 'start', label, note, state: 'attention', saved: savedStart && (!submission || submission.canRetry === true), ...submission })
  }
  return tasks.sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.action.localeCompare(b.action))
}

export function renderCsszTasks(host, { month, tasks, employees }) {
  const people = new Map(employees.map(person => [person.id, person]))
  if (!tasks.length) {
    const empty = document.createElement('p')
    empty.className = 'muted'
    empty.textContent = 'Z úvazků pro toto období nevyplývá žádná další registrace ke kontrole.'
    host.replaceChildren(empty)
    return
  }
  const table = document.createElement('table')
  const header = table.createTHead().insertRow()
  for (const label of ['Zaměstnanec a úvazek', 'Událost', 'Stav v OLVENDU', '']) {
    const th = document.createElement('th')
    th.scope = 'col'
    th.textContent = label
    header.append(th)
  }
  const body = table.createTBody()
  for (const task of tasks) {
    const { contract } = task
    const employee = people.get(contract.employee_id)
    const row = body.insertRow()
    const name = employee ? `${employee.surname} ${employee.name}` : 'Zaměstnanecká karta'
    row.insertCell().textContent = `${name} · ${registrationKind[contract.employment_kind]} · ${contract.job_title || 'bez pozice'}`
    row.insertCell().textContent = task.date ? `${task.label} · ${date.format(new Date(task.date + 'T00:00:00Z'))}` : task.label
    row.insertCell().textContent = task.saved ? `Návrh uložený. ${task.note}` : task.note
    const link = document.createElement('a')
    const canOpen = task.action === 'end' || contract.record_state === 'locked'
    link.href = registrationTaskUrl(task, month)
    link.className = 'switch'
    link.textContent = canOpen ? 'Otevřít podklad' : 'Mzdové karty'
    row.insertCell().append(link)
  }
  const wrap = document.createElement('div')
  wrap.className = 'table-wrap'
  wrap.append(table)
  host.replaceChildren(wrap)
}

export function registrationTaskUrl({ contract, action }, month) {
  if (action !== 'end' && contract.record_state !== 'locked') {
    return './payroll-cards.html?' + new URLSearchParams({ employee: contract.employee_id, review: 'contracts' })
  }
  const query = new URLSearchParams({ month, contract: contract.id, action })
  return `./payroll-registration.html?${query}${action === 'end' ? '#selection' : '#draft'}`
}
