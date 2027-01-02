import { supabase } from './supabase.js'
import { vehicleStockProductGroup } from './vehicle-stock-groups.mjs'

const $ = id => document.getElementById(id)
const locale = new Intl.DateTimeFormat('cs-CZ', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Prague',
})
const number = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 3 })
const formatDate = value => value ? locale.format(new Date(value)) : ''
const form = $('count-form')
const groupOrder = ['drinks', 'sweets', 'fresh', 'ingredients', 'supplies', 'other']
const fromMobile = new URLSearchParams(location.search).get('from') === 'mobile'
if (fromMobile) {
  $('year-end-back').href = './mobile.html'
  $('year-end-back').textContent = '← Moje směna'
}
let sheet
let options
let snapshot
let saving = false

function element(tag, value) {
  const item = document.createElement(tag)
  if (value != null) item.textContent = value
  return item
}

function status(id, value, error = false) {
  $(id).textContent = value
  $(id).classList.toggle('year-end-error', error)
  $(id).hidden = !value
}

async function rpc(name, parameters = {}) {
  const { data, error } = await supabase.rpc(name, parameters)
  if (error) throw new Error(error.message)
  return data
}

function localTime(value) {
  if (!value) return ''
  const date = new Date(value)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

async function loadOverview() {
  const result = await rpc('stock_year_end_2026')
  const canAdmin = result.can_admin !== false
  $('snapshot-panel').hidden = !canAdmin
  $('machine-review-panel').hidden = !canAdmin
  $('no-sheets').hidden = result.sheets.length > 0
  if (!canAdmin && !fromMobile) {
    $('year-end-back').href = './mobile.html'
    $('year-end-back').textContent = '← Moje směna'
  }
  const count = result.machine_count === null ? '' : ` · ${result.machine_count} automatů`
  $('snapshot-status').textContent = result.captured_at
    ? `Uloženo ${formatDate(result.captured_at)}${count}`
    : new Date(result.cutoff_at) > new Date()
      ? 'Naplánováno na 1. 1. 2027 v 00:00 českého času'
      : 'Půlnoční záznam zatím není uložený.'
  $('download').disabled = $('view-snapshot').disabled = !result.captured_at
  $('sheets').replaceChildren(...result.sheets.map(data => {
    const row = element('li')
    const label = element('div')
    label.append(element('strong', data.title), element('span', data.completed
      ? `Spočítáno ${formatDate(data.counted_for)}`
      : data.entries ? `${data.entries} položek vyplněno`
        : data.book_items ? `${data.book_items} položek v evidenci` : 'Evidovaný stav je prázdný'))
    const open = element('button', 'Otevřít soupis')
    open.type = 'button'
    open.className = 'year-end-button'
    open.setAttribute('aria-label', `Otevřít soupis · ${data.title}`)
    open.onclick = () => openSheet(data.id, open)
    row.append(label, open)
    return row
  }))
  $('review-machines').replaceChildren(...result.review_machines.map(machine => {
    const row = element('tr')
    const location = machine.location_name || 'Sklad'
    row.append(element('td', machine.evidence_number ?? '—'), element('td', machine.machine_name),
      element('td', machine.machine_status === 'removed' ? `${location} · vyřazený` : location))
    return row
  }))
  $('year-end-data').hidden = false
  status('page-status', '')
}

function findOrCreateGroup(product) {
  const group = vehicleStockProductGroup(product)
  let body = $('count-table').querySelector(`tbody[data-group="${group.key}"]`)
  if (body) return body

  body = element('tbody')
  body.dataset.group = group.key
  const heading = element('th', group.label)
  heading.colSpan = 3
  heading.scope = 'rowgroup'
  const headingRow = element('tr')
  headingRow.className = 'count-group-heading'
  headingRow.append(heading)
  body.append(headingRow)
  const next = [...$('count-table').tBodies].find(existing =>
    groupOrder.indexOf(existing.dataset.group) > groupOrder.indexOf(group.key))
  if (next) next.before(body)
  else $('count-table').append(body)
  return body
}

function addRow(product, quantities) {
  const row = element('tr')
  row.className = 'count-item-row'
  const label = [product.name, product.sku, product.base_unit].filter(Boolean).join(' · ')
  const quantity = element('input')
  quantity.type = 'number'
  quantity.min = '0'
  quantity.max = '999999999.999'
  quantity.step = '0.001'
  quantity.inputMode = 'decimal'
  quantity.name = product.id
  quantity.value = quantities[product.id] ?? ''
  quantity.setAttribute('aria-label', `Napočteno ${label} (${product.base_unit})`)
  const nameCell = element('th')
  nameCell.scope = 'row'
  nameCell.append(element('strong', product.name))
  const productMeta = element('small', [product.sku, product.base_unit].filter(Boolean).join(' · '))
  productMeta.className = 'count-item-meta'
  nameCell.append(productMeta)
  const book = product.book_quantity == null ? '—' : `${number.format(product.book_quantity)} ${product.base_unit}`
  const bookCell = element('td', book)
  bookCell.className = 'count-item-book'
  const inputCell = element('td')
  inputCell.className = 'count-item-actual'
  const zero = element('button', 'Zapsat 0')
  zero.type = 'button'
  zero.className = 'year-end-button count-item-zero'
  zero.setAttribute('aria-label', `Zapsat nulu · ${product.name}`)
  zero.onclick = () => {
    quantity.value = '0'
    quantity.dispatchEvent(new Event('input', { bubbles: true }))
  }
  inputCell.append(quantity, zero)
  row.append(nameCell, bookCell, inputCell)
  row.dataset.requiredCount = String(product.book_quantity != null)
  findOrCreateGroup(product).append(row)
  return quantity
}

function countInputs() {
  return [...$('count-table').querySelectorAll('input')]
}

function updateProgress() {
  const inputs = countInputs()
  let done = 0
  for (const input of inputs) {
    const counted = input.value !== '' && input.validity.valid
    input.closest('tr').classList.toggle('is-counted', counted)
    if (counted) done += 1
  }
  $('count-progress').textContent = inputs.length
    ? `Spočítáno ${done} z ${inputs.length} položek`
    : 'Soupis je prázdný. Případně přidej nalezené zboží.'
  $('count-progress-bar').hidden = inputs.length === 0
  $('count-progress-bar').max = inputs.length || 1
  $('count-progress-bar').value = done
}

function renderSheet(data) {
  sheet = data
  $('sheet-title').textContent = data.title
  $('sheet-baseline').textContent = data.captured_at
    ? `Evidovaný stav z půlnočního záznamu. Uloženo ${formatDate(data.captured_at)}.`
    : 'Evidovaný stav je zatím orientační. Po půlnoci se zobrazí uložený stav.'
  $('counted-for').value = localTime(data.counted_for)
  $('odometer-field').hidden = data.scope !== 'vehicle'
  $('odometer').value = data.odometer ?? ''
  $('count-note').value = data.note
  for (const body of [...$('count-table').tBodies]) body.remove()
  data.items.forEach(product => addRow(product, data.quantities))
  updateProgress()
  const editable = data.editable !== false
  $('sheet-completed').hidden = editable
  form.querySelectorAll('input,textarea,select,button').forEach(control => { control.disabled = !editable })
  $('picker').hidden = true
  $('sheet').hidden = false
}

async function openSheet(id, button) {
  if (saving) return
  button.disabled = true
  try {
    if (sheet && $('sheet').dataset.changed === 'true'
      && !confirm('V otevřeném soupisu jsou neuložené údaje. Přepnout na jiný soupis?')) return
    renderSheet(await rpc('stock_year_end_2026', { p_location_id: id }))
    $('sheet').dataset.changed = 'false'
    status('save-status', '')
    $('sheet-title').focus()
  } catch (error) { status('page-status', error.message, true) }
  finally { button.disabled = false }
}

form.addEventListener('input', event => {
  $('sheet').dataset.changed = 'true'
  if (event.target.closest('#count-table')) updateProgress()
})
$('counted-now').onclick = () => {
  $('counted-for').value = localTime(new Date())
  $('counted-for').dispatchEvent(new Event('input', { bubbles: true }))
}
form.addEventListener('submit', async event => {
  event.preventDefault()
  if (!sheet || sheet.editable === false || saving) return
  const inputs = countInputs()
  const quantities = Object.fromEntries(inputs.filter(input => input.value !== '')
    .map(input => [input.name, Number(input.value)]))
  const complete = event.submitter?.value === 'complete'
  if (complete) {
    const missingQuantity = inputs.find(input => input.value === '' && input.closest('tr').dataset.requiredCount === 'true')
    if (missingQuantity || !$('counted-for').value || (sheet.scope === 'vehicle' && $('odometer').value === '')) {
      const field = missingQuantity || (!$('counted-for').value ? $('counted-for') : $('odometer'))
      const message = missingQuantity ? 'Doplň počet u zbývajících položek. Pokud zboží fyzicky chybí, zapiš 0.'
        : field === $('counted-for') ? 'Doplň skutečný čas počítání.' : 'Doplň stav tachometru.'
      status('save-status', message, true)
      field.focus()
      return
    }
  }
  if (complete && !Object.keys(quantities).length
    && !confirm('Potvrzujete, že v tomto autě nebo skladu fyzicky žádné zboží není?')) return
  const countedFor = $('counted-for').value
  const controls = [...form.querySelectorAll('button,input,textarea,select')]
  saving = true
  controls.forEach(button => { button.disabled = true })
  try {
    const data = await rpc('save_stock_year_end_2026', {
      p_location_id: sheet.location_id,
      p_expected_updated_at: sheet.updated_at,
      p_quantities: quantities,
      p_counted_for: countedFor ? new Date(countedFor).toISOString() : null,
      p_odometer: $('odometer').value === '' ? null : Number($('odometer').value),
      p_note: $('count-note').value.trim(),
      p_completed: complete,
    })
    renderSheet(data)
    $('sheet').dataset.changed = 'false'
    status('save-status', complete ? 'Soupis je označený jako spočítaný.' : 'Rozpracovaný soupis je uložený.')
    await loadOverview()
  } catch (error) { status('save-status', error.message, true) }
  finally {
    form.querySelectorAll('input,textarea,select,button').forEach(control => { control.disabled = sheet?.editable === false })
    saving = false
  }
})

async function catalog() {
  const pageSize = 500
  const products = []
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase.from('products').select('id,name,sku,base_unit,product_category,usage_type')
      .order('id').range(offset, offset + pageSize - 1)
    if (error) throw new Error(error.message)
    products.push(...data)
    if (data.length < pageSize) return products.sort((a, b) => a.name.localeCompare(b.name, 'cs'))
  }
}

