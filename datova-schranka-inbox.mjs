import { supabase } from './supabase.js'
import { initializeDatabox } from './payroll-isds.mjs?v=20261225-databox'

const api = 'https://olvend-mail-service.onrender.com/isds'
const dateTime = new Intl.DateTimeFormat('cs-CZ', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Prague' })
const sizeFormat = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 1 })
const date = value => value && Number.isFinite(Date.parse(value)) ? dateTime.format(new Date(value)) : '—'
const byteLabel = bytes => bytes >= 1_000_000 ? `${sizeFormat.format(bytes / 1_000_000)} MB`
  : bytes >= 1000 ? `${sizeFormat.format(bytes / 1000)} kB` : `${bytes} B`
const sentStates = { 1:'Podáno', 2:'Čeká na dodání', 3:'Příloha neprošla kontrolou', 4:'Dodáno', 5:'Doručeno fikcí',
  6:'Doručeno', 7:'Přečteno', 8:'Nedoručitelné', 9:'Odstraněno', 10:'V datovém trezoru' }

async function request(action, input = {}, signal) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw Object.assign(new Error('Přihlaste se do OLVENDU.'), { status: 401 })
  const response = await fetch(`${api}/${action}`, {
    method: 'POST', cache: 'no-store', credentials: 'omit', signal,
    headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw Object.assign(new Error(data?.error || 'Služba datové schránky není dostupná.'), { status: response.status })
  }
  return response
}

function save(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = filename
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}

function facts(host, pairs) {
  host.replaceChildren(...pairs.map(([label, value]) => {
    const group = document.createElement('div')
    const term = document.createElement('dt')
    const description = document.createElement('dd')
    term.textContent = label
    description.textContent = value || '—'
    group.append(term, description)
    return group
  }))
}

function attachmentBytes(base64) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(base64)
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0))
}

