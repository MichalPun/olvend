const day = 24 * 60 * 60 * 1000
const refreshInterval = 5 * 60 * 1000
const countFormat = new Intl.NumberFormat('cs-CZ')
const pluralRules = new Intl.PluralRules('cs-CZ')
const pragueDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit', day: '2-digit' })
const pragueOffset = new Intl.DateTimeFormat('en', { timeZone: 'Europe/Prague', timeZoneName: 'shortOffset' })
const reminderFormat = new Intl.DateTimeFormat('cs-CZ', {
  timeZone: 'Europe/Prague', day: 'numeric', month: 'numeric', hour: 'numeric', minute: '2-digit',
})
const weekdays = ['nedel', 'pondel', 'utery', 'stred', 'ctvrte', 'pate', 'sobot']

function reminderTime(message, now) {
  const localDate = new Date(`${pragueDate.format(now)}T08:00:00Z`)
  const weekday = weekdays.findIndex(stem => new RegExp(`\\b${stem}`).test(message))
  if (weekday >= 0) {
    localDate.setUTCDate(localDate.getUTCDate() + ((weekday - localDate.getUTCDay() + 7) % 7 || 7))
  } else if (/\b(zitra|pozitri)\b/.test(message)) {
    localDate.setUTCDate(localDate.getUTCDate() + (message.includes('pozitri') ? 2 : 1))
  } else {
    return null
  }
  const time = message.match(/\bv (\d{1,2})(?::(\d{2}))?(?: hod(?:in)?\b|\s|$)/)
  if (time) {
    const [, hours, minutes = '0'] = time
    if (Number(hours) > 23 || Number(minutes) > 59) return null
    localDate.setUTCHours(Number(hours), Number(minutes))
  }
  const zone = pragueOffset.formatToParts(localDate).find(part => part.type === 'timeZoneName').value
  const hourOffset = Number(zone.replace('GMT', ''))
  return localDate.getTime() - hourOffset * 60 * 60 * 1000
}

export function interpretDashboardReply(value, now = Date.now(), waitingForDate = false) {
  const message = value.toLocaleLowerCase('cs-CZ').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim()
  if (/\b(nepripomin|neodklad|zrus)/.test(message)) return { type: 'help' }
  const asksToDefer = /\b(odloz|pripomen|nech|vratme|udelam|podivam|zkontroluju)\b/.test(message)
  const dayOnly = /^(?:(?:v|ve|na|az)\s+)*(zitra|pozitri|pondeli|utery|stredu|ctvrtek|patek|sobotu|nedeli)[.!]?$/.test(message)
  if (asksToDefer || dayOnly || waitingForDate) {
    const until = reminderTime(message, now)
    if (until) return { type: 'remind', until }
    const hours = message.match(/\bza (\d{1,2}) hodin(?:u|y)?\b/)
    if (hours && Number(hours[1]) > 0) return { type: 'remind', until: now + Number(hours[1]) * 60 * 60 * 1000 }
    if (asksToDefer && !/\bpozdeji\b/.test(message)) return { type: 'when' }
  }
  if (/\bpozdeji\b/.test(message)) return { type: 'remind', until: now + day }
  if (/\b(hotovo|dokoncen[oy]|vyresen[oy]|over|zkontroluj|stav|aktualizuj|obnov)\b/.test(message)
      || /\b(uz jsem|uz je|uz jsou|je to hotov)/.test(message)) return { type: 'check' }
  if (/\b(dalsi|preskoc)\b/.test(message)) return { type: 'next' }
  if (/^(?:ano,?\s+)?otevri\b/.test(message)) return { type: 'open' }
  if (/\b(co (?:dnes |ted |vsechno )?(?:hori|visi|resit)|cim (?:mam )?zacit|co (?:mam |mame )?resit (?:prvni|nejdriv)|priorit)/.test(message)) {
    return { type: 'overview' }
  }
  if (/^(kter|kolik (?:toho|aut|soupis|jich|je|zbyva)|co (?:presne )?chyb|vypis|seznam|podrobnosti|jaka je spotreba)/.test(message)) {
    const vehiclesOnly = /\b(aut[ao]|vozidl|vozy)/.test(message)
    const area = /\b(dochaz|smen)/.test(message) ? 'Docházka'
      : /\b(prodej|trzb|automat)/.test(message) ? 'Prodeje'
        : /\b(spotreb|paliv|tankovan|kilometr|najet|nadlimit|nad limit)/.test(message) ? 'Vozidla'
          : /\b(servis|zasah|oprav)/.test(message) ? 'Servis'
            : /\b(tras|vyjezd)/.test(message) ? 'Trasy'
              : /\b(inventur|soupis)/.test(message) || (vehiclesOnly && /\b(chyb|zbyv)/.test(message)) ? 'Sklad' : null
    return { type: 'details', vehiclesOnly, area }
  }
  return { type: 'conversation' }
}


