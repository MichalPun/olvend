import { supabase } from './supabase.js'

const $ = (id) => document.getElementById(id)
const money = new Intl.NumberFormat('cs-CZ', { style: 'currency', currency: 'CZK' })
const number = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 3 })
const monthFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit' })
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[c])

let data
let generation = 0
let requestKey
let decision
$('month').value = monthFormat.format(new Date())

function message(text, type = 'muted') {
  $('status').className = type
  $('status').textContent = text
}

function options(select, rows, { placeholder = '', selected = [] } = {}) {
  const keys = new Set(selected.map(String))
  const items = rows.map((row) => {
    const option = new Option(row.name, row.id)
    option.selected = keys.has(String(row.id))
    return option
  })
  if (placeholder) items.unshift(new Option(placeholder, '', keys.size === 0, keys.size === 0))
  select.replaceChildren(...items)
}

function replaceOptions(select, rows, placeholder) {
  options(select, rows, { placeholder, selected: select.value ? [select.value] : [] })
}

async function rpc(name, payload) {
  const { data: result, error } = await supabase.rpc(name, payload)
  if (error) throw error
  return result
}

function renderBudget() {
  const budget = data.budget ?? {}
  const committed = Number(data.usage.committed)
  const received = Number(data.usage.received)
  const limit = Number(budget.limit_net || 0)
  const balance = limit - committed
  const percent = limit ? committed / limit * 100 : 0
  const displayedPeriod = budget.month_start && budget.month_end
    ? `${budget.month_start.slice(0, 7)} až ${budget.month_end.slice(0, 7)} · ` : ''
  $('metrics').innerHTML = [
    [budget.confirmed_at ? 'Schválený rozpočet' : 'Navržený rozpočet', limit ? money.format(limit) : '—'],
    ['Objednáno', money.format(committed)],
    ['Z toho přijato', money.format(received)],
    ['Zbývá', budget.confirmed_at ? money.format(balance) : '—']
  ].map(([label, amount]) => `<div class="metric">${escape(label)}<strong>${escape(amount)}</strong></div>`).join('')
  $('progress').hidden = !budget.confirmed_at
  $('progress').value = Math.min(100, percent)
  $('budgetHint').className = percent >= 80 || !budget.confirmed_at ? 'warning' : 'muted'
  if (!budget.confirmed_at) {
    $('budgetHint').textContent = 'Požadavky lze připravit. K objednání se uvolní až po evidenci schváleného rozpočtu.'
  } else {
    const usage = `${displayedPeriod}Vyčerpáno ${number.format(percent)} % · limit jedné objednávky ${money.format(budget.order_limit_net)}.`
    $('budgetHint').textContent = balance <= 0
      ? `${usage} Další nákupy čekají na navýšení rozpočtu.`
      : percent >= 80 ? `${usage} Rozpočet se blíží stropu.` : usage
  }
  $('monthSpend').textContent = `Vybraný měsíc · objednáno ${money.format(data.month_usage?.committed ?? 0)} · přijato ${money.format(data.month_usage?.received ?? 0)}`
  $('settings').hidden = !data.manager
  $('budgetForm').hidden = (budget.month_end ?? `${$('month').value}-01`) < data.current_month
  if (data.manager) {
    $('budgetStart').value = budget.month_start?.slice(0, 7) ?? $('month').value
    $('budgetEnd').value = budget.month_end?.slice(0, 7) ?? `${$('month').value.slice(0, 4)}-12`
    $('budgetStart').readOnly = Boolean(budget.confirmed_at)
    $('budgetEnd').readOnly = Boolean(budget.confirmed_at)
    $('limit').value = budget.limit_net ?? ''
    $('orderLimit').value = budget.order_limit_net ?? 3000
    $('budgetReference').value = budget.approval_reference ?? ''
    options($('purchasers'), data.staff, { selected: budget.purchaser_ids ?? [] })
    options($('budgetSuppliers'), data.suppliers, { selected: budget.supplier_ids ?? [] })
    $('budgetChanges').innerHTML = data.changes.map((item) => {
      const before = item.before == null ? '—' : money.format(item.before)
      const date = new Date(item.date).toLocaleDateString('cs-CZ', { timeZone: 'Europe/Prague' })
      return `<p class="muted">${escape(date)} · ${escape(before)} → ${escape(money.format(item.limit_net))} · ${escape(item.reference)}</p>`
    }).join('')
  }
}

