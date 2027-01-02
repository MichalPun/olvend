import { supabase } from './supabase.js'
import { vehicleStockProductGroup } from './vehicle-stock-groups.mjs'

const $ = id => document.getElementById(id)
const locale = new Intl.DateTimeFormat('cs-CZ', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Prague',
})
const number = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 3 })
const signedNumber = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 3, signDisplay: 'exceptZero' })
const formatDate = value => value ? locale.format(new Date(value)) : ''
const form = $('count-form')
const search = $('count-search')
const category = $('count-category')
const items = $('count-items')
const quantity = $('count-quantity')
const staged = new Map()
const categoryLabels = {
  drinks: 'Nápoje',
  sweets: 'Cukrovinky',
  fresh: 'Bagety a čerstvé',
  ingredients: 'Suroviny',
  supplies: 'Materiál',
  other: 'Ostatní',
}
const groupOrder = Object.keys(categoryLabels)
const fromMobile = new URLSearchParams(location.search).get('from') === 'mobile'
if (fromMobile) {
  $('year-end-back').href = './mobile.html'
  $('year-end-back').textContent = '← Moje směna'
}
let sheet
let options
let snapshot
let saving = false
let opening = false
let activeId
let mode = 'waiting'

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

function normalizeSearch(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('cs').trim()
}

function orderedItems() {
  return [...sheet.items].sort((a, b) =>
    groupOrder.indexOf(vehicleStockProductGroup(a).key) - groupOrder.indexOf(vehicleStockProductGroup(b).key))
}

function isCounted(product) {
  return Object.hasOwn(sheet.quantities, product.id)
}

function formatQuantity(value, product) {
  return [number.format(value), product.base_unit].filter(Boolean).join(' ')
}

function clearFilters() {
  search.value = ''
  category.value = ''
}

function updateCategories() {
  const selected = category.value
  const groups = new Set(orderedItems().map(product => vehicleStockProductGroup(product).key))
  const all = element('option', 'Kategorie')
  all.value = ''
  category.replaceChildren(all, ...[...groups].map(key => {
    const option = element('option', categoryLabels[key])
    option.value = key
    return option
  }))
  if (groups.has(selected)) category.value = selected
}

function renderCounting(focus = false) {
  const products = orderedItems()
  const waiting = products.filter(product => !isCounted(product))
  const counted = products.length - waiting.length
  $('count-progress').textContent = products.length ? `Spočítáno ${counted} z ${products.length}` : 'Soupis je prázdný'
  $('count-progress-bar').hidden = !products.length
  $('count-progress-bar').max = products.length || 1
  $('count-progress-bar').value = counted
  $('count-waiting').textContent = `Zbývá ${waiting.length}`
  $('count-done').textContent = `Hotové ${counted}`
  $('count-waiting').setAttribute('aria-pressed', String(mode === 'waiting'))
  $('count-done').setAttribute('aria-pressed', String(mode === 'done'))
  $('sheet-completed').hidden = !sheet.completed
  $('count-storage').hidden = sheet.editable === false || sheet.completed

  const terms = normalizeSearch(search.value).split(/\s+/)
  const matching = (mode === 'waiting' ? waiting : products.filter(isCounted)).filter(product => {
    const group = vehicleStockProductGroup(product)
    const haystack = normalizeSearch([product.name, product.sku].filter(Boolean).join(' '))
    return (!category.value || category.value === group.key) && terms.every(term => haystack.includes(term))
  })
  const active = matching.find(product => product.id === activeId) || matching[0]
  activeId = active?.id
  const editable = sheet.editable !== false

  $('count-editor').hidden = !active
  $('remove-found').hidden = !editable || !active || active.book_quantity != null || isCounted(active)
  if (active) {
    $('count-product-category').textContent = vehicleStockProductGroup(active).label
    $('count-product').textContent = active.name
    $('count-unit').textContent = active.base_unit ? `Počet (${active.base_unit})` : 'Počet'
    quantity.value = staged.get(active.id) ?? sheet.quantities[active.id] ?? ''
    if (focus) $('count-product').focus({ preventScroll: true })
  }
  $('count-empty').hidden = Boolean(active) || !products.length
  $('count-empty').textContent = search.value || category.value
    ? 'Tomuto výběru neodpovídá žádná položka.'
    : mode === 'done' ? 'Zatím není potvrzená žádná položka.' : 'Všechny položky jsou spočítané.'

  const otherProducts = matching.filter(product => product.id !== activeId)
  $('count-browse').hidden = !otherProducts.length
  $('count-browse-title').textContent = `Další položky (${otherProducts.length})`
  items.replaceChildren(...otherProducts.map(product => {
    const button = element('button')
    button.type = 'button'
    button.className = 'count-item-row'
    button.append(element('strong', product.name), element('span', isCounted(product)
      ? formatQuantity(sheet.quantities[product.id], product) : 'Vybrat'))
    button.onclick = () => {
      activeId = product.id
      renderCounting(true)
      $('count-editor').scrollIntoView({ block: 'nearest' })
    }
    return button
  }))
  $('review-count').textContent = waiting.length ? (sheet.scope === 'vehicle' ? 'Čas a tachometr' : 'Čas a poznámka') : 'Zkontrolovat inventuru'
  $('review-count').classList.toggle('year-end-primary', !waiting.length)
  $('count-picker').hidden = !editable || sheet.completed
  updateControls()
}