function previewMime(name, bytes) {
  if (/\.pdf$/i.test(name) && new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-') return 'application/pdf'
  if (/\.png$/i.test(name) && [137,80,78,71,13,10,26,10].every((value, index) => bytes[index] === value)) return 'image/png'
  if (/\.jpe?g$/i.test(name) && [255,216,255].every((value, index) => bytes[index] === value)) return 'image/jpeg'
  return null
}

function fileRow(file, previewUrls) {
  const li = document.createElement('li')
  const description = document.createElement('span')
  const name = document.createElement('strong')
  const size = document.createElement('small')
  const download = document.createElement('button')
  name.textContent = file.name
  size.textContent = byteLabel(file.size ?? Math.floor(file.base64.length * .75))
  description.append(name, size)
  download.type = 'button'
  download.className = 'switch'
  download.setAttribute('aria-label', `Stáhnout ${file.name}`)
  download.textContent = 'Stáhnout'
  download.onclick = () => save(new Blob([attachmentBytes(file.base64)], { type: 'application/octet-stream' }), file.name)
  li.append(description)
  if (/\.(pdf|png|jpe?g)$/i.test(file.name)) {
    const type = previewMime(file.name, attachmentBytes(file.base64.slice(0, 12)))
    if (type) {
      const preview = document.createElement('button')
      preview.className = 'switch'
      preview.type = 'button'
      preview.textContent = 'Náhled'
      preview.setAttribute('aria-label', `Otevřít náhled ${file.name}`)
      let url
      preview.onclick = () => {
        if (!url) {
          url = URL.createObjectURL(new Blob([attachmentBytes(file.base64)], { type }))
          previewUrls.add(url)
        }
        window.open(url, '_blank', 'noopener,noreferrer')
      }
      li.append(preview)
    }
  }
  li.append(download)
  return li
}

export async function initializeInbox(host) {
  const get = selector => host.querySelector(selector)
  const workspace = host.closest('#databox')
  const historyPanel = workspace.querySelector('#isds')
  const notice = get('[data-inbox-status]')
  const open = get('[data-inbox-open]')
  const hide = get('[data-inbox-close]')
  const results = get('[data-inbox-results]')
  const list = get('[data-inbox-list]')
  const detail = get('[data-inbox-detail]')
  const files = get('[data-inbox-files]')
  const previous = get('[data-inbox-prev]')
  const next = get('[data-inbox-next]')
  const original = get('[data-inbox-original]')
  const receipt = get('[data-inbox-receipt]')
  const attachmentStatus = get('[data-inbox-attachment-status]')
  const retry = get('[data-inbox-attachment-retry]')
  const previewUrls = new Set()
  const folders = { received: null, sent: null }
  let folder = 'received'
  let selected
  let available = false
  let historyOpened = false
  let listRequest
  let filesRequest

  function clearDetail() {
    filesRequest?.abort()
    for (const url of previewUrls) URL.revokeObjectURL(url)
    previewUrls.clear()
    selected = null
    get('[data-inbox-placeholder]').hidden = false
    detail.hidden = files.hidden = retry.hidden = true
    files.replaceChildren()
    attachmentStatus.textContent = ''
  }

  async function loadFiles(message) {
    filesRequest?.abort()
    const active = new AbortController()
    filesRequest = active
    attachmentStatus.textContent = 'Načítám přílohy…'
    retry.hidden = true
    try {
      const response = await request('inbox/attachments', { id: message.id }, active.signal)
      const data = await response.json()
      if (active.signal.aborted || selected !== message) return
      files.replaceChildren(...data.files.map(file => fileRow(file, previewUrls)))
      files.hidden = !data.files.length
      attachmentStatus.textContent = files.hidden ? 'Zpráva nemá samostatné přílohy.' : ''
    } catch (error) {
      if (active.signal.aborted) return
      attachmentStatus.textContent = error.message
      retry.hidden = false
    }
  }

  function select(message, clicked) {
    if (selected === message) return
    clearDetail()
    selected = message
    list.querySelector('[aria-current]')?.removeAttribute('aria-current')
    clicked.setAttribute('aria-current', 'true')
    const outgoing = folder === 'sent'
    const title = get('[data-inbox-subject]')
    title.textContent = message.subject || 'Bez předmětu'
    facts(get('[data-inbox-info]'), [
      [outgoing ? 'Adresát' : 'Odesílatel', outgoing ? message.recipient : message.sender],
      ['ID protistrany', outgoing ? message.recipientId : message.senderId],
      ['Číslo zprávy', message.id],
      ['Dodáno', date(message.delivered)],
      ['Doručeno', date(message.accepted)],
      ...(outgoing ? [['Stav', sentStates[message.state]]] : []),
    ])
    original.hidden = message.large
    get('[data-inbox-portal]').hidden = !message.large
    get('[data-inbox-placeholder]').hidden = true
    get('[data-inbox-attachment-section]').hidden = message.large
    detail.hidden = false
    if (matchMedia('(max-width: 760px)').matches) title.focus()
    if (outgoing && !message.large) attachmentStatus.textContent = 'Přílohy jsou součástí originálu ZFO.'
    if (!outgoing && !message.large) void loadFiles(message)
  }

  function render() {
    clearDetail()
    const view = folders[folder]
    const incoming = folder === 'received'
    const label = incoming ? 'přijaté' : 'odeslané'
    results.hidden = !view || (view.page === 1 && !view.messages.length)
    hide.hidden = !view
    open.textContent = `${view ? 'Obnovit' : 'Načíst'} ${label} zprávy`
    open.disabled = !available
    notice.textContent = view
      ? view.messages.length ? '' : `V této části schránky nejsou žádné ${label} zprávy.`
      : available ? '' : 'Příjem zpráv vyžaduje nastavený účet ISDS.'
    list.replaceChildren(...(view?.messages || []).map(message => {
      const item = document.createElement('li')
      const button = document.createElement('button')
      const title = document.createElement('strong')
      const subtitle = document.createElement('small')
      title.textContent = message.subject || 'Bez předmětu'
      subtitle.textContent = `${(incoming ? message.sender : message.recipient) || '—'} · ${date(message.delivered)}`
      button.type = 'button'
      button.dataset.messageId = message.id
      button.append(title, subtitle)
      button.onclick = () => select(message, button)
      item.append(button)
      return item
    }))
    previous.disabled = !view || view.page <= 1
    next.disabled = !view?.hasMore
    get('[data-inbox-page]').textContent = view ? `Strana ${view.page}` : ''
  }

  async function load(page) {
    listRequest?.abort()
    const active = new AbortController()
    listRequest = active
    const target = folder
    const incoming = target === 'received'
    open.disabled = previous.disabled = next.disabled = true
    notice.textContent = 'Načítám seznam zpráv…'
    try {
      const response = await request(`inbox/${incoming ? 'list' : 'sent'}`, { page, confirmDelivery: incoming }, active.signal)
      const result = await response.json()
      if (active.signal.aborted) return
      folders[target] = result
      render()
    } catch (error) {
      if (active.signal.aborted) return
      if (error.status === 401 || error.status === 403) folders[target] = null
      render()
      notice.textContent = error.message
    }
  }

  function showFolder(key) {
    listRequest?.abort()
    clearDetail()
    folder = key
    host.hidden = key === 'history'
    historyPanel.hidden = key !== 'history'
    workspace.querySelectorAll('[data-folder]').forEach(button => {
      if (button.dataset.folder === key) button.setAttribute('aria-current', 'page')
      else button.removeAttribute('aria-current')
    })
    if (key === 'history') {
      if (!historyOpened) {
        historyOpened = true
        void initializeDatabox(historyPanel)
      }
      return
    }
    get('[data-inbox-delivery]').hidden = key !== 'received'
    render()
  }

  workspace.querySelectorAll('[data-folder]').forEach(button => {
    button.onclick = () => showFolder(button.dataset.folder)
  })
  const callback = new URLSearchParams(location.search)
  if (callback.has('sessionId') || callback.has('appToken') || callback.get('isds') === 'error') showFolder('history')
  open.onclick = () => load(1)
  previous.onclick = () => { if (folders[folder]?.page > 1) void load(folders[folder].page - 1) }
  next.onclick = () => { if (folders[folder]?.hasMore) void load(folders[folder].page + 1) }
  hide.onclick = () => {
    listRequest?.abort()
    folders[folder] = null
    render()
  }
  retry.onclick = () => { if (selected) void loadFiles(selected) }

  async function download(button, type) {
    const message = selected
    if (!message) return
    button.disabled = true
    try {
      const response = await request(`inbox/${type}`, { id: message.id, sent: folder === 'sent' })
      save(await response.blob(), `${type === 'receipt' ? 'dorucenka' : 'zprava'}-${message.id}.zfo`)
    } catch (error) {
      notice.textContent = error.message
    } finally { button.disabled = false }
  }

  original.onclick = () => download(original, 'original')
  receipt.onclick = () => download(receipt, 'receipt')
  try {
    const settings = await (await request('inbox/availability')).json()
    available = settings.available === true
    if (available) initializeCompose(workspace, settings, result => {
      folders.sent = null
      showFolder('sent')
      notice.textContent = `Datová zpráva ${result.messageId} podána do ISDS.`
    })
    if (folder !== 'history') render()
  } catch (error) {
    notice.textContent = error.message
  }
}

function toBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1))
    reader.onerror = () => reject(new Error(`Soubor ${file.name} se nepodařilo načíst.`))
    reader.readAsDataURL(file)
  })
}