function renderOrders() {
  const labels = { ordered: 'Uvolněno k objednání', draft: 'Čeká na schválení', received: 'Přijato', cancelled: 'Stornováno' }
  $('orders').innerHTML = data.orders.map((order) => {
    const mayRelease = order.status === 'draft' && data.manager && order.requested_by !== data.employee_id
    const mayRetry = order.status === 'draft' && (data.manager || order.requested_by === data.employee_id)
    const mayCancel = ['draft', 'ordered'].includes(order.status) && (data.manager || order.requested_by === data.employee_id)
    const mayReceive = ['ordered', 'received'].includes(order.status)
    const reasons = order.status === 'draft' ? order.pending_reasons.join(' ') : order.decision_note
    const purpose = order.purpose === 'stock' ? 'Doplnění zásoby'
      : order.technical_job_id ? `Zakázka #${order.technical_job_id}` : `Servis #${order.service_request_id}`
    return `<article class="order">
      <div class="panel-header"><strong>#${escape(order.order_id)} · ${escape(order.supplier_name)}</strong>
        <span>${escape(labels[order.status] ?? order.status)} · ${escape(money.format(order.amount_net))}</span></div>
      <p>${escape(purpose)} · ${escape(order.warehouse_name)} · ${escape(order.items)}</p>
      <p class="muted">${escape(order.justification)}</p>
      ${reasons ? `<small class="${order.status === 'draft' ? 'warning' : 'muted'}">${escape(reasons)}</small>` : ''}
      <div class="row-actions">
        ${mayRelease ? `<button data-release="${escape(order.order_id)}" type="button">Schválit výjimku</button>` : ''}
        ${mayRetry ? `<button data-retry="${escape(order.order_id)}" type="button">Znovu ověřit rozpočet</button>` : ''}
        ${mayCancel ? `<button data-cancel="${escape(order.order_id)}" type="button">Storno</button>` : ''}
        ${mayReceive ? `<a class="btn" href="purchases.html?view=received&amp;order=${encodeURIComponent(order.order_id)}">Detail nebo příjem</a>` : ''}
      </div>
    </article>`
  }).join('') || '<p class="muted">V tomto měsíci tu zatím nejsou žádné požadavky.</p>'
}

function updateOrderForm() {
  const isRepair = $('purpose').value === 'repair'
  $('jobField').hidden = !isRepair
  $('job').required = isRepair
  $('reason').placeholder = isRepair ? 'Co je při opravě potřeba' : 'Proč doplňujeme zásobu na tomto skladu'
  let total = 0
  $('lines').querySelectorAll('.line').forEach((row) => {
    const productId = row.querySelector('select').value
    const locationId = $('warehouse').value
    const availability = data.availability.find((entry) => String(entry.product_id) === productId && String(entry.location_id) === locationId)
    const stockText = availability?.recorded ? `Na skladu volné ${number.format(availability.available)}` : 'Stav skladu není evidovaný'
    row.querySelector('.row-hint').textContent = productId && locationId
      ? `${stockText} · v otevřených objednávkách ${number.format(availability?.incoming ?? 0)}` : ''
    total += Math.round(Number(row.querySelector('[data-quantity]').value) * Number(row.querySelector('[data-price]').value) * 100)
  })
  $('total').textContent = money.format(total / 100)
}

function addLine() {
  const row = document.createElement('div')
  row.className = 'line'
  row.innerHTML = '<label>Díl<select required></select></label><label>Množství<input data-quantity type="number" min="0.001" max="999999" step="0.001" value="1" required></label><label>Kč bez DPH / jednotka<input data-price type="number" min="0.01" max="9999999" step="0.01" required></label><button type="button" aria-label="Odebrat položku">Odebrat</button><small class="row-hint"></small>'
  const product = row.querySelector('select')
  options(product, data.products.map((item) => ({ ...item, name: [item.name, item.sku, item.unit].filter(Boolean).join(' · ') })), { placeholder: 'Vyber díl' })
  product.addEventListener('change', () => {
    const item = data.products.find((entry) => String(entry.id) === product.value)
    row.querySelector('[data-price]').value = Number(item?.price) > 0 ? Number(item.price).toFixed(2) : ''
    updateOrderForm()
  })
  row.querySelector('button').addEventListener('click', () => {
    row.remove()
    if (!$('lines').children.length) addLine()
    updateOrderForm()
  })
  $('lines').append(row)
  updateOrderForm()
}

async function load() {
  const current = ++generation
  const month = $('month').value
  if (!month) return
  const response = await rpc('spare_purchase_workspace_v78', { p_month: `${month}-01` })
  if (current !== generation) return
  data = response
  renderBudget()
  renderOrders()
  $('orderEntry').hidden = `${month}-01` !== data.current_month
  replaceOptions($('supplier'), data.suppliers, 'Vyber dodavatele')
  replaceOptions($('warehouse'), data.locations, 'Vyber sklad')
  replaceOptions($('job'), data.jobs.map((job) => ({
    id: `${job.kind}:${job.id}`, name: `${job.kind === 'job' ? 'Zakázka' : 'Servis'} #${job.id} · ${job.title}`
  })), 'Vyber zásah nebo zakázku')
  if (!$('lines').children.length) addLine()
  updateOrderForm()
  $('submitOrder').disabled = !data.products.length
  if (!data.products.length && !$('orderEntry').hidden) message('Nejdřív založte skladovou kartu v kategorii Náhradní díl.', 'warning')
}

function refresh() {
  message('')
  return load().catch((error) => message(error.message, 'error'))
}

$('month').addEventListener('change', refresh)
$('refresh').addEventListener('click', refresh)
$('addLine').addEventListener('click', addLine)
$('orderForm').addEventListener('input', updateOrderForm)
$('purpose').addEventListener('change', updateOrderForm)
$('warehouse').addEventListener('change', updateOrderForm)

