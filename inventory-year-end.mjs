import { supabase } from './supabase.js'
import { vehicleStockProductGroup } from './vehicle-stock-groups.mjs'

const $ = id => document.getElementById(id)
const locale = new Intl.DateTimeFormat('cs-CZ', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Prague',
})
const number = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 3 })
const formatDate = value => value ? locale.format(new Date(value)) : ''
const form = $('count-form')
const search = $('count-search')
const category = $('count-category')
const items = $('count-items')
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
    open.dataset.sheetId = data.id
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
  let section = items.querySelector(`[data-group="${group.key}"]`)
  if (section) return section

  section = element('section')
  section.dataset.group = group.key
  const heading = element('h3', group.label)
  heading.className = 'count-group-heading'
  section.append(heading)
  const next = [...items.children].find(existing =>
    groupOrder.indexOf(existing.dataset.group) > groupOrder.indexOf(group.key))
  if (next) next.before(section)
  else items.append(section)
  const option = element('option', group.label)
  option.value = group.key
  category.insertBefore(option, next ? [...category.options].find(entry => entry.value === next.dataset.group) : null)
  return section
}

function addRow(product, quantities) {
  const row = element('div')
  row.className = 'count-item-row'
  row.dataset.requiredCount = String(product.book_quantity != null)
  row.dataset.searchText = normalizeSearch([product.name, product.sku].filter(Boolean).join(' '))
  const quantity = element('input')
  quantity.type = 'number'
  quantity.min = '0'
  quantity.max = '999999999.999'
  quantity.step = '0.001'
  quantity.inputMode = 'decimal'
  quantity.enterKeyHint = 'next'
  quantity.name = product.id
  quantity.value = quantities[product.id] ?? ''
  quantity.placeholder = product.base_unit || ''
  quantity.setAttribute('aria-label', `Napočteno ${product.name}${product.base_unit ? ` (${product.base_unit})` : ''}`)
  const name = element('div')
  name.className = 'count-item-name'
  const book = product.book_quantity == null ? 'Mimo evidenci' : `Evidence ${number.format(product.book_quantity)} ${product.base_unit || ''}`.trim()
  const meta = element('small', [book, product.sku].filter(Boolean).join(' · '))
  meta.className = 'count-item-meta'
  name.append(element('strong', product.name), meta)
  const zero = element('button', '0')
  zero.type = 'button'
  zero.className = 'year-end-button count-item-zero'
  zero.setAttribute('aria-label', `Zapsat nulu · ${product.name}`)
  zero.onclick = () => {
    quantity.value = '0'
    quantity.dispatchEvent(new Event('input', { bubbles: true }))
  }
  row.append(name, quantity, zero)
  findOrCreateGroup(product).append(row)
  return quantity
}

function countInputs() {
  return [...items.querySelectorAll('input')]
}

function normalizeSearch(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('cs').trim()
}

function filterItems() {
  const terms = normalizeSearch(search.value).split(/\s+/)
  let visible = false
  for (const section of items.children) {
    const matchesCategory = !category.value || section.dataset.group === category.value
    for (const row of section.querySelectorAll('.count-item-row')) {
      row.hidden = !terms.every(term => row.dataset.searchText.includes(term))
    }
    section.hidden = !matchesCategory || !section.querySelector('.count-item-row:not([hidden])')
    visible ||= !section.hidden
  }
  $('count-empty').hidden = visible || !items.children.length
}

function revealQuantity(input) {
  if (input.closest('[hidden]')) {
    search.value = ''
    category.value = ''
    filterItems()
  }
  input.focus()
}