$('show-picker').onclick = async () => {
  $('show-picker').disabled = true
  const openedSheet = sheet
  try {
    options ??= await catalog()
    if (openedSheet !== sheet) return
    const used = new Set([...$('count-table').querySelectorAll('input')].map(input => input.name))
    $('catalog').replaceChildren(...options.filter(item => !used.has(String(item.id))).map(item => {
      const option = element('option', [item.name, item.sku].filter(Boolean).join(' · '))
      option.value = item.id
      return option
    }))
    $('picker').hidden = false
    $('catalog').focus()
  } catch (error) { status('save-status', error.message, true) }
  finally { $('show-picker').disabled = false }
}
$('add-item').onclick = () => {
  const product = options?.find(item => String(item.id) === $('catalog').value)
  if (!product) return
  const input = addRow(product, {})
  $('sheet').dataset.changed = 'true'
  $('picker').hidden = true
  updateProgress()
  input.focus()
}

async function savedSnapshot() {
  snapshot ??= await rpc('stock_year_end_2026', { p_download: true })
  return snapshot
}

function renderSnapshotMachine() {
  const id = $('snapshot-machine').value
  const { slots, containers } = snapshot.evidence
  const items = [
    ...slots.filter(row => String(row.machine_id) === id).map(row => ({
      label: `Pozice ${row.slot_code}`, product: row.product_name, quantity: row.current_units, unit: 'ks',
    })),
    ...containers.filter(row => String(row.machine_id) === id).map(row => ({
      label: `Zásobník ${row.container_code}`, product: row.product_name, quantity: row.current_quantity, unit: row.unit,
    })),
  ]
  $('snapshot-machine-status').textContent = items.length ? '' : 'V záznamu nejsou pozice ani zásobníky tohoto automatu.'
  $('snapshot-machine-items').replaceChildren(...items.map(item => {
    const row = element('tr')
    row.append(element('td', item.label), element('td', item.product || '—'),
      element('td', item.quantity == null ? 'Chybí údaj' : `${number.format(item.quantity)} ${item.unit}`))
    return row
  }))
}

$('view-snapshot').onclick = async () => {
  $('view-snapshot').disabled = true
  try {
    const { evidence } = await savedSnapshot()
    const machines = [...evidence.machines].sort((a, b) => (a.evidence_number ?? Infinity) - (b.evidence_number ?? Infinity))
    $('snapshot-machine').replaceChildren(...machines.map(machine => {
      const option = element('option', [machine.evidence_number, machine.name].filter(Boolean).join(' · '))
      option.value = machine.id
      return option
    }))
    $('snapshot-view').hidden = false
    renderSnapshotMachine()
    $('snapshot-machine').focus()
  } catch (error) { status('page-status', error.message, true) }
  finally { $('view-snapshot').disabled = false }
}
$('snapshot-machine').onchange = renderSnapshotMachine

$('download').onclick = async () => {
  $('download').disabled = true
  try {
    const evidence = await savedSnapshot()
    const url = URL.createObjectURL(new Blob([JSON.stringify(evidence, null, 2)], { type: 'application/json' }))
    const link = element('a')
    link.href = url
    link.download = 'OLVEND-zasoby-2026-12-31.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (error) { status('page-status', error.message, true) }
  finally { $('download').disabled = false }
}

loadOverview().catch(error => status('page-status', error.message, true))
