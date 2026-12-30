import { supabase } from './supabase.js?v=20261129-external-v3'
import { mailApiDownload } from './mail-api.js'

const $ = (id) => document.getElementById(id)
const preview = new URL(location.href).searchParams.get('preview') === '1'
const READY_ID = 'ready-current'
const money = (value, currency = 'CZK') => new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: currency || 'CZK', maximumFractionDigits: 2 }).format(Number(value || 0))
const pragueDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit', day: '2-digit' })
const formatDate = (value) => value ? new Intl.DateTimeFormat('cs-CZ').format(new Date(`${String(value).slice(0, 10)}T12:00:00`)) : '—'
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))

const demoDocuments = [
  { id: 1, number: 'FP260572', supplier: 'Microsoft Ireland Operations Ltd.', documentNumber: 'E0400P9N8K', category: 'Software', taxable: '2026-11-16', net: 12980, vat: 0, total: 12980, currency: 'CZK', payment: 'Uhrazeno' },
  { id: 2, number: 'FP260571', supplier: 'T-Mobile Czech Republic a.s.', documentNumber: '9211008844', category: 'Telekomunikace', taxable: '2026-11-14', net: 18460, vat: 3876.60, total: 22336.60, currency: 'CZK', payment: 'Uhrazeno' },
]

let packages = []
let packageData = null
let documents = []
let busy = false

function setStatus(text, type = '') {
  $('statusText').textContent = text
  $('statusStrip').className = `accountant-status ${type}`.trim()
}

async function functionErrorMessage(error, fallback) {
  const response = error?.context
  if (response && typeof response.clone === 'function') {
    try {
      const payload = await response.clone().json()
      if (payload?.error) return String(payload.error)
    } catch { /* use the SDK message below */ }
  }
  return error?.message || fallback
}

function statusLabel(status, virtual = false) {
  if (virtual) return 'K předání'
  if (status === 'accepted') return 'Převzato'
  if (status === 'downloaded') return 'Staženo'
  if (status === 'ready') return 'Připraveno'
  return 'Předáno'
}

function periodLabel(row) {
  if (!row?.period_start || !row?.period_end) return 'Bez určeného období'
  const start = new Date(`${row.period_start}T12:00:00`)
  const end = new Date(`${row.period_end}T12:00:00`)
  if (start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear()) return new Intl.DateTimeFormat('cs-CZ', { month: 'long', year: 'numeric' }).format(end)
  return `${formatDate(row.period_start)} – ${formatDate(row.period_end)}`
}

function currentTotals(rows) {
  return rows.reduce((sum, row) => {
    const rate = Number(row.exchangeRate || 1) || 1
    return { net: sum.net + Number(row.net || 0) * rate, vat: sum.vat + Number(row.vat || 0) * rate, total: sum.total + Number(row.total || 0) * rate }
  }, { net: 0, vat: 0, total: 0 })
}

function renderPackages() {
  $('packageCount').textContent = packages.length
  $('packageList').innerHTML = packages.length ? packages.map((row) => `
    <button class="package-card ${String(row.id) === String(packageData?.id) ? 'active' : ''} ${row.virtual ? 'virtual-ready' : ''}" data-package-id="${escapeHtml(row.id)}" type="button">
      <span class="package-card-top"><strong>${escapeHtml(row.package_number || 'Účetní balíček')}</strong><span class="package-status ${row.status === 'accepted' ? 'accepted' : ''} ${row.status === 'downloaded' ? 'downloaded' : ''}">${statusLabel(row.status, row.virtual)}</span></span>
      <span class="package-period">${escapeHtml(periodLabel(row))}</span>
      <span class="package-card-bottom"><span>${Number(row.document_count || 0)} faktur</span><strong>${money(row.gross_total || 0)}</strong></span>
    </button>`).join('') : '<div class="empty-package"><strong>Zatím tu nic není</strong><span>Jakmile OLVEND připraví faktury pro účetní, objeví se zde balíček ke stažení.</span></div>'
  document.querySelectorAll('.package-card').forEach((button) => button.addEventListener('click', () => selectPackage(button.dataset.packageId).catch((error) => setStatus(error.message, 'error'))))
}