function updateProgress() {
  const inputs = countInputs()
  let done = 0
  for (const input of inputs) {
    const counted = input.value !== '' && input.validity.valid
    input.closest('.count-item-row').classList.toggle('is-counted', counted)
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
  const currentCategory = category.value
  const all = element('option', 'Kategorie')
  all.value = ''
  category.replaceChildren(all)
  items.replaceChildren()
  data.items.forEach(product => addRow(product, data.quantities))
  if ([...category.options].some(option => option.value === currentCategory)) category.value = currentCategory
  filterItems()
  updateProgress()
  const editable = data.editable !== false
  $('sheet-completed').hidden = editable
  $('count-details-title').textContent = data.scope === 'vehicle' ? 'Čas, tachometr a poznámka' : 'Čas a poznámka'
  $('count-finish-link').hidden = !editable
  $('count-actions').querySelector('.year-end-actions').hidden = !editable
  $('show-picker').hidden = !editable
  $('picker').hidden = true
  $('sheet').hidden = false
  document.body.classList.add('is-counting')
  updateControls()
}

function updateControls() {
  form.querySelectorAll('input,textarea,select,button').forEach(control => {
    const filter = control === search || control === category
    control.disabled = saving || (!filter && sheet?.editable === false)
  })
}

async function openSheet(id, button) {
  if (saving) return
  button.disabled = true
  try {
    if (sheet && $('sheet').dataset.changed === 'true'
      && !confirm('V otevřeném soupisu jsou neuložené údaje. Přepnout na jiný soupis?')) return
    const data = await rpc('stock_year_end_2026', { p_location_id: id })
    search.value = ''
    category.value = ''
    $('count-details').open = false
    renderSheet(data)
    $('sheet').dataset.changed = 'false'
    status('count-message', '')
    status('save-status', '')
    $('sheet-title').focus()
  } catch (error) { status('page-status', error.message, true) }
  finally { button.disabled = false }
}

$('close-sheet').onclick = () => {
  if (saving || ($('sheet').dataset.changed === 'true'
    && !confirm('V soupisu jsou neuložené údaje. Vrátit se k soupisům?'))) return
  const id = String(sheet.location_id)
  $('sheet').hidden = true
  $('sheet').dataset.changed = 'false'
  document.body.classList.remove('is-counting')
  const opener = [...$('sheets').querySelectorAll('button')].find(button => button.dataset.sheetId === id)
  opener?.focus()
}
search.addEventListener('input', filterItems)
category.addEventListener('change', filterItems)
$('count-finish-link').onclick = () => { $('count-details').open = true }
form.addEventListener('input', event => {
  if (event.target === search || event.target === category) return
  $('sheet').dataset.changed = 'true'
  if (items.contains(event.target)) {
    updateProgress()
    status('count-message', '')
  }
})
form.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !(event.target === search || items.contains(event.target) && event.target.matches('input'))) return
  event.preventDefault()
  if (event.target === search) {
    countInputs().find(input => !input.closest('[hidden]'))?.focus()
    return
  }
  const visible = countInputs().filter(input => !input.closest('[hidden]'))
  const next = visible[visible.indexOf(event.target) + 1]
  if (next) next.focus()
  else event.target.blur()
})
$('counted-now').onclick = () => {
  $('counted-for').value = localTime(new Date())
  $('counted-for').dispatchEvent(new Event('input', { bubbles: true }))
}
form.addEventListener('submit', async event => {
  event.preventDefault()
  if (!sheet || sheet.editable === false || saving) return
  const inputs = countInputs()
  status('count-message', '')
  status('save-status', '')
  const invalidQuantity = inputs.find(input => !input.validity.valid)
  if (invalidQuantity) {
    status('count-message', 'Zkontroluj napočtené množství u označené položky.', true)
    revealQuantity(invalidQuantity)
    invalidQuantity.reportValidity()
    return
  }
  const invalidDetail = [$('counted-for'), $('odometer')].find(input => !input.closest('[hidden]') && !input.validity.valid)
  if (invalidDetail) {
    $('count-details').open = true
    invalidDetail.focus()
    invalidDetail.reportValidity()
    return
  }
  const quantities = Object.fromEntries(inputs.filter(input => input.value !== '')
    .map(input => [input.name, Number(input.value)]))
  const complete = event.submitter?.value === 'complete'
  if (complete) {
    const missingQuantity = inputs.find(input =>
      input.value === '' && input.closest('.count-item-row').dataset.requiredCount === 'true')
    if (missingQuantity) {
      status('count-message', 'Doplň počet u zbývajících položek. Pokud zboží fyzicky chybí, zapiš 0.', true)
      revealQuantity(missingQuantity)
      return
    }
    const missingTime = !$('counted-for').value
    if (missingTime || (sheet.scope === 'vehicle' && $('odometer').value === '')) {
      $('count-details').open = true
      status('save-status', missingTime ? 'Doplň skutečný čas počítání.' : 'Doplň stav tachometru.', true)
      $(missingTime ? 'counted-for' : 'odometer').focus()
      return
    }
  }
  if (complete && !Object.keys(quantities).length
    && !confirm('Potvrzujete, že v tomto autě nebo skladu fyzicky žádné zboží není?')) return
  const countedFor = $('counted-for').value
  saving = true
  updateControls()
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
    saving = false
    updateControls()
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
    const used = new Set(countInputs().map(input => input.name))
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
  filterItems()
  revealQuantity(input)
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
