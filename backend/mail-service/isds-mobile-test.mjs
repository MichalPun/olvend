import { randomInt } from 'node:crypto'
import { payrollMessageXml } from './isds-payroll.mjs'

const namespace = 'http://isds.czechpoint.cz/v20'
const senderOrRecipient = /^(?!5ffu6xk$)[a-z0-9]{7}$/
const referencePattern = /^\d{20}$/
const failingResult = (message, status = 400) => Object.assign(new Error(message), { status })
const tagText = (body, name) => body.match(new RegExp(`<(?:[\\w.-]+:)?${name}(?: [^<>]*)?>([^<>]+)</(?:[\\w.-]+:)?${name}>`))?.[1]?.trim()

export function readMobileTestSettings(env) {
  const username = env.OLVEND_ISDS_MOBILE_TEST_USERNAME
  const code = env.OLVEND_ISDS_MOBILE_TEST_CODE
  const sender = env.OLVEND_ISDS_MOBILE_TEST_SENDER
  const recipient = env.OLVEND_ISDS_MOBILE_TEST_RECIPIENT
  if (!username || !code || !senderOrRecipient.test(sender || '') ||
    !senderOrRecipient.test(recipient || '') || sender === recipient) return null
  return { username, code, sender, recipient }
}

export function readMobileCheckSettings(env) {
  const username = env.OLVEND_ISDS_MOBILE_CHECK_USERNAME
  const code = env.OLVEND_ISDS_MOBILE_CHECK_CODE
  const sender = env.OLVEND_ISDS_MOBILE_CHECK_SENDER
  if (!username || !code || !senderOrRecipient.test(sender || '')) return null
  return { username, code, sender, verifyOnly: true }
}

function cookie(response, ...names) {
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(';', 1)[0].trim()
    const separator = pair.indexOf('=')
    if (separator <= 0) continue
    const name = pair.slice(0, separator)
    const value = pair.slice(separator + 1)
    if (names.includes(name) && /^[^\s\x00-\x1f;,]+$/.test(value)) return pair
  }
  throw failingResult('ISDS neposkytlo přihlašovací relaci.', 502)
}

export function createMobileTestClient(settings, exchange = fetch) {
  const { verifyOnly } = settings
  const portal = verifyOnly ? 'https://www.datovka.gov.cz' : 'https://www.datovka-test.gov.cz'
  const ws = new URL(verifyOnly ? '/apps/DS/DsManage' : '/apps/DS/dz', portal)
  const login = new URL('/as/processLogin', portal)
  login.search = new URLSearchParams({ type: 'mep-ws', applicationName: verifyOnly ? 'OLVEND – ověření datovky' : 'OLVEND – test mezd', uri: ws.href }).toString()
  const auth = 'Basic ' + Buffer.from(`${settings.username}:${settings.code}`, 'utf8').toString('base64')

  async function call(url, options = {}) {
    return await exchange(url, {
      ...options, redirect: 'manual', signal: AbortSignal.timeout(12000),
      headers: { 'User-Agent': 'OLVEND ISDS', ...options.headers },
    })
  }

  async function logIn(pendingCookie) {
    const headers = { Authorization: auth }
    if (pendingCookie) headers.Cookie = pendingCookie
    const response = await call(login, { method: 'POST', headers })
    if (response.status === 401) throw failingResult('ISDS odmítlo přístupové údaje pro Mobilní klíč.', 422)
    if (response.status !== 302) throw failingResult('ISDS nepotvrdilo přihlášení Mobilním klíčem.', 502)
    // Production emits IPCZ-S-COOKIE. The protocol guide also names S-COOKIE.
    return pendingCookie
      ? cookie(response, 'IPCZ-X-COOKIE')
      : cookie(response, 'IPCZ-S-COOKIE', 'S-COOKIE')
  }

  async function soap(url, session, content) {
    const body = `<?xml version="1.0" encoding="UTF-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${content}</soap:Body></soap:Envelope>`
    const response = await call(url, {
      method: 'POST', headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '""', Cookie: session }, body,
    })
    if (response.status !== 200) throw failingResult('ISDS nepotvrdilo požadavek.', 502)
    return await response.text()
  }

  return {
    logIn,
    async state(pendingCookie) {
      const response = await call(new URL('/as/mepWsStateUpdate2', portal), { headers: { Cookie: pendingCookie } })
      if (response.status !== 200) throw failingResult('Stav potvrzení Mobilním klíčem se nepodařilo načíst.', 502)
      const { status } = await response.json()
      if (status === 2) return 'approved'
      if ([1, 11, 12, 13].includes(status)) return 'waiting'
      return 'declined'
    },
    async verifySender(session) {
      const result = await soap(new URL('/apps/DS/DsManage', portal), session, `<GetOwnerInfoFromLogin xmlns="${namespace}"><dbDummy/></GetOwnerInfoFromLogin>`)
      if (tagText(result, 'dbStatusCode') !== '0000' || tagText(result, 'dbID') !== settings.sender) {
        throw failingResult('Přihlášená schránka neodpovídá nastavenému ID firemní schránky.', 422)
      }
    },
    async send(session, reference) {
      if (verifyOnly) throw failingResult('Ověření přihlášení neodesílá zprávy.', 403)
      const xml = payrollMessageXml({
        recipient: settings.recipient, subject: 'OLVEND – zkouška Mobilního klíče',
        reference: `OLVEND-${reference}`, fileName: 'OLVEND-test.xml',
        xml: '<?xml version="1.0" encoding="UTF-8"?><TestOLVEND>Test bez osobnich udaju</TestOLVEND>',
      }, false)
      const result = await soap(ws, session, xml)
      const id = tagText(result, 'dmID')
      return tagText(result, 'dmStatusCode') === '0000' && /^\d{1,22}$/.test(id || '') ? id : null
    },
    async logout(session) {
      const url = new URL('/as/processLogout', portal)
      url.searchParams.set('uri', ws.href)
      const response = await call(url, { headers: { Cookie: session } })
      if (response.status >= 400) throw failingResult('ISDS nepotvrdilo odhlášení.', 502)
    },
  }
}