function renderSheet(data) {
  sheet = data
  staged.clear()
  activeId = undefined
  mode = data.completed ? 'done' : 'waiting'
  clearFilters()
  updateCategories()
  $('sheet-title').textContent = data.title
  $('sheet-baseline').textContent = data.captured_at
    ? `Evidovaný stav z půlnočního záznamu. Uloženo ${formatDate(data.captured_at)}.`
    : 'Evidovaný stav je zatím orientační. Po půlnoci se zobrazí uložený stav.'
  $('counted-for').value = localTime(data.counted_for)
  $('odometer-field').hidden = data.scope !== 'vehicle'
  $('odometer').value = data.odometer ?? ''
  $('count-note').value = data.note ?? ''
  $('sheet').hidden = false
  $('count-workspace').hidden = false
  $('count-review').hidden = true
  $('count-browse').open = false
  $('count-storage').textContent = 'Ukládá se po potvrzení'
  hidePicker()
  status('count-message', '')
  status('save-status', '')
  document.body.classList.add('is-counting')
  renderCounting()
}

function updateControls() {
  const editable = sheet?.editable !== false
  for (const control of form.querySelectorAll('input,textarea,select,button')) control.disabled = saving
  for (const control of form.querySelectorAll('#count-review :is(input,textarea), #count-editor :is(input,button), #counted-now, #count-actions button')) {
    control.disabled = saving || !editable
  }
  $('count-editor').querySelector('.count-editor-actions').hidden = !editable
  $('count-minus').hidden = $('count-plus').hidden = !editable
  $('count-actions').querySelector('.year-end-actions').hidden = !editable
  const draft = form.querySelector('button[value="draft"]')
  const complete = form.querySelector('button[value="complete"]')
  draft.hidden = sheet.completed
  complete.hidden = sheet.items.some(product => !isCounted(product))
  complete.textContent = sheet.completed ? 'Uložit opravu' : 'Dokončit inventuru'
  $('close-sheet').disabled = saving
}

async function openSheet(id, button) {
  if (saving || opening) return
  if (sheet && hasUnsavedChanges() && !confirm('V soupisu jsou nepotvrzené údaje. Otevřít jiný soupis?')) return
  opening = true
  button.disabled = true
  try {
    renderSheet(await rpc('stock_year_end_2026', { p_location_id: id }))
    $('sheet-title').focus()
  } catch (error) { status('page-status', error.message, true) }
  finally {
    opening = false
    button.disabled = false
  }
}

function hasUnsavedChanges() {
  return !$('sheet').hidden && (staged.size > 0 || saving ||
    $('counted-for').value !== localTime(sheet.counted_for) ||
    $('odometer').value !== String(sheet.odometer ?? '') ||
    $('count-note').value.trim() !== (sheet.note ?? ''))
}

$('close-sheet').onclick = async () => {
  if (saving || (hasUnsavedChanges() && !confirm('V soupisu jsou nepotvrzené údaje. Vrátit se k soupisům?'))) return
  const id = String(sheet.location_id)
  $('sheet').hidden = true
  document.body.classList.remove('is-counting')
  try { await loadOverview() }
  catch (error) { status('page-status', error.message, true) }
  const opener = [...$('sheets').querySelectorAll('button')].find(button => button.dataset.sheetId === id)
  opener?.focus()
}

window.addEventListener('beforeunload', event => {
  if (!hasUnsavedChanges()) return
  event.preventDefault()
  event.returnValue = true
})

function selectMode(value) {
  mode = value
  status('count-message', '')
  renderCounting()
}

$('count-waiting').onclick = () => selectMode('waiting')
$('count-done').onclick = () => selectMode('done')
search.oninput = () => {
  $('count-browse').open = Boolean(search.value)
  status('count-message', '')
  renderCounting()
}
category.onchange = () => {
  status('count-message', '')
  renderCounting()
}

function stageQuantity() {
  if (quantity.value === String(sheet.quantities[activeId] ?? '') && !quantity.validity.badInput) staged.delete(activeId)
  else staged.set(activeId, quantity.value)
  status('count-message', '')
}

