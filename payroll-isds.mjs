import { supabase } from './supabase.js'

const api = 'https://olvend-mail-service.onrender.com/payroll/isds'
const referenceKey = 'olvend-isds-reference'

async function call(action, input = {}) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Přihlaste se do OLVENDU.')
  const response = await fetch(`${api}/${action}`, {
    method: 'POST', headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) throw new Error(result?.error || 'Služba ISDS v OLVENDU zatím není dostupná.')
  return result
}

function openGateway(result) {
  const url = new URL(result.url)
  const expected = result.mode === 'test' ? 'https://www.datovka-test.gov.cz' : 'https://www.datovka.gov.cz'
  if (url.origin !== expected || !['/as/login', '/as/koncept/view'].includes(url.pathname)) {
    throw new Error('Adresa Odesílací brány ISDS je neplatná.')
  }
  sessionStorage.setItem(referenceKey, result.reference)
  location.assign(url.href)
}

export async function beginPayrollIsds(file) {
  const { available, mode } = await call('status')
  if (!available) throw new Error('Odesílací brána ISDS zatím není propojená. Ověřené XML můžete stáhnout.')
  if (mode === 'test') throw new Error('Brána je v testovacím režimu. Zkoušku spustíte ze stránky Registrace ČSSZ.')
  openGateway(await call('begin', { xml: file.xml, fileName: file.name }))
}

const states = {
  login: 'Čeká na přihlášení do ISDS', confirming: 'Zpracovává se přihlášení',
  concept: 'Koncept čeká na potvrzení v ISDS', sending: 'Zjišťuje se výsledek',
  sent: 'Odesláno přes ISDS', declined: 'Odmítnuto uživatelem', failed: 'Koncept se nepodařilo vytvořit',
  unconfirmed: 'Výsledek odeslání nepotvrzen',
}

export async function initializePayrollIsds(host) {
  const params = new URLSearchParams(location.search)
  const sessionId = params.get('sessionId')
  const reference = params.get('appToken')
  const gatewayError = params.get('isds') === 'error'
  if (sessionId || reference || gatewayError) history.replaceState(null, '', location.pathname)
  const status = host.querySelector('output')
  const entries = host.querySelector('ul')
  const test = host.querySelector('[data-isds-test]')
  const mobile = host.querySelector('[data-isds-mobile]')
  const mobileSend = host.querySelector('[data-isds-mobile-send]')
  let mobileReference

  async function followMobile(reference) {
    mobile.disabled = true
    mobileSend.hidden = true
    try {
      mobileReference = reference || (await call('mobile-begin')).reference
      status.textContent = 'Na telefonu potvrďte přihlášení OLVEND – test mezd.'
      const deadline = Date.now() + 240000
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 2000))
        const result = await call('mobile-status', { reference: mobileReference })
        if (result.state === 'ready') {
          status.textContent = `Přihlášení potvrzeno. Zkušební zpráva půjde do testovací schránky ${result.recipient}.`
          mobileSend.hidden = false
          return
        }
        if (['declined', 'failed'].includes(result.state)) {
          status.textContent = 'Přihlášení nebylo potvrzeno. Zkušební zpráva nebyla odeslána.'
          return
        }
      }
      status.textContent = 'Čas pro potvrzení přihlášení vypršel.'
    } catch (error) {
      status.textContent = error.message
    } finally { mobile.disabled = !mobileSend.hidden }
  }
  mobile.onclick = () => followMobile()

  mobileSend.onclick = async () => {
    if (!mobileReference) return
    mobile.disabled = mobileSend.disabled = true
    try {
      const result = await call('mobile-send', { reference: mobileReference })
      status.textContent = result.messageId ? `Zkušební zpráva odeslána, ID ${result.messageId}.`
        : 'Výsledek zkoušky není potvrzený. Ověřte zprávu v testovací datové schránce.'
      await renderHistory()
    } catch (error) { status.textContent = error.message }
    finally {
      mobile.disabled = mobileSend.disabled = false
      mobileSend.hidden = true
    }
  }

  async function renderHistory() {
    const records = await call('history')
    const timestamp = new Intl.DateTimeFormat('cs-CZ', { dateStyle: 'short', timeStyle: 'short' })
    entries.replaceChildren(...records.map(record => {
      const item = document.createElement('li')
      const state = record.transport === 'mobile-test' && record.state === 'concept'
        ? 'Přihlášeno Mobilním klíčem' : states[record.state] || 'Neznámý stav'
      item.textContent = (record.createdAt ? timestamp.format(new Date(record.createdAt)) + ' · ' : '') +
        (record.mode === 'test' ? 'Test · ' : '') + state +
        (record.messageId ? ` · datová zpráva ${record.messageId}` : '')
      if (record.url) {
        const resume = document.createElement('button')
        resume.type = 'button'
        resume.className = 'switch'
        resume.textContent = record.state === 'login' ? 'Pokračovat k přihlášení' : 'Otevřít koncept'
        resume.onclick = () => openGateway(record)
        item.append(' ', resume)
      } else if (!mobile.hidden && record.transport === 'mobile-test' && ['login', 'concept'].includes(record.state)
          && Date.parse(record.expiresAt) > Date.now()) {
        const resume = document.createElement('button')
        resume.type = 'button'
        resume.className = 'switch'
        resume.textContent = 'Pokračovat ve zkoušce'
        resume.onclick = () => { if (!mobile.disabled) void followMobile(record.reference) }
        item.append(' ', resume)
      }
      return item
    }))
  }
  test.onclick = async () => {
    test.disabled = true
    try { openGateway(await call('begin')) } catch (error) { status.textContent = error.message }
    finally { test.disabled = false }
  }
  try {
    const configuration = await call('status')
    status.textContent = configuration.mobileTestAvailable
      ? 'Mobilní klíč je připravený pro zkušební zprávy bez mzdových údajů.'
      : configuration.available ? configuration.mode === 'test'
      ? 'Testovací brána posílá pouze zkušební XML bez mzdových údajů.'
      : 'Po kontrole XML pokračujete na přihlášení a potvrzení v datové schránce.'
      : 'Odesílací brána ISDS zatím není propojená.'
    test.hidden = configuration.mode !== 'test'
    mobile.hidden = !configuration.mobileTestAvailable
    if (gatewayError) {
      status.textContent = 'Datová schránka nepotvrdila dokončení akce. Ověřte výsledek v historii podání.'
    } else if (sessionId && reference) {
      if (sessionStorage.getItem(referenceKey) !== reference) throw new Error('Tento návrat nepatří k podání otevřenému v této kartě.')
      const result = await call('resume', { sessionId, reference })
      if (result.url) {
        openGateway(result)
        return
      }
      sessionStorage.removeItem(referenceKey)
      status.textContent = states[result.state] + (result.messageId ? ` · zpráva č. ${result.messageId}` : '')
    }
    await renderHistory()
  } catch (error) { status.textContent = error.message }
}
