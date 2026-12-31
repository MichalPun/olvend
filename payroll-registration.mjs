import { supabase } from './supabase.js'
import { regzecOutbox, initializePayrollIsds } from './payroll-isds.mjs?v=regzec-direct-outbox'
import { validateFilingXml } from './payroll-jmhz-2027.mjs?v=regzec-automation'
import { csszTasksForMonth, endConfirmation, endConfirmationLabel, renderCsszTasks } from './payroll-registration-queue.mjs?v=regzec27-logical-check'
import { estimateNkpz, officialMatch, readCsszExport, registrationKind, registrationXml } from './payroll-cssz-registration.mjs?v=regzec-automation'

const $ = id => document.getElementById(id)
const cleanId = value => String(value || '').replace(/[\s/]/g, '')
const textField = (name, title, attrs = '') =>
  `<label class="workbench-field">${title}<input name="${name}" ${attrs}></label>`
const choice = (name, title, values) => `<label class="workbench-field">${title}<select name="${name}">
  <option value="">Vyberte</option>${values.map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></label>`
const flag = (name, title) => choice(name, title, [['A', 'Ano'], ['N', 'Ne']])
const workModes = [['1', 'Jednosměnný'], ['2', 'Dvousměnný'], ['3', 'Vícesměnný'], ['4', 'Neuvedeno']]
const codes = { hpp: '123456789'.split(''), dpp: [...'TUVWXYZ', 'ZA', 'ZB', 'ZC'], dpc: 'ABCDEFGHIJ'.split(''), executive: ['S'] }
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague', dateStyle: 'short' }).format(new Date())
const dateLabel = value => value ? value.split('-').reverse().join('.') : 'bez konce'
const drafts = new Map()
const profileByEmployee = new Map()
const employeeById = new Map()
let submissionStates = []
let automationMode = 'off'
const requested = new URLSearchParams(location.search)
const requestedId = requested.get('contract')
let contracts = []
let selected
let registry = []
let prepared
let pendingMatch
let revision = 0
let registrationTasks = []
let batchBusy = false

function unwrap(result) {
  if (result.error) throw new Error(result.error.message)
  return result.data
}

async function pages(query) {
  const result = []
  for (let offset = 0; ; offset += 500) {
    const batch = unwrap(await query().range(offset, offset + 499))
    result.push(...batch)
    if (batch.length < 500) return result
  }
}

function label(contract, { includeStart = true } = {}) {
  const person = employeeById.get(contract.employee_id)
  const title = `${person.surname} ${person.name} · ${registrationKind[contract.employment_kind]} · ${contract.job_title || 'bez pozice'}`
  return includeStart ? `${title} · ${contract.valid_from ? dateLabel(contract.valid_from) : 'začátek neuveden'}` : title
}

function activeContext() {
  const contract = selected
  return { action: $('action').value, employee: employeeById.get(contract.employee_id), contract,
    profile: profileByEmployee.get(contract.employee_id) || {}, input: Object.fromEntries(new FormData($('draft'))) }
}

function key(contract = selected, action = $('action').value) {
  return `${contract.id}:${action}`
}

function invalidate() {
  prepared = null
  pendingMatch = null
  revision++
  $('download').hidden = $('databox').hidden = $('assign').hidden = $('record-matched-end').hidden = true
  $('result').textContent = $('match').textContent = ''
}

function availableOic(profile, input) {
  const choices = new Set(registry.filter(row => row.payer === input.payer && row.nationalId === cleanId(profile.national_id))
    .map(row => row.oic).filter(Boolean))
  if (profile.cssz_oic) choices.add(profile.cssz_oic)
  if (choices.size > 1) throw new Error('Záznamy ČSSZ mají rozdílné OIČ. Ověřte údaje před pokračováním.')
  return [...choices][0]
}