quantity.oninput = stageQuantity
for (const [id, delta] of [['count-minus', -1], ['count-plus', 1]]) {
  $(id).onclick = () => {
    quantity.value = Math.max(0, Math.min(Number(quantity.max),
      Number(((Number(quantity.value) || 0) + delta).toFixed(3))))
    stageQuantity()
  }
}
form.onkeydown = event => {
  if (event.key !== 'Enter' || (event.target !== quantity && event.target !== search)) return
  event.preventDefault()
  if (event.target === quantity) void confirmQuantity()
  else if (!$('count-editor').hidden && !quantity.disabled) quantity.focus()
}

function showProduct(product, message) {
  $('count-review').hidden = true
  $('count-workspace').hidden = false
  mode = isCounted(product) ? 'done' : 'waiting'
  activeId = product.id
  clearFilters()
  renderCounting(true)
  status('count-message', message, Boolean(message))
  $('count-editor').scrollIntoView({ block: 'nearest' })
}

function showReview() {
  const unconfirmed = sheet.items.find(product => staged.has(product.id))
  if (unconfirmed) {
    showProduct(unconfirmed, 'Nejdřív potvrď rozepsaný počet.')
    return
  }
  const adjustments = new Map()
  for (const { source_label: label, quantity, unit } of sheet.comparison_adjustments || []) {
    const changes = adjustments.get(label) || []
    changes.push([signedNumber.format(quantity), unit].filter(Boolean).join(' '))
    adjustments.set(label, changes)
  }
  $('count-comparison-basis').hidden = !adjustments.size
  $('count-cutoff-adjustments').replaceChildren(...[...adjustments].map(([label, changes]) =>
    element('li', `${label} · ${changes.join(', ')}`)))

  const differences = orderedItems().filter(product => isCounted(product)
    && (product.book_quantity == null || Number(product.book_quantity) !== Number(sheet.quantities[product.id])))
  $('difference-summary').textContent = differences.length ? `Položky s rozdílem: ${differences.length}` : 'Bez rozdílů v napočtených položkách.'
  $('count-differences').replaceChildren(...differences.map(product => {
    const row = element('li')
    const label = element('div')
    const adjusted = Number(product.adjustment_quantity || 0) !== 0
    const bookLabel = adjusted ? 'Upravená evidence' : 'Evidence'
    const book = product.book_quantity == null ? 'Mimo evidenci' : `${bookLabel} ${formatQuantity(product.book_quantity, product)}`
    label.append(element('strong', product.name),
      element('span', `${book} · Napočteno ${formatQuantity(sheet.quantities[product.id], product)}`))
    if (adjusted) {
      const delta = [signedNumber.format(product.adjustment_quantity), product.base_unit].filter(Boolean).join(' ')
      label.append(element('small', `Půlnoční stav ${formatQuantity(product.snapshot_quantity ?? 0, product)} · Korekce ${delta}`))
    }
    row.append(label)
    if (sheet.editable !== false) {
      const edit = element('button', 'Upravit')
      edit.type = 'button'
      edit.className = 'year-end-button'
      edit.setAttribute('aria-label', `Upravit počet · ${product.name}`)
      edit.onclick = () => showProduct(product)
      row.append(edit)
    }
    return row
  }))
  $('count-workspace').hidden = true
  $('count-review').hidden = false
  $('count-review-title').focus()
}

$('review-count').onclick = showReview
$('back-to-count').onclick = () => {
  $('count-review').hidden = true
  $('count-workspace').hidden = false
  renderCounting()
  $('sheet-title').focus()
}
$('counted-now').onclick = () => { $('counted-for').value = localTime(new Date()) }

async function persistCount(quantities, completed, saveDetails = false) {
  const countedFor = $('counted-for').value
  const recordedTime = saveDetails && countedFor !== localTime(sheet.counted_for)
    ? countedFor ? new Date(countedFor).toISOString() : null
    : sheet.counted_for
  const odometer = $('odometer').value
  return rpc('save_stock_year_end_2026', {
    p_location_id: sheet.location_id,
    p_expected_updated_at: sheet.updated_at,
    p_quantities: quantities,
    p_counted_for: recordedTime,
    p_odometer: saveDetails ? (odometer === '' ? null : Number(odometer)) : sheet.odometer,
    p_note: saveDetails ? $('count-note').value.trim() : sheet.note,
    p_completed: completed,
  })
}