function counted(count, forms) {
  return `${countFormat.format(count)} ${forms[pluralRules.select(count)] || forms.other}`
}

function checked(result) {
  if (result.error) throw result.error
  return result
}

async function operationsQuestions(supabase) {
  const { data } = checked(await supabase.rpc('get_ai_dispatcher_alerts_v64'))
  if (!Array.isArray(data?.alerts)) throw new Error('Provozní kontroly nejsou dostupné.')
  return data.alerts.map(alert => ({
    key: `operations:${alert.type}:${alert.machine_id || ''}:${alert.visit_id || ''}`,
    area: 'Provoz',
    subject: alert.title,
    text: alert.severity === 'critical'
      ? 'Provozní kontrola našla kritickou odchylku.'
      : 'Provozní kontrola našla výjimku při doplňování.',
    priority: alert.severity === 'critical' ? 0 : 2,
    detail: alert.detail,
    href: /^(routes-detail\.html\?id=|machines\.html\?machine=)\d+$/.test(alert.href)
      ? alert.href : 'routes.html',
    action: 'Otevřít provozní detail',
  }))
}

export function dailyOperationsQuestions(data) {
  return [
    ...data.service.map(item => ({
      key: `service:${item.id}:${item.critical}:${item.due}:${item.unassigned}`,
      area: 'Servis',
      subject: item.title || 'Servisní požadavek',
      text: item.critical ? 'Kritický servis čeká na vyřešení.'
        : item.due ? 'Servis má termín dnes nebo už je po termínu.' : 'Servis zatím nemá řešitele.',
      detail: [
        item.due_date ? `Evidovaný termín ${item.due_date}.` : '',
        item.unassigned ? 'Čeká na přiřazení řešitele.' : '',
      ].filter(Boolean).join(' '),
      priority: item.critical || item.due ? 0 : 2,
      href: 'technical-jobs.html?tab=service',
      action: 'Otevřít servis',
    })),
    ...data.routes.map(item => ({
      key: `route:${item.id}:${item.late}`,
      area: 'Trasy',
      subject: item.title || 'Plánovaná trasa',
      text: item.late ? 'Trasa po plánovaném termínu je stále otevřená.' : 'Blížící se trasa nemá přiřazeného operátora.',
      detail: `Plánované datum ${item.planning_date}.`,
      priority: 1,
      href: `routes-detail.html?id=${encodeURIComponent(item.id)}`,
      action: 'Otevřít trasu',
    })),
    ...data.vehicle_logs.map(item => ({
      key: `vehicle-log:${item.id}`,
      area: 'Vozidla',
      subject: [item.plate, item.name].filter(Boolean).join(' · ') || 'Provozní záznam vozidla',
      text: 'Provozní záznam vozidla čeká na kontrolu.',
      detail: `Datum záznamu ${item.log_date}.`,
      priority: 2,
      href: 'vehicles.html',
      action: 'Otevřít vozidla',
    })),
  ]
}

async function dailyQuestions(supabase) {
  const { data } = checked(await supabase.rpc('get_dashboard_daily_operations_v1'))
  return dailyOperationsQuestions(data)
}

const monitoringAreas = new Set(['Docházka', 'Prodeje', 'Vozidla'])
const attendanceReason = {
  approval: 'Docházka čeká na schválení.',
  review: 'Docházka čeká na kontrolu.',
  unclosed: 'Směna z minulého dne je v evidenci stále otevřená.',
}