function previousMonth(today = new Date()) {
  const [year, month] = pragueDate.format(today).split('-').map(Number)
  const isoDate = (value) => value.toISOString().slice(0, 10)
  return [isoDate(new Date(Date.UTC(year, month - 2, 1))), isoDate(new Date(Date.UTC(year, month - 1, 0)))]
}

function updateReadySelection() {
  const from = $('periodFrom').value
  const to = $('periodTo').value
  const rows = packageData.documents
  const invalidRange = from && to && from > to
  const hasRange = Boolean(from || to)
  const undatedCount = rows.filter((row) => !row.taxable).length
  documents = invalidRange ? [] : hasRange
    ? rows.filter((row) => row.taxable && (!from || row.taxable >= from) && (!to || row.taxable <= to))
    : rows

  const result = $('periodResult')
  result.classList.toggle('error', Boolean(invalidRange || (!hasRange && undatedCount)))
  $('periodTo').setAttribute('aria-invalid', String(Boolean(invalidRange)))
  const count = `Vybráno ${documents.length} z ${rows.length} připravených dokladů.`
  if (invalidRange) result.textContent = 'Datum Do musí být stejné nebo pozdější než datum Od.'
  else if (undatedCount && hasRange) result.textContent = `${count} Doklady bez obou dat jsou mimo výběr (${undatedCount}).`
  else if (undatedCount) result.textContent = `${count} Export blokuje chybějící DUZP i datum vystavení u ${undatedCount} dokladů.`
  else result.textContent = count

  for (const field of $('periodForm').elements) field.disabled = busy
  $('clearPeriodBtn').disabled = busy || !hasRange
}

function renderDocuments() {
  const isReady = packageData?.virtual === true
  $('periodFilter').hidden = !isReady
  if (isReady) updateReadySelection()
  const summary = isReady ? virtualPackage(documents) : packageData
  const totals = currentTotals(documents)
  $('packageTitle').textContent = packageData?.package_number || 'Připravené faktury'
  $('packageDescription').textContent = isReady ? 'Tyto doklady OLVEND zabalí do kontrolního Excelu, Money XML a orazítkovaných PDF při jednom stažení.' : packageData ? `${periodLabel(packageData)} · archiv již vytvořeného účetního balíčku.` : 'Zatím nebyly předány žádné podklady.'
  $('metricReady').textContent = summary?.document_count ?? documents.length
  $('metricPeriod').textContent = summary ? periodLabel(summary) : '—'
  $('metricNet').textContent = packageData ? money(summary?.net_total ?? totals.net) : '—'
  $('metricVat').textContent = packageData ? money(summary?.vat_total ?? totals.vat) : '—'
  $('metricTotal').textContent = packageData ? money(summary?.gross_total ?? totals.total) : '—'
  $('accountantVisibleCount').textContent = documents.length
  $('accountantVisibleTotal').textContent = packageData ? money(summary?.gross_total ?? totals.total) : '—'
  $('downloadReadyBtn').disabled = busy || !packageData || (isReady ? !documents.length || documents.some((row) => !row.taxable) : !packageData.storage_path)
  $('downloadButtonLabel').textContent = isReady ? 'Stáhnout vybrané doklady' : 'Stáhnout celý balíček'
  $('downloadHint').textContent = isReady ? 'Excel + Money XML + PDF' : packageData?.storage_path ? 'Hotový archiv ZIP' : 'Souhrnný ZIP není dostupný'
  $('documentBody').innerHTML = documents.length ? documents.map((row) => `
    <tr><td><strong class="invoice-number">${escapeHtml(row.number || '—')}</strong></td><td><strong>${escapeHtml(row.supplier || '—')}</strong></td><td>${escapeHtml(row.documentNumber || '—')}</td><td><span class="invoice-category">${escapeHtml(row.category || 'Nezařazeno')}</span></td><td>${formatDate(row.taxable)}</td><td class="money"><strong>${money(row.total, row.currency)}</strong></td><td><span class="payment-status ${row.payment === 'Uhrazeno' ? 'paid' : ''}">${escapeHtml(row.payment)}</span></td><td class="download-column"><button class="invoice-download" data-invoice-id="${row.id}" type="button"><span aria-hidden="true">↓</span> PDF</button></td></tr>`).join('') : `<tr><td colspan="8"><div class="empty-state"><strong>${isReady ? 'Pro zvolené období nejsou vybrané žádné faktury.' : 'V tomto balíčku nejsou žádné faktury.'}</strong></div></td></tr>`
  document.querySelectorAll('.invoice-download').forEach((button) => button.addEventListener('click', () => downloadStampedInvoice(Number(button.dataset.invoiceId)).catch((error) => setStatus(error.message, 'error'))))
  renderPackages()
}