function initialData(contract, action) {
  const earlier = contracts.filter(row => row.version_group_id && row.version_group_id === contract.version_group_id)
    .map(row => row.valid_from).filter(Boolean).sort()
  const payers = [...new Set(registry.map(row => row.payer).filter(value => /^\d{10}$/.test(value || '')))]
  return { company: 'OLMIKA s.r.o.', payer: payers.length === 1 ? payers[0] : '', eventDate: earlier[0] || contract.valid_from,
    activity: contract.employment_kind === 'executive' ? 'S' : '',
    nkpz: estimateNkpz(contract, contracts),
    workmode: contract.employment_kind === 'hpp' ? '' : '4',
    continuous: contract.employment_kind === 'executive' ? 'N' : '',
    workplace: contract.employment_kind === 'hpp' ? contract.workplace : 'Brno',
    municipality: contract.employment_kind === 'hpp' ? '' : 'Brno',
    municipalityCode: contract.employment_kind === 'hpp' ? '' : '582786',
    ...drafts.get(key(contract, action))?.fields }
}

function renderDraft() {
  invalidate()
  const action = $('action').value
  const contract = selected
  const canRecord = action === 'end' && contract?.valid_to && contract.valid_to <= today()
  const confirmation = canRecord && endConfirmation(contract, drafts.get(key(contract, 'end'))?.fields)
  const canPrepare = contract?.record_state === 'locked' && !confirmation
  $('draft').hidden = $('imports').hidden = !canPrepare
  $('regzec-automation-verify').hidden = automationMode === 'off' || !canPrepare
  $('record-external-end').hidden = !canRecord || Boolean(confirmation)
  $('reopen-end').hidden = !confirmation
  $('end-status').textContent = confirmation ? endConfirmationLabel(confirmation) : ''
  if (!contract) {
    $('relation').textContent = 'Vyberte pracovní vztah.'
    return
  }
  const isStart = action === 'start'
  const officialId = contract.jmhz_employment_id
  $('relation').textContent = `${dateLabel(contract.valid_from)} až ${dateLabel(contract.valid_to)}` +
    (officialId ? ` · ID ČSSZ ${officialId}` : confirmation ? '' : ' · ID ČSSZ zatím chybí')
  if (!canPrepare) return
  $('fields').innerHTML = `
    <div class="workbench-row">
      ${textField('company', 'Zaměstnavatel', 'maxlength="100"')}
      ${textField('payer', 'Variabilní symbol ČSSZ', 'inputmode="numeric" maxlength="10"')}
      ${textField('office', 'Kód pracoviště ČSSZ', 'inputmode="numeric" maxlength="3"')}
    </div>
    <div class="workbench-row">
      ${choice('activity', 'Druh činnosti ČSSZ', codes[contract.employment_kind].map(value =>
        [value, value === 'S' ? 'S · jednatel' : value]))}
      ${isStart ? textField('eventDate', 'Rozhodný den nástupu', 'type="date"') : ''}
    </div>
    ${isStart ? `
      <p class="muted">U jednatele už ve funkci ověřte, kdy vznikl nárok na zdanitelné plnění. U ostatních vztahů ověřte den nástupu. Kód činnosti zvolte podle souběžných vztahů v evidenci ČSSZ.</p>
      <div class="workbench-row">
        ${contract.cz_isco_code ? '' : textField('czIsco', 'Kód zaměstnání CZ-ISCO', 'inputmode="numeric" maxlength="5"')}
        ${textField('nkpz', 'Postavení v zaměstnání (NKPZ)', 'inputmode="numeric" maxlength="4"')}
        ${flag('lead', 'Vedoucí zaměstnanec')}
        ${textField('education', 'Dosavadní vzdělání (kód KKOV)', 'maxlength="1"')}
        ${choice('workmode', 'Pracovní režim', workModes)}
        ${flag('continuous', 'Nepřetržitý provoz')}
      </div>
      <div class="workbench-row">
        ${textField('workplace', 'Místo výkonu práce pro REGZEC', 'maxlength="200"')}
        ${textField('municipality', 'Název obce', 'maxlength="60"')}
        ${textField('municipalityCode', 'Kód obce', 'inputmode="numeric" maxlength="6"')}
      </div>
      <p class="muted">U dohod a výkonu funkce se pro REGZEC používá sídlo zaměstnavatele. Pro kódy použijte
        <a href="https://csu.gov.cz/vykazy/metodika-k-atributum-csu-2027" target="_blank" rel="noopener">metodiku ČSÚ</a>.</p>
      ` : `
      <div class="workbench-row">${choice('endType', 'Podklady pro Úřad práce', [
        ['exempt', 'Starobní důchod nebo bez účasti na pojištění po celou dobu vztahu'],
        ['insured', 'Zaměstnání s účastí na pojištění'], ['death', 'Skončení úmrtím']])}</div>
      <fieldset id="insured" hidden>
        <legend>Údaje pro podporu v nezaměstnanosti</legend>
        <div class="workbench-row">
          ${textField('insuranceFrom', 'Doba důchodového pojištění od', 'type="date"')}
          ${textField('insuranceTo', 'Doba důchodového pojištění do', 'type="date"')}
          ${textField('averageNet', 'Průměrný čistý výdělek v Kč', 'inputmode="numeric" maxlength="10"')}
          ${contract.employment_kind === 'executive' ? '' : textField('terminationCode', 'Důvod skončení (kód ČSSZ)', 'inputmode="numeric" maxlength="3"')}
        </div>
        <p class="muted">Má-li vztah více období pojištění, odstupné nebo jiné obdobné plnění, použijte úplný formulář v ePortálu.</p>
        <label class="checkbox"><input type="checkbox" name="simpleEnd" value="yes"> Jedno období pojištění a bez odstupného nebo obdobných plnění</label>
      </fieldset>
    `}
    <label class="checkbox"><input type="checkbox" name="reviewed" value="yes">
      ${isStart ? 'Ověřil/a jsem den nástupu, druh činnosti a českou příslušnost k pojištění.'
        : 'Ověřil/a jsem skutečné skončení vztahu a druh činnosti z evidence ČSSZ.'}
    </label>`
  for (const [name, value] of Object.entries(initialData(contract, action))) {
    const field = $('draft').elements.namedItem(name)
    if (field && field.type !== 'checkbox') field.value = value ?? ''
  }
  updateEndType()
  renderDraftReadiness()
}