export function operationalMonitorQuestions(data) {
  const salesDate = data.sales_day
  const sales = new Intl.NumberFormat('cs-CZ', {
    style: 'currency', currency: 'CZK', maximumFractionDigits: 0,
  })
  const coverage = data.sales_coverage
  return [
    ...data.attendance.map(item => ({
      key: `attendance:${item.id}:${item.reason}`,
      area: 'Docházka',
      subject: item.employee_name || 'Docházkový záznam',
      text: attendanceReason[item.reason],
      detail: `Datum směny ${item.attendance_date}.`,
      href: `hr.html?day=${encodeURIComponent(item.id)}`,
      action: 'Otevřít docházku',
    })),
    ...data.fuel.map(item => ({
      key: `fuel:${item.id}:${item.last_on}`,
      area: 'Vozidla',
      subject: [item.plate, item.name].filter(Boolean).join(' · '),
      text: 'Orientační spotřeba překročila limit vozidla.',
      detail: `${countFormat.format(item.consumption)} l / 100 km při limitu ${countFormat.format(item.limit_l)}. Výpočet z ${item.segments} úseků mezi tankováními, celkem ${countFormat.format(item.km)} km.`,
      href: 'report-vehicles.html',
      action: 'Otevřít report vozidel',
    })),
    ...(coverage?.needs_review ? [{
      key: `sales-coverage:${salesDate}`,
      area: 'Prodeje',
      text: 'Prodeje za uzavřený den jsou plošně slabší nebo chybějí údaje.',
      detail: `${salesDate} eviduje prodeje u ${coverage.with_sales} z ${coverage.comparable} srovnatelných automatů. Evidovaná částka ${sales.format(coverage.observed)}, obvyklá ${sales.format(coverage.expected)}. Před posouzením zohledni provozní režim daného dne a přenos dat.`,
      href: `report-telemetry.html?report=sales-machine&date=${encodeURIComponent(salesDate)}`,
      action: 'Otevřít prodeje',
    }] : []),
    ...data.sales_drops.map(item => ({
      key: `sales-drop:${item.id}:${salesDate}`,
      area: 'Prodeje',
      subject: [item.evidence_number == null ? '' : `EV ${item.evidence_number}`, item.name].filter(Boolean).join(' · '),
      text: `Evidované prodeje jsou o ${item.drop_pct} % nižší než obvykle.`,
      detail: `${salesDate} eviduje ${sales.format(item.amount ?? 0)}. Typický prodej ve stejný den týdne je ${sales.format(item.normal)} (srovnání ${item.days} dnů).`,
      href: `report-telemetry.html?report=sales-machine&machine=${encodeURIComponent(item.id)}&date=${encodeURIComponent(salesDate)}`,
      action: 'Otevřít prodeje automatu',
    })),
  ]
}

async function monitorQuestions(supabase) {
  const { data } = checked(await supabase.rpc('get_dashboard_assistant_monitors_v1'))
  return operationalMonitorQuestions(data)
}

async function inventoryQuestions(supabase) {
  const { data } = checked(await supabase.rpc('stock_year_end_2026'))
  if (!data?.can_admin || !Array.isArray(data.sheets)) throw new Error('Inventury nejsou dostupné.')
  const pending = data.sheets.filter(sheet => !sheet.completed)
  if (!pending.length) return []

  const label = counted(pending.length, {
    one: 'inventurní soupis', few: 'inventurní soupisy', other: 'inventurních soupisů',
  })
  return [{
    key: `inventory:${pending.map(sheet => sheet.id).sort().join(',')}`,
    area: 'Sklad',
    text: `V uzávěrce zbývá dokončit ${label}. Chceš otevřít inventury?`,
    detail: data.captured_at
      ? 'Půlnoční záznam je uložený. Zbývá fyzická kontrola a potvrzení soupisů.'
      : 'Půlnoční záznam se zatím v evidenci nezobrazuje.',
    pending,
    weight: pending.length,
    priority: 1,
    href: 'inventory-year-end.html',
    action: 'Otevřít inventury',
  }]
}

async function invoiceQuestions(supabase) {
  const { data } = checked(await supabase.from('finance_ai_questions_v2')
    .select('id,question,explanation,invoice:finance_received_invoices!inner(id,internal_number,document_number,supplier_name)')
    .eq('status', 'open')
    .eq('invoice.processing_state', 'waiting_answer')
    .order('blocking', { ascending: false })
    .order('id')
    .limit(50))

  return (data || []).map(({ id, question, explanation, invoice }) => ({
    key: `invoice:${id}`,
    area: 'Přijaté faktury',
    subject: [invoice.internal_number || invoice.document_number, invoice.supplier_name]
      .filter(Boolean).join(' · '),
    text: question,
    detail: explanation,
    href: `finance-ai.html?invoice=${encodeURIComponent(invoice.id)}`,
    action: 'Otevřít dotaz u faktury',
  }))
}