function mapDocument(row) {
  return { id: Number(row.invoice_id || row.id), number: row.internal_number, supplier: row.supplier_name, documentNumber: row.document_number || row.variable_symbol, category: row.category || row.category_key, taxable: row.taxable_date || row.issue_date, net: Number(row.net_amount || 0), vat: Number(row.vat_amount || 0), total: Number(row.total_amount || 0), currency: row.currency || 'CZK', exchangeRate: Number(row.exchange_rate || 1), payment: row.payment_status === 'paid' ? 'Uhrazeno' : row.payment_status === 'partially_paid' ? 'Částečně uhrazeno' : 'Neuhrazeno' }
}

function virtualPackage(readyDocuments) {
  if (!readyDocuments.length) return null
  const dates = readyDocuments.map((row) => row.taxable).filter(Boolean).sort()
  const totals = currentTotals(readyDocuments)
  return { id: READY_ID, virtual: true, status: 'ready', package_number: 'Připravené nyní', period_start: dates[0] || null, period_end: dates.at(-1) || null, document_count: readyDocuments.length, net_total: totals.net, vat_total: totals.vat, gross_total: totals.total, documents: readyDocuments }
}

async function selectPackage(packageId) {
  const selected = packages.find((row) => String(row.id) === String(packageId))
  if (!selected) return
  packageData = selected
  if (selected.virtual) {
    renderDocuments()
    setStatus(`${selected.documents.length} faktur je připraveno k předání účetní.`, 'success')
    return
  }
  documents = []
  renderDocuments()
  setStatus(`Načítám faktury z balíčku ${selected.package_number || ''}…`)
  if (preview) {
    documents = [...demoDocuments]
    renderDocuments()
    setStatus('Ukázkové podklady jsou připravené.', 'success')
    return
  }
  const { data: payload, error } = await supabase.functions.invoke('accountant-package-export', { body: { action: 'package_detail', package_id: selected.id } })
  if (error) throw error
  packageData = { ...selected, ...(payload?.package || {}) }
  documents = (payload?.documents || []).map(mapDocument)
  renderDocuments()
  setStatus('Archivní podklady jsou připravené ke stažení.', 'success')
}

async function downloadStampedInvoice(invoiceId) {
  const row = documents.find((item) => item.id === invoiceId)
  if (preview) return setStatus(`Náhled: PDF ${row?.number || ''} by se nyní stáhlo.`, 'success')
  setStatus(`Připravuji PDF ${row?.number || ''}…`)
  const { blob, fileName } = await mailApiDownload(`/finance/invoice-stamped?id=${encodeURIComponent(invoiceId)}`)
  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(href), 30000)
  setStatus(`PDF ${row?.number || ''} bylo staženo.`, 'success')
}

function triggerDownload(url, fileName) {
  const link = document.createElement('a')
  link.href = url
  if (fileName) link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
}

