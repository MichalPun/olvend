import { supabase } from './supabase.js'
import { mailApiDownload } from './mail-api.js'

const $ = (id) => document.getElementById(id)
const preview = new URL(location.href).searchParams.get('preview') === '1'
const READY_ID = 'ready-current'
const money = (value, currency = 'CZK') => new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: currency || 'CZK', maximumFractionDigits: 2 }).format(Number(value || 0))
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

function renderDocuments() {
  const totals = currentTotals(documents)
  const isReady = packageData?.virtual === true
  $('packageTitle').textContent = packageData?.package_number || 'Připravené faktury'
  $('packageDescription').textContent = isReady ? 'Tyto doklady OLVEND zabalí do kontrolního Excelu, Money XML a orazítkovaných PDF při jednom stažení.' : packageData ? `${periodLabel(packageData)} · archiv již vytvořeného účetního balíčku.` : 'Zatím nebyly předány žádné podklady.'
  $('metricReady').textContent = packageData?.document_count ?? documents.length
  $('metricPeriod').textContent = packageData ? periodLabel(packageData) : '—'
  $('metricNet').textContent = packageData ? money(packageData.net_total ?? totals.net) : '—'
  $('metricVat').textContent = packageData ? money(packageData.vat_total ?? totals.vat) : '—'
  $('metricTotal').textContent = packageData ? money(packageData.gross_total ?? totals.total) : '—'
  $('accountantVisibleCount').textContent = documents.length
  $('accountantVisibleTotal').textContent = packageData ? money(packageData.gross_total ?? totals.total) : '—'
  $('downloadReadyBtn').disabled = busy || !packageData || (!isReady && !packageData.storage_path)
  $('downloadButtonLabel').textContent = isReady ? 'Vytvořit a stáhnout balíček' : 'Stáhnout celý balíček'
  $('downloadHint').textContent = isReady ? 'Excel + Money XML + PDF' : packageData?.storage_path ? 'Hotový archiv ZIP' : 'Souhrnný ZIP není dostupný'
  $('documentBody').innerHTML = documents.length ? documents.map((row) => `
    <tr><td><strong class="invoice-number">${escapeHtml(row.number || '—')}</strong></td><td><strong>${escapeHtml(row.supplier || '—')}</strong></td><td>${escapeHtml(row.documentNumber || '—')}</td><td><span class="invoice-category">${escapeHtml(row.category || 'Nezařazeno')}</span></td><td>${formatDate(row.taxable)}</td><td class="money"><strong>${money(row.total, row.currency)}</strong></td><td><span class="payment-status ${row.payment === 'Uhrazeno' ? 'paid' : ''}">${escapeHtml(row.payment)}</span></td><td class="download-column"><button class="invoice-download" data-invoice-id="${row.id}" type="button"><span aria-hidden="true">↓</span> PDF</button></td></tr>`).join('') : '<tr><td colspan="8"><div class="empty-state"><strong>V tomto balíčku nejsou žádné faktury.</strong><span>Pokud je to neočekávané, kontaktujte správce OLVENDU.</span></div></td></tr>'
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
    documents = selected.documents || []
    renderDocuments()
    setStatus(`${documents.length} faktur je připraveno k předání účetní.`, 'success')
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
  const { data: payload, error } = await supabase.rpc('finance_get_accounting_package_v1', { p_package_id: selected.id })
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
    if (error) throw new Error(data?.error || error.message || 'Balíček se nepodařilo vytvořit.')
    if (!data?.signed_url) throw new Error(data?.error || 'Server nevrátil odkaz ke stažení.')
    if (data.package?.id) await supabase.rpc('finance_accountant_package_downloaded_v2', { p_package_id: data.package.id })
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
  const { data: audit, error: auditError } = await supabase.rpc('finance_accountant_package_downloaded_v2', { p_package_id: packageData.id })
  if (auditError) throw auditError
  const { data, error } = await supabase.storage.from('finance-private').createSignedUrl(audit.storage_path, 300, { download: audit.file_name })
  if (error) throw error
  if (!data?.signedUrl) throw new Error('Odkaz ke stažení se nepodařilo vytvořit.')
  triggerDownload(data.signedUrl, audit.file_name)
  packageData.status = audit.status
  renderDocuments()
  setStatus(`Stažení balíčku ${audit.file_name} začalo.`, 'success')
}

async function downloadBatch() {
  if (preview) return setStatus('Náhled: kompletní ZIP by se nyní vytvořil a stáhl.', 'success')
  if (packageData?.virtual) return createReadyPackage()
  if (!packageData?.storage_path) throw new Error('Souhrnný ZIP pro tento balíček není připravený.')
  return downloadExistingPackage()
}

async function loadPortal(preferPackageId = null) {
  const [{ data: readyRows, error: readyError }, { data: storedPackages, error: packagesError }] = await Promise.all([
    supabase.from('finance_accountant_workbench_v2').select('*').eq('queue_status', 'ready').order('ready_at'),
    supabase.from('finance_accounting_packages').select('*').neq('status', 'draft').order('period_end', { ascending: false }).limit(36),
  ])
  if (readyError) throw readyError
  if (packagesError) throw packagesError
  const ready = (readyRows || []).map(mapDocument)
  packages = [virtualPackage(ready), ...(storedPackages || [])].filter(Boolean)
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
  const { data: scope, error: scopeError } = await supabase.rpc('finance_portal_scope_v1')
  if (scopeError || !['accountant', 'internal'].includes(scope)) throw new Error('Pro tento účet není přístup k podkladům aktivní.')
  $('internalFinanceLink').hidden = scope !== 'internal'
  await loadPortal()
}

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