function updateEndType() {
  const insured = $('insured')
  if (insured) {
    insured.hidden = $('draft').elements.endType.value !== 'insured'
    insured.disabled = insured.hidden
  }
}

function buildRegistration(context) {
  const { contract, profile, input, action } = context
  if (action === 'end' && endConfirmation(contract, drafts.get(key(contract, action))?.fields)) {
    throw new Error('Odhláška je evidovaná jako vyřízená.')
  }
  if (action === 'start' && registry.some(row => row.payer === input.payer && row.nationalId === cleanId(profile.national_id) &&
    row.activity === input.activity && row.date === input.eventDate)) {
    throw new Error('Vztah je v přiloženém seznamu ČSSZ. Ověřte ho a přiřaďte jeho ID.')
  }
  return registrationXml({ ...context, today: today(), knownOic: availableOic(profile, input),
    previousVersions: contracts.some(row => row.id !== contract.id && row.version_group_id &&
      row.version_group_id === contract.version_group_id && row.record_state === 'superseded') })
}

function renderDraftReadiness() {
  const output = $('draft-readiness')
  if (!selected || $('draft').hidden) {
    output.textContent = ''
    return
  }
  try {
    const context = activeContext()
    const { missing } = buildRegistration({ ...context, input: { ...context.input, reviewed: 'yes' } })
    output.textContent = missing.length ? `K doplnění před ověřením XML\n${missing.map(item => `• ${item}`).join('\n')}`
      : 'Podklady jsou vyplněné. Zkontrolujte je a ověřte XML.'
  } catch (error) {
    output.textContent = error.message
  }
}

