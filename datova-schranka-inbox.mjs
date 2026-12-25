import { supabase } from './supabase.js'

const api = 'https://olvend-mail-service.onrender.com/isds/inbox'
const dateTime = new Intl.DateTimeFormat('cs-CZ', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Prague' })
const date = value => value && Number.isFinite(Date.parse(value)) ? dateTime.format(new Date(value)) : '—'

async function request(action, input = {}) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Přihlaste se do OLVENDU.')
  const response = await fetch(`${api}/${action}`, {
    method: 'POST', cache: 'no-store', credentials: 'omit',
    headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw Object.assign(new Error(data?.error || 'Služba přijatých zpráv není dostupná.'), { status: response.status })
  }
  return response
}

function save(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = filename
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

export async function initializeInbox(host) {
  const get = selector => host.querySelector(selector)
  const output = get('output')
  const open = get('[data-inbox-open]')
  const close = get('[data-inbox-close]')
  const results = get('[data-inbox-results]')
  const tbody = get('tbody')
  const detail = get('[data-inbox-detail]')
  const files = get('[data-inbox-files]')
  const prev = get('[data-inbox-prev]')
  const next = get('[data-inbox-next]')
  const original = get('[data-inbox-original]')
  const receipt = get('[data-inbox-receipt]')
  const attachments = get('[data-inbox-attachments]')
  let selected
  let page = 1
  let hasNext = false
  let revision = 0

  function clearDetail() {
    selected = null
    detail.hidden = files.hidden = true
    files.replaceChildren()
  }

  function clearMessages() {
    revision += 1
    tbody.replaceChildren()
    clearDetail()
    close.hidden = results.hidden = true
    open.textContent = 'Načíst přijaté zprávy'
  }

  function select(message) {
    clearDetail()
    selected = message
    get('[data-inbox-subject]').textContent = message.subject || 'Bez předmětu'
    get('[data-inbox-info]').textContent = `${message.sender || '—'} · Zpráva ${message.id} · Doručeno ${date(message.accepted)}`
    original.hidden = attachments.hidden = message.large
    get('[data-inbox-portal]').hidden = !message.large
    detail.hidden = false
  }

  function render({ messages, page: currentPage, hasMore }) {
    page = currentPage
    hasNext = hasMore
    prev.disabled = page <= 1
    next.disabled = !hasMore
    clearDetail()
    tbody.replaceChildren(...messages.map(message => {
      const row = document.createElement('tr')
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'switch'
      button.textContent = message.subject || 'Bez předmětu'
      button.onclick = () => select(message)
      row.insertCell().append(button)
      row.insertCell().textContent = message.sender || '—'
      row.insertCell().textContent = date(message.delivered)
      row.insertCell().textContent = date(message.accepted)
      return row
    }))
    results.hidden = messages.length === 0 && page === 1
    output.textContent = messages.length ? `Přijaté zprávy · strana ${page}` : 'V tomto přehledu nejsou žádné přijaté zprávy.'
  }

  async function load(targetPage) {
    const currentRevision = ++revision
    const response = await request('list', { page: targetPage, confirmDelivery: true })
    const data = await response.json()
    if (revision !== currentRevision) return
    render(data)
    close.hidden = false
    open.textContent = 'Obnovit přijaté zprávy'
  }

  async function run(button, task) {
    button.disabled = true
    try { await task() }
    catch (error) {
      if (error.status === 401 || error.status === 403) clearMessages()
      output.textContent = error.message
    } finally {
      if (button === prev) button.disabled = page <= 1
      else if (button === next) button.disabled = !hasNext
      else button.disabled = false
    }
  }

  open.onclick = () => run(open, () => load(1))
  prev.onclick = () => { if (page > 1) void run(prev, () => load(page - 1)) }
  next.onclick = () => { if (hasNext) void run(next, () => load(page + 1)) }
  close.onclick = () => {
    clearMessages()
    output.textContent = ''
  }

  async function download(type) {
    const message = selected
    if (!message) return
    const response = await request(type, { id: message.id })
    save(await response.blob(), `${type === 'receipt' ? 'dorucenka' : 'zprava'}-${message.id}.zfo`)
  }

  original.onclick = () => run(original, () => download('original'))
  receipt.onclick = () => run(receipt, () => download('receipt'))
  attachments.onclick = () => run(attachments, async () => {
    const message = selected
    if (!message) return
    const response = await request('attachments', { id: message.id })
    const data = await response.json()
    if (selected !== message) return
    files.replaceChildren(...data.files.map(file => {
      const li = document.createElement('li')
      const button = document.createElement('button')
      button.className = 'switch'
      button.type = 'button'
      button.textContent = file.name
      button.onclick = () => save(new Blob([Uint8Array.from(atob(file.base64), character => character.charCodeAt(0))], { type: 'application/octet-stream' }), file.name)
      li.append(button)
      return li
    }))
    files.hidden = !data.files.length
    if (files.hidden) output.textContent = 'Zpráva nemá samostatné přílohy.'
  })

  try {
    const availability = await (await request('availability')).json()
    open.disabled = !availability.available
    if (!availability.available) output.textContent = 'Pro přijaté zprávy je potřeba nastavit uživatelský účet ISDS.'
  } catch (error) {
    output.textContent = error.message
  }
}