async function confirmQuantity(zero = false) {
  if (saving || sheet.editable === false || activeId == null) return
  if (!zero && (quantity.value === '' || !quantity.validity.valid)) {
    status('count-message', 'Zadej skutečný počet nebo zvol „Nemám“.', true)
    quantity.focus()
    quantity.reportValidity()
    return
  }
  const product = sheet.items.find(item => item.id === activeId)
  const value = zero ? 0 : Number(quantity.value)
  // Keep the intended value visible if the write fails.
  quantity.value = value
  stageQuantity()
  saving = true
  updateControls()
  $('count-storage').textContent = 'Ukládám počet…'
  try {
    const previousOrder = orderedItems()
    const unsavedProducts = sheet.items.filter(item => item.id !== product.id && item.book_quantity == null && !isCounted(item))
    sheet = await persistCount({ ...sheet.quantities, [product.id]: value }, sheet.completed)
    sheet.items.push(...unsavedProducts)
    staged.delete(product.id)
    if (mode === 'waiting') {
      const currentIndex = previousOrder.findIndex(item => item.id === product.id)
      const orderedNext = [...previousOrder.slice(currentIndex + 1), ...previousOrder.slice(0, currentIndex)]
        .filter(item => !isCounted(item))
      const nextInGroup = category.value && orderedNext.find(item => vehicleStockProductGroup(item).key === category.value)
      if (!nextInGroup) category.value = ''
      search.value = ''
      $('count-browse').open = false
      activeId = (nextInGroup || orderedNext[0])?.id
    }
    renderCounting(true)
    $('count-storage').textContent = `Uloženo ${formatQuantity(value, product)}`
  } catch (error) {
    $('count-storage').textContent = 'Počet čeká na uložení'
    status('count-message', error.message, true)
  } finally {
    saving = false
    updateControls()
  }
  if (activeId == null && !$('review-count').hidden) $('review-count').focus({ preventScroll: true })
}

$('confirm-count').onclick = () => confirmQuantity()
$('count-zero').onclick = () => confirmQuantity(true)
$('remove-found').onclick = () => {
  const product = sheet.items.find(item => item.id === activeId)
  if (saving || !product || product.book_quantity != null || isCounted(product)) return
  sheet.items = sheet.items.filter(item => item.id !== product.id)
  staged.delete(product.id)
  updateCategories()
  renderCounting(true)
}

form.addEventListener('submit', async event => {
  event.preventDefault()
  if (saving || !sheet || sheet.editable === false || $('count-review').hidden || !event.submitter) return
  status('save-status', '')
  const complete = sheet.completed || event.submitter.value === 'complete'
  const invalidDetail = [$('counted-for'), $('odometer')].find(input => !input.closest('[hidden]') && !input.validity.valid)
  if (invalidDetail) {
    invalidDetail.focus()
    invalidDetail.reportValidity()
    return
  }
  if (complete) {
    const missingProduct = sheet.items.find(product => product.book_quantity != null && !isCounted(product))
    if (missingProduct) {
      showProduct(missingProduct, 'Před dokončením potvrď počet u všech evidovaných položek.')
      return
    }
    const missingTime = !$('counted-for').value
    if (missingTime || (sheet.scope === 'vehicle' && $('odometer').value === '')) {
      status('save-status', missingTime ? 'Doplň skutečný čas počítání.' : 'Doplň stav tachometru.', true)
      $(missingTime ? 'counted-for' : 'odometer').focus()
      return
    }
    if (!Object.keys(sheet.quantities).length
      && !confirm('Potvrzujete, že v tomto autě nebo skladu fyzicky žádné zboží není?')) return
  }

  saving = true
  updateControls()
  try {
    sheet = await persistCount(sheet.quantities, complete, true)
    $('sheet-completed').hidden = !sheet.completed
    status('save-status', complete ? 'Soupis je označený jako spočítaný.' : 'Rozpracovaný soupis je uložený.')
    if (complete) {
      $('count-storage').hidden = true
      $('sheet-completed').scrollIntoView({ block: 'nearest' })
    }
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

function hidePicker() {
  $('picker').hidden = true
  $('show-picker').setAttribute('aria-expanded', 'false')
}

$('show-picker').onclick = async () => {
  if (!$('picker').hidden) {
    hidePicker()
    return
  }
  $('show-picker').disabled = true
  const openedSheet = sheet
  try {
    options ??= await catalog()
    if (openedSheet !== sheet || $('sheet').hidden) return
    const used = new Set(sheet.items.map(product => String(product.id)))
    $('catalog').replaceChildren(...options.filter(item => !used.has(String(item.id))).map(item => {
      const option = element('option', [item.name, item.sku].filter(Boolean).join(' · '))
      option.value = item.id
      return option
    }))
    $('picker').hidden = false
    $('show-picker').setAttribute('aria-expanded', 'true')
    $('catalog').focus()
  } catch (error) { status('count-message', error.message, true) }
  finally { $('show-picker').disabled = saving }
}
$('add-item').onclick = () => {
  const product = options?.find(item => String(item.id) === $('catalog').value)
  if (!product || sheet.items.some(item => item.id === product.id)) return
  sheet.items.push(product)
  hidePicker()
  updateCategories()
  showProduct(product)
  quantity.focus()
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