function renderQueue() {
  const month = $('queue-month').value
  const employees = [...employeeById.values()]
  registrationTasks = csszTasksForMonth(month, contracts, [...drafts.values()], {
    employees, submissionStates, includeCompleted: $('show-completed').checked,
  })
  for (const action of ['start', 'end']) {
    $(`regzec-retry-${action}`).hidden = !registrationTasks.some(task => task.action === action && task.canRetry)
  }
  renderCsszTasks($('registration-queue'), { month, tasks:registrationTasks, employees })
}

$('queue-month').addEventListener('change', renderQueue)
$('show-completed').addEventListener('change', renderQueue)

function renderOptions() {
  const query = $('search').value.trim().toLocaleLowerCase('cs')
  const isEnd = $('action').value === 'end'
  const rows = contracts.filter(row => row.current_version && (isEnd ? row.valid_to : row.record_state === 'locked') &&
    employeeById.has(row.employee_id) && label(row).toLocaleLowerCase('cs').includes(query))
    .sort((a, b) => label(a).localeCompare(label(b), 'cs'))
  const value = selected?.id
  $('contract').replaceChildren(new Option('Vyberte pracovní vztah', ''), ...rows.map(row => new Option(label(row), row.id)))
  if (rows.some(row => row.id === value)) $('contract').value = value
}

function syncSelection() {
  selected = contracts.find(row => row.id === $('contract').value)
  renderDraft()
}

$('selection').addEventListener('submit', event => event.preventDefault())
$('search').addEventListener('input', () => {
  renderOptions()
  if ($('contract').value !== (selected?.id || '')) syncSelection()
})
$('contract').addEventListener('change', syncSelection)
$('action').addEventListener('change', () => { renderOptions(); syncSelection() })
$('draft').addEventListener('input', () => { invalidate(); updateEndType(); renderDraftReadiness() })

async function storeDraft(contract, action, fields) {
  const draftKey = key(contract, action)
  const previous = drafts.get(draftKey)
  const table = supabase.from('payroll_cssz_registration_drafts')
  const values = { fields, updated_at: new Date().toISOString() }
  const write = previous
    ? table.update(values).eq('contract_id', contract.id).eq('action', action).eq('updated_at', previous.updated_at)
    : table.insert({ contract_id: contract.id, action, ...values })
  const result = await write.select('contract_id,action,fields,updated_at').maybeSingle()
  if (result.error?.code === '23505' || (!result.error && !result.data)) {
    throw new Error('Záznam se mezitím změnil. Obnovte stránku a zkontrolujte aktuální stav.')
  }
  drafts.set(draftKey, unwrap(result))
  renderQueue()
}

async function changeEndConfirmation(source, button) {
  const contract = selected
  if (!contract?.valid_to || contract.valid_to > today() || $('action').value !== 'end') return
  const saved = drafts.get(key(contract, 'end'))?.fields
  const fields = { ...saved }
  const version = revision
  button.disabled = true
  try {
    if (source) {
      fields.endConfirmation = { source, endDate: contract.valid_to, recordedAt: new Date().toISOString() }
    } else {
      delete fields.endConfirmation
    }
    await storeDraft(contract, 'end', fields)
    if (revision === version) {
      renderDraft()
      if (!source) $('end-status').textContent = 'Odhláška je opět ke kontrole.'
    }
  } catch (error) {
    if (revision === version) $('end-status').textContent = error.message
  } finally { button.disabled = false }
}

$('record-external-end').onclick = () => changeEndConfirmation('employer', $('record-external-end'))
$('reopen-end').onclick = () => changeEndConfirmation(null, $('reopen-end'))
$('record-matched-end').onclick = () => {
  if (pendingMatch && selected && pendingMatch.contract.id === selected.id && pendingMatch.match.end === selected.valid_to) {
    return changeEndConfirmation('registry', $('record-matched-end'))
  }
}

