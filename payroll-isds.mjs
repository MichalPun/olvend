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
  if (response.status === 403) throw new Error('K této části datové schránky potřebujete oprávnění v OLVENDU.')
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

async function initializeIsdsPanel(host, showConnection) {
  const params = new URLSearchParams(location.search)
  const sessionId = params.get('sessionId')
  const reference = params.get('appToken')
  const gatewayError = params.get('isds') === 'error'
  if (sessionId || reference || gatewayError) history.replaceState(null, '', location.pathname)
  const status = host.querySelector('output')
  const entries = host.querySelector('ul')
  const emptyHistory = host.querySelector('[data-isds-history-empty]')
  const test = host.querySelector('[data-isds-test]')
  const mobile = host.querySelector('[data-isds-mobile]')
  const mobileSend = host.querySelector('[data-isds-mobile-send]')
  let mobileReference
  let mobileCheckAvailable = false
  let mobileTestAvailable = false

  async function followMobile(reference, verifyOnly) {
    const prefix = verifyOnly ? 'mobile-check' : 'mobile'
    mobile.disabled = true
    mobileSend.hidden = true
    try {
      mobileReference = reference || (await call(`${prefix}-begin`)).reference
      status.textContent = verifyOnly
        ? 'Na telefonu potvrďte přihlášení OLVEND – ověření datovky.'
        : 'Na telefonu potvrďte přihlášení OLVEND – test mezd.'
      const deadline = Date.now() + 240000
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 2000))
        const result = await call(`${prefix}-status`, { reference: mobileReference })
        if (result.state === 'verified') {
          status.textContent = `Přihlášení do firemní datovky ${result.mailboxId} ověřeno.`
          await renderHistory()
          return
        }
        if (!verifyOnly && result.state === 'ready') {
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
  if (showConnection) {
    mobile.onclick = () => followMobile(null, mobileCheckAvailable)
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
    const records = showConnection ? historyRecords : historyRecords.filter(record => record.transport === 'gateway' && record.mode === 'production')
    if (emptyHistory) emptyHistory.hidden = records.length > 0
    const timestamp = new Intl.DateTimeFormat('cs-CZ', { dateStyle: 'short', timeStyle: 'short' })
    entries.replaceChildren(...records.map(record => {
      const item = document.createElement('li')
      const mobileCheck = record.transport === 'mobile-check'
      const mobileTest = record.transport === 'mobile-test'
      let state = states[record.state] || 'Neznámý stav'
      if ((mobileCheck || mobileTest) && record.state === 'failed') state = 'Přihlášení se nepodařilo'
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
      } else if (showConnection && Date.parse(record.expiresAt) > Date.now() &&
        ((mobileCheck && mobileCheckAvailable && record.state === 'login') ||
          (mobileTest && mobileTestAvailable && ['login', 'concept'].includes(record.state)))) {
        const resume = document.createElement('button')
        resume.type = 'button'
        resume.className = 'switch'
        resume.textContent = 'Pokračovat ve zkoušce'
        resume.onclick = () => { if (!mobile.disabled) void followMobile(record.reference, mobileCheck) }
        item.append(' ', resume)
      }
      return item
    }))
  }
  try {
    if (showConnection) {
      const configuration = await call('status')
      mobileCheckAvailable = configuration.mobileCheckAvailable === true
      mobileTestAvailable = configuration.mobileTestAvailable === true
      status.textContent = mobileCheckAvailable
        ? 'Připraveno k ověření přihlášení do firemní datovky přes Mobilní klíč.'
        : mobileTestAvailable ? 'Mobilní klíč je připravený pro zkušební zprávy bez mzdových údajů.'
        : configuration.available ? configuration.mode === 'test'
        ? 'Testovací brána posílá pouze zkušební XML bez mzdových údajů.'
        : 'Odesílací brána je připravená pro podání z OLVENDU.'
        : 'Připojení datové schránky zatím není nastavené.'
      test.hidden = configuration.mode !== 'test'
      mobile.hidden = !mobileCheckAvailable && !mobileTestAvailable
      if (!mobileCheckAvailable) mobile.textContent = 'Přihlásit se Mobilním klíčem'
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