async function createReadyPackage() {
  const invoiceIds = documents.map((row) => row.id)
  if (!invoiceIds.length) throw new Error('Žádná faktura není připravená k předání.')
  busy = true
  renderDocuments()
  setStatus(`Vytvářím účetní balíček z ${invoiceIds.length} faktur. U většího balíčku to může chvíli trvat…`)
  try {
    const { data, error } = await supabase.functions.invoke('accountant-package-export', { body: { invoice_ids: invoiceIds } })
    if (error) throw new Error(await functionErrorMessage(error, 'Balíček se nepodařilo vytvořit.'))
    if (!data?.signed_url) throw new Error(data?.error || 'Server nevrátil odkaz ke stažení.')
    triggerDownload(data.signed_url, data.file_name)
    setStatus(`Balíček ${data.file_name || ''} byl vytvořen a stažení začalo.`, 'success')
    await loadPortal(data.package?.id)
  } finally {
    busy = false
    renderDocuments()
  }
}

async function downloadExistingPackage() {
  setStatus('Připravuji stažení archivního balíčku…')
  const { data, error } = await supabase.functions.invoke('accountant-package-export', { body: { action: 'download_existing', package_id: packageData.id } })
  if (error) throw error
  if (!data?.signed_url) throw new Error('Odkaz ke stažení se nepodařilo vytvořit.')
  triggerDownload(data.signed_url, data.file_name)
  packageData.status = data.package?.status || packageData.status
  renderDocuments()
  setStatus(`Stažení balíčku ${data.file_name} začalo.`, 'success')
}

async function downloadBatch() {
  if (preview) return setStatus(`Náhled: balíček by obsahoval ${documents.length} vybraných dokladů.`, 'success')
  if (packageData?.virtual) return createReadyPackage()
  if (!packageData?.storage_path) throw new Error('Souhrnný ZIP pro tento balíček není připravený.')
  return downloadExistingPackage()
}

async function loadPortal(preferPackageId = null) {
  const { data, error } = await supabase.functions.invoke('accountant-package-export', { body: { action: 'bootstrap' } })
  if (error) throw new Error(data?.error || error.message || 'Podklady se nepodařilo načíst.')
  const ready = (data?.ready || []).map(mapDocument)
  packages = [virtualPackage(ready), ...(data?.packages || [])].filter(Boolean)
  renderPackages()
  const selected = preferPackageId ? packages.find((row) => String(row.id) === String(preferPackageId)) : packages[0]
  if (selected) await selectPackage(selected.id)
  else {
    packageData = null
    documents = []
    renderDocuments()
    setStatus('Zatím není připravený žádný účetní balíček.')
  }
}

async function logout() {
  $('logoutBtn').disabled = true
  await supabase.auth.signOut({ scope: 'local' })
  location.replace('accountant-login.html')
}

async function initialize() {
  if (preview) {
    $('accountantUserEmail').textContent = 'ucetni@firma.cz · ukázka'
    const demo = virtualPackage(demoDocuments)
    packages = demo ? [demo] : []
    await selectPackage(READY_ID)
    return
  }
  const { data: sessionData } = await supabase.auth.getSession()
  $('accountantUserEmail').textContent = sessionData?.session?.user?.email || 'Přihlášený uživatel'
  const { data: access, error: accessError } = await supabase.functions.invoke('accountant-package-export', { body: { action: 'scope' } })
  if (accessError || !['accountant', 'internal'].includes(access?.scope)) throw new Error('Pro tento účet není přístup k podkladům aktivní.')
  $('internalFinanceLink').hidden = access.scope !== 'internal'
  await loadPortal()
}

$('periodForm').addEventListener('submit', (event) => event.preventDefault())
for (const id of ['periodFrom', 'periodTo']) {
  $(id).addEventListener('input', () => renderDocuments())
}
$('previousMonthBtn').addEventListener('click', () => {
  const [from, to] = previousMonth()
  $('periodFrom').value = from
  $('periodTo').value = to
  renderDocuments()
})
$('clearPeriodBtn').addEventListener('click', () => {
  $('periodForm').reset()
  renderDocuments()
})

$('downloadReadyBtn').addEventListener('click', () => downloadBatch().catch((error) => setStatus(error.message, 'error')))
$('logoutBtn').addEventListener('click', () => logout().catch((error) => setStatus(error.message, 'error')))

initialize().catch((error) => {
  packages = []
  packageData = null
  documents = []
  renderPackages()
  renderDocuments()
  setStatus(`Portál se nepodařilo načíst: ${error.message}`, 'error')
})
