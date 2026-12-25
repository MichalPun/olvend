import { supabase } from './supabase.js'

const service = 'https://olvend-mail-service.onrender.com'
const referenceKey = 'olvend-isds-reference'

async function request(path, input) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Přihlaste se do OLVENDU.')
  const response = await fetch(service + path, {
    method: 'POST', headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const result = await response.json().catch(() => null)
  if (response.status === 403 && !result?.error) throw new Error('K této části datové schránky potřebujete oprávnění v OLVENDU.')
  if (!response.ok || !result) throw new Error(result?.error || 'Služba ISDS v OLVENDU zatím není dostupná.')
  return result
}

const call = (action, input = {}) => request('/payroll/isds/' + action, input)

export function regzecOutbox(action, input) {
  return request('/isds/outbox/regzec-' + action, input)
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
  if (mode === 'test') throw new Error('Brána je v testovacím režimu. Zkoušku spustíte v modulu Datová schránka.')
  openGateway(await call('begin', { xml: file.xml, fileName: file.name }))
}

const states = {
  login: 'Čeká na přihlášení do ISDS', confirming: 'Zpracovává se přihlášení',
  concept: 'Koncept čeká na potvrzení v ISDS', sending: 'Zjišťuje se výsledek',
  verified: 'Přihlášení do firemní datovky ověřeno',
  sent: 'Odesláno přes ISDS', declined: 'Odmítnuto uživatelem', failed: 'Koncept se nepodařilo vytvořit',
  unconfirmed: 'Výsledek odeslání nepotvrzen',
}

export function initializeDatabox(host) {
  return initializeIsdsPanel(host, true)
}

export function initializePayrollIsds(host) {
  return initializeIsdsPanel(host, false)
}

async function initializeIsdsPanel(host, allowTestTools) {
  const params = new URLSearchParams(location.search)
  const sessionId = params.get('sessionId')
  const reference = params.get('appToken')
  const gatewayError = params.get('isds') === 'error'
  if (sessionId || reference || gatewayError) history.replaceState(null, '', location.pathname)
  const status = host.querySelector('output')
  const entries = host.querySelector('ul')
  const emptyHistory = host.querySelector('[data-isds-history-empty]')
  const testTools = host.querySelector('[data-isds-test-tools]')
  const test = host.querySelector('[data-isds-test]')
  const mobile = host.querySelector('[data-isds-mobile]')
  const mobileSend = host.querySelector('[data-isds-mobile-send]')
  let mobileReference
  let mobileTestAvailable = false
  let gatewayTestAvailable = false

  async function followMobile(reference) {
    mobile.disabled = true
    mobileSend.hidden = true
    try {
      mobileReference = reference || (await call('mobile-begin')).reference
      status.textContent = 'Na telefonu potvrďte přihlášení do testovací schránky.'
      if (testTools) testTools.open = true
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
          status.textContent = 'Přihlášení nebylo potvrzeno.'
          return
        }
      }
      status.textContent = 'Čas pro potvrzení přihlášení vypršel.'
    } catch (error) {
      status.textContent = error.message
    } finally {
      mobile.disabled = !mobileSend.hidden
    }
  }
  if (allowTestTools) {
    mobile.onclick = () => followMobile(null)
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
    test.onclick = async () => {
      test.disabled = true
      try { openGateway(await call('begin')) } catch (error) { status.textContent = error.message }
      finally { test.disabled = false }
    }
  }

  async function renderHistory() {
    const historyRecords = await call('history')
    const records = historyRecords.filter(record =>
      (record.transport === 'gateway' && (record.mode === 'production' || gatewayTestAvailable)) ||
      (record.transport === 'mobile-test' && mobileTestAvailable))
    if (emptyHistory) emptyHistory.hidden = records.length > 0
    const timestamp = new Intl.DateTimeFormat('cs-CZ', { dateStyle: 'short', timeStyle: 'short' })
    entries.replaceChildren(...records.map(record => {
      const item = document.createElement('li')
      const mobileTest = record.transport === 'mobile-test'
      let state = states[record.state] || 'Neznámý stav'
      if (mobileTest && record.state === 'failed') state = 'Přihlášení se nepodařilo'
      if (mobileTest && record.state === 'concept') state = 'Přihlášeno Mobilním klíčem'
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
      } else if (mobileTest && Date.parse(record.expiresAt) > Date.now() && ['login', 'concept'].includes(record.state)) {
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
  try {
    if (allowTestTools) {
      const configuration = await call('status').catch(() => null)
      mobileTestAvailable = configuration?.mobileTestAvailable === true
      gatewayTestAvailable = configuration?.mode === 'test' && configuration.available
      test.hidden = !gatewayTestAvailable
      mobile.hidden = !mobileTestAvailable
      testTools.hidden = !mobileTestAvailable && !gatewayTestAvailable
    }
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