export function createMobileTestFlow({ settings, store, encrypt, decrypt, client = settings && createMobileTestClient(settings) }) {
  const verifyOnly = settings?.verifyOnly === true
  const prefix = verifyOnly ? 'mobile-check' : 'mobile'
  const transport = verifyOnly ? 'mobile-check' : 'mobile-test'
  const view = entry => ({ state: entry.state === 'concept' ? 'ready' : entry.state,
    reference: entry.token, messageId: entry.message_id,
    ...(verifyOnly ? { mailboxId: entry.state === 'verified' ? settings.sender : undefined } : { recipient: settings.recipient }) })
  const expireAt = (seconds) => new Date(Date.now() + seconds * 1000).toISOString()
  return async ({ employee, action, input }) => {
    if (!client) throw failingResult('Mobilní klíč pro tuto zkoušku zatím není nastavený.', 503)
    if (verifyOnly && ![`${prefix}-begin`, `${prefix}-status`].includes(action)) {
      throw failingResult('Ověření přihlášení neodesílá zprávy.', 403)
    }
    if (action === `${prefix}-begin`) {
      const token = Array.from({ length: 5 }, () => String(randomInt(10000)).padStart(4, '0')).join('')
      const entry = { token, employee_id: employee, mode: verifyOnly ? 'production' : 'test', transport,
        state: 'login', expires_at: expireAt(240), payload: null }
      await store.create(entry)
      try {
        const pending = await client.logIn()
        return view(await store.finish(entry, { payload: encrypt(pending) }))
      } catch (error) {
        await store.finish(entry, { state: 'failed' })
        throw error
      }
    }
    const reference = input.reference
    if (!referencePattern.test(reference || '')) throw failingResult('Vyberte platnou zkoušku Mobilního klíče.')
    const entry = await store.find(reference, employee)
    if (entry?.transport !== transport) throw failingResult('Zkouška Mobilního klíče nebyla nalezena.', 404)
    if (['verified', 'sent', 'declined', 'failed', 'unconfirmed'].includes(entry.state)) return view(entry)
    if (Date.parse(entry.expires_at) <= Date.now()) throw failingResult('Platnost ověření přihlášení vypršela.', 422)

    if (action === `${prefix}-status`) {
      if (entry.state !== 'login' || !entry.payload) return view(entry)
      const pending = decrypt(entry.payload)
      const status = await client.state(pending)
      if (status === 'waiting' || !await store.claim(entry, null)) return view(entry)
      let session
      try {
        if (status === 'declined') return view(await store.finish(entry, { state: 'declined', payload: null }))
        session = await client.logIn(pending)
        await client.verifySender(session)
        if (verifyOnly) {
          await client.logout(session)
          return view(await store.finish(entry, { state: 'verified', payload: null }))
        }
        return view(await store.finish(entry, { state: 'concept', payload: encrypt(session), expires_at: expireAt(300) }))
      } catch (error) {
        if (session) await client.logout(session).catch(() => {})
        await store.finish(entry, { state: 'failed', payload: null })
        throw error
      }
    }

    if (action !== 'mobile-send' || entry.state !== 'concept' || !await store.claim(entry, null)) {
      throw failingResult('Pokračujte po potvrzení přihlášení na telefonu. Probíhající odeslání nelze opakovat.', 409)
    }
    const session = decrypt(entry.payload)
    try {
      await client.verifySender(session)
      const id = await client.send(session, reference)
      return view(await store.finish(entry, { state: id ? 'sent' : 'unconfirmed', message_id: id, payload: null }))
    } catch (error) {
      await store.finish(entry, { state: 'unconfirmed', payload: null })
      throw error
    } finally {
      await client.logout(session).catch(() => {})
    }
  }
}