$('save').onclick = async () => {
  const context = activeContext()
  const { reviewed, ...fields } = context.input
  const version = revision
  $('save').disabled = true
  try {
    await storeDraft(context.contract, context.action, fields)
    if (revision === version) $('result').textContent = 'Rozpracovaný návrh byl uložen.'
  } catch (error) {
    if (revision === version) $('result').textContent = error.message
  } finally { $('save').disabled = false }
}

function renderAutomation({ mode, jobs }) {
  automationMode = mode
  $('regzec-automation').hidden = false
  $('regzec-automation-verify').hidden = mode === 'off' || $('draft').hidden
  $('regzec-automation-mode').textContent = {
    off: 'Automatické podání je vypnuté.',
    preview: 'Kontrola nanečisto. Ověřená podání se v tomto režimu neposílají.',
    live: 'Ověřené podklady se odešlou automaticky po splnění podmínek.',
  }[mode]
  const taskList = document.createElement('ul')
  for (const job of jobs) {
    const item = document.createElement('li')
    const relation = contracts.find(contract => contract.id === job.contract_id)
    const title = relation && employeeById.has(relation.employee_id) ? label(relation, { includeStart: false }) : 'Úvazek'
    item.textContent = title + ' · ' + (job.action === 'start' ? 'Přihláška' : 'Odhláška') + ' · ' + (job.note || 'Ke kontrole')
    if (['queued','waiting','ready'].includes(job.state)) {
      const cancel = document.createElement('button')
      cancel.type = 'button'
      cancel.className = 'switch'
      cancel.textContent = 'Pozastavit'
      cancel.onclick = async () => {
        cancel.disabled = true
        try { renderAutomation(await regzecOutbox('automation', { operation:'cancel', contractId:job.contract_id, filingAction:job.action })) }
        catch (error) { $('regzec-automation-mode').textContent = error.message }
        finally { cancel.disabled = false }
      }
      item.append(' ', cancel)
    }
    taskList.append(item)
  }
  $('regzec-automation-jobs').replaceChildren(taskList)
}

async function loadAutomation(showError = false) {
  try { renderAutomation(await regzecOutbox('automation', { operation:'status' })) }
  catch (error) {
    if (showError) $('regzec-automation-mode').textContent = error.message
  }
}

$('regzec-automation-refresh').onclick = () => loadAutomation(true)
$('regzec-automation-verify').onclick = async () => {
  const context = activeContext()
  const { reviewed, ...fields } = context.input
  if (reviewed !== 'yes') {
    $('result').textContent = 'Před zařazením potvrďte údaje o nástupu nebo skončení.'
    return
  }
  const control = $('regzec-automation-verify')
  const version = revision
  control.disabled = true
  try {
    await storeDraft(context.contract, context.action, fields)
    const saved = drafts.get(key(context.contract, context.action))
    const result = await regzecOutbox('automation', { operation:'verify', contractId:context.contract.id,
      filingAction:context.action, updatedAt:saved.updated_at, confirmed:true })
    renderAutomation(result)
    if (version === revision) $('result').textContent = 'Ověřené podklady jsou ve frontě.'
  } catch (error) {
    if (version === revision) $('result').textContent = error.message
  } finally { control.disabled = false }
}

$('draft').onsubmit = async event => {
  event.preventDefault()
  const version = revision
  $('download').hidden = $('databox').hidden = true
  prepared = null
  $('verify').disabled = true
  try {
    const context = activeContext()
    const { input } = context
    const result = buildRegistration(context)
    if (result.missing.length) throw new Error(result.missing.map(item => `• ${item}`).join('\n'))
    const status = await validateFilingXml(result.xml, { payer: input.payer, registration: true })
    if (revision === version) {
      prepared = result
      $('result').textContent = `XML vyhovuje schématu ČSSZ ${status.version}. Věcnou kontrolu potvrdí ČSSZ po podání.`
      $('download').hidden = $('databox').hidden = false
    }
  } catch (error) {
    if (revision === version) $('result').textContent = error.message
  } finally { $('verify').disabled = false }
}