async function intakeQuestions(supabase) {
  const { count, data } = checked(await supabase.from('finance_document_intake_queue')
    .select('id', { count: 'exact' })
    .is('invoice_id', null)
    .in('status', ['needs_review', 'failed'])
    .order('id', { ascending: false })
    .limit(1))
  if (!count) return []

  const label = counted(count, { one: 'přílohu', few: 'přílohy', other: 'příloh' })
  return [{
    key: `intake:${data[0].id}:${count}`,
    weight: count,
    area: 'Příjem dokladů',
    text: `V příjmu dokladů je potřeba prověřit ${label}. Chceš otevřít frontu?`,
    detail: 'Fronta ukáže důvod kontroly u každé přílohy.',
    href: 'finance-ai.html?review=1#invoicePanel',
    action: 'Otevřít přílohy',
  }]
}

async function bankQuestions(supabase) {
  const { count, data } = checked(await supabase.from('finance_bank_transaction_overview_v2')
    .select('id', { count: 'exact' })
    .eq('work_queue_scope', 'current')
    .in('workflow_state', ['review', 'partial_review'])
    .order('id', { ascending: false })
    .limit(1))
  if (!count) return []

  const label = counted(count, { one: 'pohyb', few: 'pohyby', other: 'pohybů' })
  return [{
    key: `bank:${data[0].id}:${count}`,
    weight: count,
    area: 'Banka',
    text: `V bance je potřeba zkontrolovat ${label}. Chceš otevřít přehled?`,
    href: 'liabilities.html?tab=bank',
    action: 'Otevřít párování',
  }]
}

const sources = [
  ['provozní kontroly', operationsQuestions],
  ['inventury', inventoryQuestions],
  ['běžný provoz', dailyQuestions],
  ['bankovní pohyby', bankQuestions],
  ['příjem dokladů', intakeQuestions],
  ['dotazy k fakturám', invoiceQuestions],
  ['docházka, spotřeba a prodeje', monitorQuestions],
]

const pendingQueues = new WeakMap()

function loadAssistantQueue(supabase) {
  const running = pendingQueues.get(supabase)
  if (running) return running
  const request = Promise.allSettled(sources.map(([, query]) => query(supabase))).then(results => {
    const questions = results.flatMap((result, index) => result.status === 'fulfilled'
      ? result.value.map(question => ({ ...question, source: sources[index][0] })) : [])
      .sort((a, b) => (a.priority ?? 3) - (b.priority ?? 3))
    const failedSources = sources.filter((_, index) => results[index].status === 'rejected').map(([label]) => label)
    const capped = [
      ['provozní kontroly', null, 50], ['dotazy k fakturám', null, 50],
      ['běžný provoz', 'Servis', 15], ['běžný provoz', 'Trasy', 15], ['běžný provoz', 'Vozidla', 10],
    ].some(([source, area, limit]) => questions.filter(item => item.source === source && (!area || item.area === area)).length >= limit)
    return { questions, failedSources, capped }
  }).finally(() => pendingQueues.delete(supabase))
  pendingQueues.set(supabase, request)
  return request
}

const reminderKey = employeeId => `olvend:dashboard-assistant:v1:${employeeId}`

function readReminders(employeeId) {
  try {
    return new Map(JSON.parse(localStorage.getItem(reminderKey(employeeId)) || '[]'))
  } catch {
    return new Map()
  }
}

export function pendingAssistantCount(questions, deferred, now = Date.now()) {
  return questions.reduce((sum, item) => sum + (deferred.get(item.key) > now ? 0 : (item.weight ?? 1)), 0)
}

function announceAssistantQueue(employeeId, queue, deferred) {
  const detail = {
    employeeId,
    count: pendingAssistantCount(queue.questions, deferred),
    incomplete: queue.capped || queue.failedSources.length > 0,
  }
  window.dispatchEvent(new CustomEvent('olvend-assistant-count', { detail }))
  return detail
}

