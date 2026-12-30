import { supabase } from './supabase.js'

const byId = (id) => document.getElementById(id)
const status = byId('status')
const create = byId('create')
const list = byId('invitations')
const url = byId('url')
const date = new Intl.DateTimeFormat('cs-CZ', { dateStyle: 'medium' })

async function call(action, fields = {}) {
  const { data, error } = await supabase.functions.invoke('employee-hiring', { body: { action, ...fields } })
  if (!error) return data
  const details = await error.context?.json?.().catch(() => null)
  throw new Error(details?.error || 'Nástup se teď nepodařilo načíst. Zkuste to znovu.')
}

function add(parent, tag, text, classes = '') {
  const element = document.createElement(tag)
  element.textContent = text
  if (classes) element.className = classes
  parent.append(element)
  return element
}

function action(parent, label, name, row, fields = () => ({})) {
  const button = add(parent, 'button', label, 'btn')
  button.type = 'button'
  button.addEventListener('click', async () => {
    button.disabled = true
    try {
      await call(name, { id: row.id, ...fields() })
      await load()
      if (name === 'cancel') {
        url.value = ''
        byId('invite-link').hidden = true
      }
    } catch (error) {
      status.textContent = error.message
      button.disabled = false
    }
  })
}

function render(row) {
  const card = add(list, 'article', '')
  const expired = Date.parse(row.expires_at) <= Date.now()
  add(card, 'h2', row.submitted_at ? [row.first_name, row.last_name].join(' ') : 'Nepoužitá pozvánka')
  if (!row.submitted_at) {
    add(card, 'small', expired ? 'Platnost skončila.' : 'Čeká na vyplnění do ' + date.format(new Date(row.expires_at)))
    if (!expired) action(card, 'Zrušit odkaz', 'cancel', row)
    return
  }

  add(card, 'small', [
    row.activation_sent_at ? 'Aktivační e-mail odeslán' : 'Čeká na aktivační e-mail',
    row.first_login_at ? 'Přihlášení proběhlo' : 'Čeká na první přihlášení',
    row.has_terms ? 'Pracovní podmínky uložené' : 'Pracovní podmínky čekají na doplnění',
  ].join(' · '))
  const payrollStates = {
    draft: 'Mzdová karta rozepsaná',
    submitted: 'Mzdová karta ke kontrole',
    approved: 'Údaje převzaté do mzdové karty',
    rejected: 'Mzdová karta vrácená k doplnění',
  }
  if (row.profile_status && payrollStates[row.profile_status]) add(card, 'small', payrollStates[row.profile_status])
  if (row.delivery_error) add(card, 'small', row.delivery_error, 'feedback')
  const actions = add(card, 'div', '', 'hiring-actions')
  if (row.employee_id) {
    const link = add(actions, 'a', 'Otevřít pracovní podmínky', 'btn primary')
    const cardUrl = './payroll-cards.html?employee=' + encodeURIComponent(row.employee_id)
    link.href = cardUrl + '&onboarding=1'
    if (row.profile_status === 'submitted') {
      add(actions, 'a', 'Zkontrolovat údaje z mobilu', 'btn').href = cardUrl + '&review=mobile'
    }
  }
  if (row.delivery_error || !row.activation_sent_at || !row.manager_notice_sent_at ||
      (row.first_login_at && !row.profile_notice_sent_at)) {
    action(actions, 'Zopakovat odeslání', 'retry', row)
  }
  if (row.first_login_at && row.can_enable_access && !row.operational_access) {
    const controls = add(card, 'div', '', 'hiring-actions')
    const label = add(controls, 'label', 'Provozní role ')
    const role = add(label, 'select', '')
    for (const [value, name] of [['operator','Operátor'], ['technician','Technik'], ['sales','Obchod']]) {
      add(role, 'option', name).value = value
    }
    action(controls, 'Povolit provozní přístup', 'enable_access', row, () => ({ role: role.value }))
  }
}

async function load() {
  const data = await call('list')
  list.replaceChildren()
  data.invitations.forEach(render)
  status.textContent = data.invitations.length ? '' : 'Zatím nemáte žádnou pozvánku.'
  create.disabled = false
}

create.addEventListener('click', async () => {
  create.disabled = true
  try {
    const data = await call('create')
    url.value = data.url
    byId('invite-link').hidden = false
    await load()
    url.focus()
    url.select()
  } catch (error) {
    status.textContent = error.message
    create.disabled = false
  }
})
byId('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(url.value)
    status.textContent = 'Odkaz je zkopírovaný.'
  } catch {
    url.focus()
    url.select()
    status.textContent = 'Odkaz je označený ke zkopírování.'
  }
})

load().catch((error) => { status.textContent = error.message })