$('download').onclick = () => {
  if (!prepared) return
  const url = URL.createObjectURL(new Blob([prepared.xml], { type: 'application/xml;charset=UTF-8' }))
  const anchor = Object.assign(document.createElement('a'), { download: prepared.name, href: url })
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

const regzecDialog = $('regzec-review')
const regzecStatus = $('regzec-review-status')
const regzecSend = $('regzec-review-send')
const regzecClose = $('regzec-review-close')
let regzecReview
let regzecReady = false
const batchConfirmation = $('regzec-review-confirmed')

function showRegzecReview(preview, input, { description, included = [], excluded = [] }) {
  const isBatch = Array.isArray(input.filings)
  regzecReview = input
  regzecReady = preview.sendingEnabled
  $('regzec-review-recipient').textContent = preview.recipient ? `e-Podání ČSSZ · ${preview.recipient}` : ''
  $('regzec-review-filing').textContent = description
  $('regzec-review-batch').hidden = !isBatch
  $('regzec-review-ready').hidden = included.length === 0
  $('regzec-review-confirmation').hidden = included.length === 0
  $('regzec-review-skipped').hidden = excluded.length === 0
  for (const [id, rows] of [['regzec-review-included',included], ['regzec-review-excluded',excluded]]) {
    $(id).replaceChildren(...rows.map(text => Object.assign(document.createElement('li'), { textContent:text })))
  }
  batchConfirmation.checked = false
  batchConfirmation.disabled = !regzecReady
  regzecStatus.textContent = preview.state === 'sent' ? `Zpráva už byla podána do ISDS. ID ${preview.messageId}.`
    : preview.state === 'sending' ? 'Předchozí pokus nemá potvrzený výsledek. Zkontrolujte složku Odeslané v ISDS.'
    : isBatch && !included.length ? 'K přípravě dávky teď není dostupný žádný úvazek.'
    : regzecReady ? 'Podání je připravené. Zpráva se odešle až po potvrzení.'
    : 'Kontrola nanečisto prošla. Ostré odesílání REGZEC je vypnuté.'
  regzecSend.disabled = !regzecReady || isBatch
  regzecDialog.showModal()
}

batchConfirmation.onchange = () => { regzecSend.disabled = !regzecReady || !batchConfirmation.checked }

async function prepareBatch(action, onlyRejected = false) {
  if (batchBusy) return
  const month = $('queue-month').value
  const candidates = registrationTasks.filter(task => task.action === action && task.saved &&
    task.contract.record_state === 'locked' && (!onlyRejected || task.canRetry))
  const status = $('regzec-batch-status')
  batchBusy = true
  status.textContent = 'Kontroluji uložené návrhy pro hromadné podání…'
  try {
    const classified = await Promise.all(candidates.map(async ({ contract }) => {
      const input = { ...initialData(contract, action), reviewed:'yes' }
      const effective = action === 'start' ? input.eventDate : contract.valid_to
      const name = `${label(contract, { includeStart:false })} · ${action === 'start' ? 'nástup' : 'skončení'} ${effective ? dateLabel(effective) : 'termín neuveden'}`
      try {
        const result = buildRegistration({ contract, action, input,
          employee:employeeById.get(contract.employee_id), profile:profileByEmployee.get(contract.employee_id) || {} })
        if (result.missing.length) {
          const firstDay = new Date(Date.parse(effective) - 8 * 86_400_000)
          const issue = result.missing.map(message => {
            if (action === 'start' && message.startsWith('XML lze vytvořit') && firstDay.getTime() > Date.parse(today())) {
              return `K podání od ${dateLabel(firstDay.toISOString().slice(0, 10))}`
            }
            if (action === 'end' && effective > today() && message.startsWith('odhlášku lze vytvořit')) {
              return `K podání po skončení dne ${dateLabel(effective)}`
            }
            return message
          })
          return { name, issue:issue.join('. ') }
        }
        await validateFilingXml(result.xml, { payer:input.payer, registration:true })
        return { name, filing:{ contractId:contract.id, fileName:result.name, xml:result.xml } }
      } catch (error) {
        return { name, issue:error.message }
      }
    }))
    const filings = classified.flatMap(item => item.filing ? [item.filing] : [])
    const preview = filings.length ? await regzecOutbox('preview', { action, filings })
      : { included:[], excluded:[], files:[], sendingEnabled:false }
    if ($('queue-month').value !== month || regzecDialog.open) return
    const picked = new Set(preview.included)
    const statuses = new Map(preview.excluded.map(item => [item.contractId, item.state === 'sent'
      ? `Zpráva už byla podána do ISDS. ID ${item.messageId}.` : 'Předchozí odeslání zatím není potvrzené.']))
    const included = classified.filter(item => picked.has(item.filing?.contractId)).map(item => item.name)
    const excluded = classified.filter(item => !picked.has(item.filing?.contractId))
      .map(item => `${item.name} · ${item.issue || statuses.get(item.filing.contractId)}`)
    showRegzecReview(preview, { action, filings:filings.filter(filing => picked.has(filing.contractId)) },
      { description:preview.files.join(' · '), included, excluded })
    status.textContent = ''
  } catch (error) {
    status.textContent = error.message
  } finally { batchBusy = false }
}

$('regzec-batch-start').onclick = () => prepareBatch('start')
$('regzec-batch-end').onclick = () => prepareBatch('end')
$('regzec-retry-start').onclick = () => prepareBatch('start', true)
$('regzec-retry-end').onclick = () => prepareBatch('end', true)

$('databox').onclick = async () => {
  if (!prepared) return
  const version = revision
  const { contract, action } = activeContext()
  const input = { contractId: contract.id, action, fileName: prepared.name, xml: prepared.xml }
  $('databox').disabled = true
  try {
    const preview = await regzecOutbox('preview', input)
    if (revision !== version) return
    if (!regzecDialog.open) showRegzecReview(preview, input, { description:`${label(contract)} · ${preview.fileName}` })
  } catch (error) {
    if (revision === version) $('result').textContent = error.message
  } finally { $('databox').disabled = false }
}

regzecClose.onclick = () => regzecDialog.close()
regzecDialog.onclose = () => { regzecReview = null; regzecReady = false }
regzecDialog.oncancel = event => { if (regzecClose.disabled) event.preventDefault() }
regzecSend.onclick = async () => {
  if (regzecSend.disabled || !regzecReview) return
  regzecSend.disabled = regzecClose.disabled = true
  batchConfirmation.disabled = true
  regzecStatus.textContent = 'Odesílám do ISDS…'
  try {
    const result = await regzecOutbox('send', { ...regzecReview, confirmed:true, requestId:crypto.randomUUID() })
    regzecStatus.textContent = `Podáno do ISDS. ID zprávy ${result.messageId}. Výsledek zpracování ověřte v protokolu ČSSZ.`
    await loadSubmissionStates()
    renderQueue()
  } catch (error) {
    regzecStatus.textContent = `${error.message} Před dalším pokusem ověřte stav ve složce Odeslané.`
  } finally { regzecClose.disabled = false }
}

$('registry').onchange = async () => {
  invalidate()
  registry = []
  const file = $('registry').files[0]
  if (!file) return
  try {
    if (file.size > 12_000_000) throw new Error('Zvolte XML export do 12 MB.')
    const list = readCsszExport(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))
    if ($('registry').files[0] !== file) return
    if (!list.length) throw new Error('Export neobsahuje žádné vztahy.')
    registry = list
    const payer = $('draft').elements.payer
    if (payer && !payer.value) payer.value = initialData(selected, $('action').value).payer
    renderDraftReadiness()
    $('match').textContent = `Načteno ${list.length} vztahů z exportu ČSSZ.`
  } catch (error) {
    if ($('registry').files[0] === file) $('match').textContent = error.message
  }
}