export function startAssistantBadge(supabase, employeeId) {
  const badges = document.querySelectorAll('[data-assistant-count]')
  if (!badges.length) return
  const cacheKey = `olvend:assistant-count:v1:${employeeId}`
  let lastLoad = 0

  function update(badgeData) {
    for (const badge of badges) {
      badge.hidden = !badgeData.count && !badgeData.incomplete
      badge.textContent = badgeData.count > 99 ? '99+' : badgeData.incomplete
        ? (badgeData.count ? `${badgeData.count}+` : '–') : String(badgeData.count)
      const description = badgeData.incomplete
        ? (badgeData.count ? `Nejméně ${badgeData.count} položek k řešení. Část kontrol není kompletní.`
          : 'Počet položek zatím není známý. Část kontrol není dostupná.')
        : `${badgeData.count} položek k řešení`
      badge.setAttribute('aria-label', description)
      badge.title = description
    }
  }

  window.addEventListener('olvend-assistant-count', ({ detail }) => {
    if (detail.employeeId !== employeeId) return
    lastLoad = Date.now()
    update(detail)
    try { sessionStorage.setItem(cacheKey, JSON.stringify({ ...detail, savedAt: lastLoad })) } catch {}
  })
  try {
    const cached = JSON.parse(sessionStorage.getItem(cacheKey) || 'null')
    if (cached?.savedAt > Date.now() - refreshInterval) {
      lastLoad = cached.savedAt
      update(cached)
    }
  } catch {}

  async function refresh(force = false) {
    if (document.hidden || (!force && Date.now() - lastLoad < refreshInterval)) return
    const queue = await loadAssistantQueue(supabase)
    announceAssistantQueue(employeeId, queue, readReminders(employeeId))
  }

  document.addEventListener('visibilitychange', () => void refresh())
  window.addEventListener('storage', event => { if (event.key === reminderKey(employeeId)) void refresh(true) })
  window.addEventListener('pageshow', event => { if (event.persisted) void refresh() })
  window.setInterval(() => void refresh(), refreshInterval)
  void refresh()
}