$('orderForm').addEventListener('submit', async (event) => {
  event.preventDefault()
  const button = $('submitOrder')
  button.disabled = true
  const purpose = $('purpose').value
  const [jobType, jobId] = $('job').value.split(':')
  const items = [...$('lines').querySelectorAll('.line')].map((row) => ({
    product_id: Number(row.querySelector('select').value),
    quantity: Number(row.querySelector('[data-quantity]').value),
    unit_net: Number(row.querySelector('[data-price]').value)
  }))
  try {
    requestKey ??= crypto.randomUUID()
    const result = await rpc('spare_purchase_submit_v78', {
      p_request_key: requestKey, p_supplier: Number($('supplier').value), p_location: Number($('warehouse').value),
      p_purpose: purpose, p_job: purpose === 'repair' && jobType === 'job' ? Number(jobId) : null,
      p_service: purpose === 'repair' && jobType === 'service' ? Number(jobId) : null,
      p_reason: $('reason').value, p_items: items
    })
    requestKey = null
    $('reason').value = ''
    $('lines').replaceChildren()
    await load()
    message(result.status === 'ordered'
      ? `Objednávka #${result.order_id} byla uvolněna a započtena do rozpočtu.`
      : `Požadavek #${result.order_id} čeká na schválení. ${result.reasons.join(' ')}`, result.status === 'ordered' ? 'muted' : 'warning')
  } catch (error) {
    message(error.message, 'error')
  } finally {
    button.disabled = !data?.products.length
  }
})

$('budgetForm').addEventListener('submit', async (event) => {
  event.preventDefault()
  const button = event.submitter
  button.disabled = true
  const values = (id) => [...$(id).selectedOptions].map((option) => option.value)
  try {
    await rpc('spare_purchase_configure_v78', {
      p_month: `${$('budgetStart').value}-01`, p_month_end: `${$('budgetEnd').value}-01`,
      p_limit: Number($('limit').value), p_order_limit: Number($('orderLimit').value),
      p_purchasers: values('purchasers'), p_suppliers: values('budgetSuppliers').map(Number), p_reference: $('budgetReference').value
    })
    $('month').value = $('budgetStart').value
    await load()
    message('Schválený rozpočet byl zapsán. Další požadavky se vyhodnotí podle aktuálního čerpání.')
  } catch (error) {
    message(error.message, 'error')
  } finally {
    button.disabled = false
  }
})

$('orders').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-release],button[data-cancel],button[data-retry]')
  if (!button) return
  if (button.dataset.retry) {
    button.disabled = true
    try {
      await rpc('spare_purchase_decide_v78', { p_order: Number(button.dataset.retry), p_decision: 'retry', p_note: null })
      await load()
      const current = data.orders.find((order) => String(order.order_id) === button.dataset.retry)
      message(current?.status === 'ordered' ? 'Požadavek splňuje podmínky a byl uvolněn.' : 'Kontrola proběhla. Důvod čekání je v detailu požadavku.')
    } catch (error) {
      message(error.message, 'error')
    } finally {
      button.disabled = false
    }
    return
  }
  const { release, cancel } = button.dataset
  decision = { id: Number(release ?? cancel), action: release ? 'release' : 'cancel' }
  $('decisionTitle').textContent = release ? `Schválit nákup #${release}` : `Stornovat nákup #${cancel}`
  $('decisionHint').textContent = release
    ? `Nad 10 000 Kč uveďte číslo dokončeného výdajového spisu s názvem začínajícím [ND-${release}].`
    : 'U objednávky, která už byla odeslaná dodavateli, nejprve potvrďte zrušení u dodavatele.'
  $('decisionForm').reset()
  $('approvalCaseField').hidden = !release
  $('decisionError').textContent = ''
  $('decision').showModal()
})

$('closeDecision').addEventListener('click', () => $('decision').close())
$('decisionForm').addEventListener('submit', async (event) => {
  event.preventDefault()
  const button = event.submitter
  button.disabled = true
  try {
    await rpc('spare_purchase_decide_v78', {
      p_order: decision.id, p_decision: decision.action, p_note: $('decisionNote').value,
      p_case: decision.action === 'release' && $('approvalCase').value ? Number($('approvalCase').value) : null
    })
    $('decision').close()
    await load()
    message(decision.action === 'release' ? 'Výjimka byla schválena a započtena do čerpání.' : 'Objednávka byla stornována.')
  } catch (error) {
    if ($('decision').open) $('decisionError').textContent = error.message
    else message(error.message, 'error')
  } finally {
    button.disabled = false
  }
})

window.OlvendSidebar?.initMobileNav($('mobileNavShell'))
window.OlvendSidebar?.setActive('spare-purchases')
supabase.auth.getSession().then(({ data: sessionData, error }) => {
  if (error) throw error
  if (!sessionData.session) location.href = 'index.html'
  else return refresh()
}).catch((error) => message(error.message, 'error'))