$('compare').onclick = () => {
  $('assign').hidden = $('record-matched-end').hidden = true
  pendingMatch = null
  try {
    if (!registry.length) throw new Error('Nejdřív načtěte XML export ze Seznamu zaměstnanců ČSSZ.')
    const context = activeContext()
    const match = officialMatch(registry, context)
    pendingMatch = { contract: selected, match }
    if (context.action === 'end') {
      $('match').textContent = `Evidence ČSSZ potvrzuje skončení vztahu dne ${dateLabel(match.end)}.`
      $('record-matched-end').hidden = false
      return
    }
    $('match').textContent = `Nalezeno ID ${match.id} pro kód ${match.activity} a nástup ${dateLabel(match.date)}.`
    $('assign').hidden = false
  } catch (error) { $('match').textContent = error.message }
}

$('assign').onclick = async () => {
  if (!pendingMatch) return
  const { contract, match } = pendingMatch
  const version = revision
  $('assign').disabled = true
  try {
    unwrap(await supabase.rpc('payroll_import_cssz_employment', {
      p_contract_id: contract.id, p_national_id: match.nationalId, p_cssz_start: match.date,
      p_activity: match.activity, p_employment_id: match.id, p_oic: match.oic,
    }))
    contract.jmhz_employment_id = match.id
    renderQueue()
    profileByEmployee.get(contract.employee_id).cssz_oic = match.oic
    if (revision === version) {
      $('relation').textContent = `${dateLabel(contract.valid_from)} až ${dateLabel(contract.valid_to)} · ID ČSSZ ${match.id}`
      $('match').textContent = 'ID zaměstnání bylo přiřazeno k úvazku pro měsíční JMHZ.'
      $('assign').hidden = true
      pendingMatch = null
    }
  } catch (error) {
    if (revision === version) $('match').textContent = error.message
  } finally { $('assign').disabled = false }
}