export function startDashboardAssistant(root, supabase, employeeId) {
  const find = name => root.querySelector(`[data-assistant="${name}"]`)
  const status = find('status')
  const topics = find('topics')
  const area = find('area')
  const subject = find('subject')
  const prompt = find('prompt')
  const detail = find('detail')
  const actions = find('actions')
  const open = find('open')
  const next = find('next')
  const later = find('later')
  const refresh = find('refresh')
  const history = find('history')
  const form = find('form')
  const input = find('input')
  const send = find('send')
  const storageKey = reminderKey(employeeId)
  let deferred = readReminders(employeeId)
  let latestQueue
  let questions = []
  let currentKey
  let failedSources = []
  let loading
  let replying = false
  let timeQuestionKey
  const modelConversation = []
  let lastLoad = 0

  const activeQuestions = () => questions.filter(question => !(deferred.get(question.key) > Date.now()))

  function render() {
    const active = activeQuestions()
    const question = active.find(item => item.key === currentKey) || active[0]
    currentKey = question?.key
    status.textContent = question && active.length > 1
      ? `${active.indexOf(question) + 1} z ${active.length}`
      : ''
    area.textContent = question?.area || ''
    area.hidden = !question
    subject.textContent = question?.subject || ''
    subject.hidden = !question?.subject
    prompt.textContent = question?.text || (failedSources.length === sources.length
      ? 'Kontroly se nepodařilo načíst.'
      : failedSources.length
        ? 'V načtených kontrolách nic nečeká.'
        : questions.length
          ? 'Všechny zobrazené otázky máš odložené.'
          : 'Teď tu není žádná otázka k rozhodnutí.')
    detail.textContent = [question?.detail, failedSources.length
      ? `Nepodařilo se načíst: ${failedSources.join(', ')}.` : null].filter(Boolean).join(' ')
    detail.hidden = !detail.textContent
    actions.hidden = !question
    next.hidden = active.length < 2
    form.hidden = false
    const topicItems = [...new Map(active.map(item => [item.area,
      item.pending ? `Inventury · ${item.pending.length}` : item.area,
    ])).entries()]
    topics.replaceChildren(...topicItems.map(([name, label]) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = label
      button.setAttribute('aria-pressed', String(name === question?.area))
      button.addEventListener('click', () => {
        currentKey = activeQuestions().find(item => item.area === name)?.key
        render()
        Array.from(topics.children).find(item => item.textContent === label)?.focus()
      })
      return button
    }))
    topics.hidden = topicItems.length < 2
    if (question) {
      open.href = question.href
      open.textContent = question.action
    } else {
      open.removeAttribute('href')
    }
  }

  function load() {
    if (loading) return loading
    refresh.disabled = true
    root.setAttribute('aria-busy', 'true')
    loading = loadAssistantQueue(supabase)
      .then(queue => {
        latestQueue = queue
        failedSources = queue.failedSources
        const expired = new Set()
        for (const [key, until] of deferred) {
          if (!(until > Date.now()) && Number.isFinite(until)) expired.add(key)
        }
        questions = queue.questions
        const dueQuestion = questions.find(question => expired.has(question.key))
        for (const question of questions) {
          if (expired.has(question.key)) deferred.delete(question.key)
        }
        if (dueQuestion) {
          currentKey = dueQuestion.key
          saveReminders()
          addMessage('Vrací se otázka, kterou sis nechal připomenout.')
        }
        lastLoad = Date.now()
        announceAssistantQueue(employeeId, queue, deferred)
        render()
      })
      .finally(() => {
        loading = null
        refresh.disabled = false
        root.removeAttribute('aria-busy')
      })
    return loading
  }

  function addMessage(text, speaker = 'assistant') {
    const message = document.createElement('p')
    const isUser = speaker === 'user'
    message.classList.toggle('dashboard-assistant-user', isUser)
    message.setAttribute('aria-label', isUser ? 'Tvoje odpověď' : 'Asistent OLVENDU')
    message.textContent = text
    history.hidden = false
    history.append(message)
    if (history.childElementCount > 12) history.firstElementChild.remove()
    history.scrollTop = history.scrollHeight
  }

  function nextQuestion() {
    const active = activeQuestions()
    const index = active.findIndex(question => question.key === currentKey)
    if (active.length < 2) return false
    currentKey = active[(index + 1) % active.length]?.key
    render()
    return true
  }

  function saveReminders() {
    try {
      localStorage.setItem(storageKey, JSON.stringify([...deferred]))
      return true
    } catch {
      return false
    }
  }

  function remind(question, until) {
    deferred.set(question.key, until)
    const location = saveReminders()
      ? 'na této nástěnce v tomto prohlížeči'
      : 'pokud tato stránka zůstane otevřená'
    addMessage(`Připomenu to ${reminderFormat.format(until)} ${location}.`)
    if (latestQueue) announceAssistantQueue(employeeId, latestQueue, deferred)
    render()
  }

  function explain(question, vehiclesOnly) {
    if (question.pending) {
      const remaining = vehiclesOnly
        ? question.pending.filter(sheet => sheet.scope === 'vehicle') : question.pending
      return remaining.length
        ? `V evidenci ještě čeká na potvrzení:\n${remaining.map(sheet => `• ${sheet.title}`).join('\n')}`
        : 'Všechny soupisy vozidel už jsou potvrzené.'
    }
    return [question.subject, question.text, question.detail].filter(Boolean).join('\n')
  }

  function summarize() {
    const active = activeQuestions()
    const first = active[0]
    if (!first) return failedSources.length
      ? 'V dostupných kontrolách teď nic nečeká. Některé zdroje se nepodařilo načíst.'
      : questions.length ? 'Otázky jsou teď odložené.' : 'V propojených kontrolách teď nic nečeká.'

    currentKey = first.key
    render()
    const totals = new Map()
    for (const question of active) {
      totals.set(question.area, (totals.get(question.area) || 0) + (question.weight ?? 1))
    }
    const overview = [...totals].map(([area, count]) => `• ${area} · ${countFormat.format(count)}`)
    return [`Jako první bych řešil oblast ${first.area}.`, first.subject, first.detail || first.text,
      '', ...overview].filter(value => value != null).join('\n')
  }

  async function answerConversation(value, topic) {
    const messages = [...modelConversation, { role: 'user', content: value }].slice(-7)
    const result = await supabase.functions.invoke('dashboard-assistant', { body: { messages, topic } })
    if (result.error || !result.data?.reply) throw new Error('Odpověď konverzační služby není dostupná.')
    const answer = String(result.data.reply)
    modelConversation.splice(0, modelConversation.length, ...messages,
      { role: 'assistant', content: answer.slice(0, 1000) })
    addMessage(answer)
  }

  next.addEventListener('click', nextQuestion)
  later.addEventListener('click', () => {
    const question = questions.find(item => item.key === currentKey)
    if (question) remind(question, Date.now() + day)
  })

  form.addEventListener('submit', async event => {
    event.preventDefault()
    const text = input.value.trim()
    const question = questions.find(item => item.key === currentKey)
    if (!text || replying) return
    input.value = ''
    addMessage(text, 'user')
    const reply = interpretDashboardReply(text, Date.now(), !!question && timeQuestionKey === question.key)
    timeQuestionKey = reply.type === 'when' ? question?.key : null

    if (reply.type === 'overview') {
      addMessage(summarize())
    } else if (reply.type === 'conversation') {
      replying = true
      send.disabled = true
      try {
        await answerConversation(text, question?.area)
      } catch {
        addMessage('Širší konverzace je teď nedostupná. Můžu přesto ukázat konkrétní otevřenou věc nebo poradit, čím začít.')
      } finally {
        replying = false
        send.disabled = false
      }
    } else if (reply.type === 'details' && reply.area) {
      const matches = questions.filter(item => item.area === reply.area)
      if (matches.length) {
        addMessage(matches.map(item => explain(item, reply.vehiclesOnly)).join('\n\n'))
      } else {
        const relatedSources = reply.area === 'Sklad' ? ['inventury']
          : monitoringAreas.has(reply.area) ? ['docházka, spotřeba a prodeje', ...(reply.area === 'Vozidla' ? ['běžný provoz'] : [])]
            : ['běžný provoz']
        addMessage(relatedSources.some(source => failedSources.includes(source))
          ? 'Tuto oblast se teď nepodařilo načíst.'
          : `V oblasti ${reply.area} teď v napojených kontrolách nic nečeká.`)
      }
    } else if (!question) {
      addMessage(summarize())
    } else if (reply.type === 'remind') {
      remind(question, reply.until)
    } else if (reply.type === 'when') {
      addMessage('Kdy ti to mám připomenout? Napiš třeba „zítra“, „v pondělí“ nebo „za 2 hodiny“.')
    } else if (reply.type === 'details') {
      addMessage(explain(question, reply.vehiclesOnly))
    } else if (reply.type === 'next') {
      addMessage(nextQuestion() ? 'Přecházím na další otázku.' : 'Další otázka teď nečeká.')
    } else if (reply.type === 'open' || (!question.subject && /^ano[.!]?$/i.test(text))) {
      open.click()
    } else if (reply.type === 'check') {
      replying = true
      send.disabled = true
      try {
        await load()
        const remaining = questions.find(item => item.key === question.key
          || (item.area === question.area && ['Sklad', 'Banka', 'Příjem dokladů'].includes(question.area)))
        if (failedSources.includes(question.source)) {
          addMessage('Stav se teď nepodařilo ověřit. Zkus to za chvíli.')
        } else if (remaining) {
          addMessage(`Po kontrole zůstává otevřeno. ${explain(remaining, false)}`)
        } else {
          addMessage('Ověřil jsem aktuální evidenci. Tato otázka už v otevřené frontě není.')
        }
      } finally {
        replying = false
        send.disabled = false
      }
    } else {
      addMessage('Můžeš se zeptat, co přesně chybí, požádat o kontrolu stavu nebo mi napsat, kdy se k tomu máme vrátit. Zkus třeba „Které soupisy chybí?“ nebo „Připomeň mi to v pondělí“.')
    }
    if (!form.hidden && (document.activeElement === send || document.activeElement === input)) input.focus()
  })

  refresh.addEventListener('click', load)
  function refreshIfStale() {
    if (!document.hidden && Date.now() - lastLoad >= refreshInterval) load()
  }

  window.setInterval(refreshIfStale, refreshInterval)
  document.addEventListener('visibilitychange', refreshIfStale)
  window.addEventListener('pageshow', event => { if (event.persisted) load() })
  window.addEventListener('storage', event => {
    if (event.key !== storageKey) return
    deferred = readReminders(employeeId)
    if (latestQueue) announceAssistantQueue(employeeId, latestQueue, deferred)
    render()
  })
  root.hidden = false
  void load()
}