function initializeCompose(host, settings, onSent) {
  const modal = host.querySelector('#compose')
  const get = selector => modal.querySelector(selector)
  const form = get('[data-compose-form]')
  const close = get('[data-compose-close]')
  const lookup = get('[data-compose-lookup]')
  const fileInput = get('[data-compose-files]')
  const list = get('[data-compose-file-list]')
  const review = get('[data-compose-review]')
  const status = get('[data-compose-status]')
  const paid = get('[data-compose-paid]')
  const checked = get('[data-compose-paid-check]')
  const send = get('[data-compose-send]')
  const edit = get('[data-compose-edit]')
  const recipientInput = form.elements.recipient
  const files = []
  const sendingAvailable = settings.outboxEnabled === true
  const allowedExtensions = new Set(settings.outboxFileExtensions || [])
  if (allowedExtensions.size) fileInput.accept = [...allowedExtensions].map(ext => '.' + ext).join(',')
  let recipient
  let pending
  let sending = false
  let lookupRequest

  const newMessage = host.querySelector('[data-compose-open]')
  newMessage.disabled = false
  newMessage.onclick = () => modal.showModal()
  close.onclick = () => modal.close()
  modal.addEventListener('cancel', event => { if (sending) event.preventDefault() })

  function renderFiles() {
    list.replaceChildren(...files.map((file, index) => {
      const row = document.createElement('li')
      const name = document.createElement('span')
      const remove = document.createElement('button')
      name.textContent = `${file.name} · ${byteLabel(file.size)}`
      remove.type = 'button'
      remove.className = 'switch'
      remove.textContent = 'Odebrat'
      remove.setAttribute('aria-label', `Odebrat ${file.name}`)
      remove.onclick = () => { files.splice(index, 1); renderFiles() }
      row.append(name, remove)
      return row
    }))
    list.hidden = !files.length
  }

  function reset() {
    pending = null
    form.hidden = false
    review.hidden = true
    status.textContent = ''
  }

  modal.addEventListener('close', () => {
    if (!pending) status.textContent = ''
  })
  recipientInput.oninput = () => {
    lookupRequest?.abort()
    recipient = null
    lookup.disabled = false
    get('[data-compose-recipient]').textContent = ''
  }
  lookup.onclick = async () => {
    if (!recipientInput.reportValidity()) return
    lookupRequest?.abort()
    const active = new AbortController()
    lookupRequest = active
    lookup.disabled = true
    const feedback = get('[data-compose-recipient]')
    feedback.textContent = 'Ověřuji adresáta v ISDS…'
    try {
      const response = await request('outbox/recipient', { recipient: recipientInput.value }, active.signal)
      const data = await response.json()
      if (active.signal.aborted) return
      recipient = data
      feedback.textContent = [recipient.name, recipient.address, recipient.id].filter(Boolean).join(' · ')
    } catch (error) {
      if (!active.signal.aborted) feedback.textContent = error.message
    } finally {
      if (lookupRequest === active) lookup.disabled = false
    }
  }

  fileInput.onchange = () => {
    const rejected = []
    for (const file of fileInput.files) {
      if (allowedExtensions.size && !allowedExtensions.has(file.name.split('.').at(-1).toLowerCase())) {
        rejected.push(file.name)
        continue
      }
      if (!files.some(previous => previous.name === file.name && previous.size === file.size && previous.lastModified === file.lastModified)) files.push(file)
    }
    fileInput.value = ''
    status.textContent = rejected.length ? `Nepodporované přílohy: ${rejected.join(', ')}.` : ''
    renderFiles()
  }

  function updateSendButton() {
    send.disabled = !sendingAvailable || !pending || sending || pending.attempted || (!paid.hidden && !checked.checked)
  }

  form.onsubmit = event => {
    event.preventDefault()
    status.textContent = ''
    const subject = form.elements.subject.value.trim()
    const text = form.elements.message.value.trim()
    const attachments = text ? [new File([text], 'zprava.txt', { type:'text/plain' }), ...files] : [...files]
    if (!recipient || recipient.id !== recipientInput.value.trim().toLowerCase()) {
      status.textContent = 'Nejdřív ověřte schránku adresáta.'
      lookup.focus()
      return
    }
    if (!subject || !attachments.length || attachments.some(file => !file.size)) {
      status.textContent = 'Doplňte předmět a neprázdný text nebo přílohu.'
      return
    }
    if (attachments.length > 100 || attachments.reduce((sum, file) => sum + file.size, 0) > 20_000_000) {
      status.textContent = 'Zpráva může mít až 100 písemností a celkem nejvýše 20 MB.'
      return
    }
    if (!['DZ', 'PDZ', 'ALL'].includes(recipient.options)) {
      status.textContent = 'Do této schránky nyní nelze odeslat zprávu.'
      return
    }
    pending = { requestId: crypto.randomUUID(), subject, recipient: recipient.id, attachments, attempted:false }
    facts(get('[data-compose-review-info]'), [['Adresát', recipient.name], ['ID schránky', recipient.id], ['Předmět', subject]])
    get('[data-compose-review-files]').replaceChildren(...attachments.map(file => {
      const row = document.createElement('li')
      row.textContent = `${file.name} · ${byteLabel(file.size)}`
      return row
    }))
    paid.hidden = recipient.options === 'DZ'
    checked.checked = false
    get('[data-compose-send-hint]').textContent = sendingAvailable
      ? 'Po potvrzení se zpráva podá přímo do ISDS.'
      : 'Odesílání z této schránky zatím není zapnuté.'
    updateSendButton()
    form.hidden = true
    review.hidden = false
    edit.focus()
  }

  checked.onchange = updateSendButton
  edit.onclick = () => { reset(); form.elements.subject.focus() }
  send.onclick = async () => {
    if (send.disabled) return
    pending.attempted = sending = close.disabled = edit.disabled = true
    let needsVerification = false
    let submitted = false
    updateSendButton()
    status.textContent = 'Odesílám zprávu do ISDS…'
    try {
      const encoded = []
      for (const file of pending.attachments) encoded.push({ name:file.name, base64: await toBase64(file) })
      submitted = true
      const response = await request('outbox/send', {
        requestId:pending.requestId, recipient:pending.recipient, subject:pending.subject,
        confirmed:true, acceptPaid:checked.checked, files:encoded,
      })
      const result = await response.json()
      form.reset()
      files.length = 0
      recipient = null
      renderFiles()
      get('[data-compose-recipient]').textContent = ''
      reset()
      modal.close()
      onSent(result)
    } catch (error) {
      needsVerification = submitted && (error.status === 409 || !error.status || error.status >= 500)
      status.textContent = needsVerification
        ? 'Výsledek není potvrzený. Před novým pokusem zkontrolujte odeslané zprávy v ISDS.'
        : error.message
    } finally {
      sending = close.disabled = false
      edit.disabled = needsVerification
      updateSendButton()
    }
  }
}

const inbox = document.getElementById('inbox')
if (inbox) void initializeInbox(inbox)