async function loadSubmissionStates() {
  const { data, error } = await supabase.rpc('payroll_regzec_status')
  if (error) {
    $('regzec-batch-status').textContent = 'Stavy předchozích podání se nepodařilo načíst. Před odesláním je ověří server.'
    return
  }
  submissionStates = data || []
}

async function init() {
  if (!unwrap(await supabase.rpc('has_payroll_card_access'))) throw new Error('K registracím potřebujete přístup ke mzdovým kartám.')
  void initializePayrollIsds($('isds'))
  const [people, profiles, relations, saved] = await Promise.all([
    pages(() => supabase.from('employees').select('id,name,surname,active').order('id')),
    pages(() => supabase.from('payroll_employee_profiles').select(
      'employee_id,national_id,birth_date,birth_surname,place_of_birth,country_of_birth_code,gender,citizenship_code,tax_residency_code,street,city,postal_code,country_code,pension_recipient,health_insurer_code,data_verified_at,cssz_oic').order('employee_id')),
    pages(() => supabase.from('payroll_employment_contracts').select(
      'id,employee_id,valid_from,valid_to,status,record_state,current_version,version_group_id,signed_on,employment_kind,job_title,contract_term,workplace,cz_isco_code,small_scale_employment,jmhz_employment_id').in('employment_kind', Object.keys(registrationKind)).order('id')),
    pages(() => supabase.from('payroll_cssz_registration_drafts').select('contract_id,action,fields,updated_at').order('contract_id').order('action')),
    loadSubmissionStates(),
  ])
  contracts = relations
  for (const employee of people) employeeById.set(employee.id, employee)
  for (const profile of profiles) profileByEmployee.set(profile.employee_id, profile)
  for (const draft of saved) drafts.set(`${draft.contract_id}:${draft.action}`, draft)
  $('workspace').hidden = false
  $('queue-month').value = /^\d{4}-(0[1-9]|1[0-2])$/.test(requested.get('month') || '') ? requested.get('month') : today().slice(0, 7)
  if (requested.get('action') === 'end') $('action').value = 'end'
  renderQueue()
  renderOptions()
  if (requestedId) $('contract').value = requestedId
  syncSelection()
  void loadAutomation()
}
init().catch(error => { $('status').textContent = error.message || 'Registrace se nepodařilo načíst.' })
