import { createPrivateKey, randomInt, X509Certificate } from 'node:crypto'
import { request } from 'node:https'

const authNs = 'http://agw-as.cz/ats-ws/v1'
const conceptNs = 'http://isds.czechpoint.cz/v20/koncept'
const csszRecipient = '5ffu6xk'
const target = /^[a-z0-9]{7}$/
const appTokenPattern = /^\d{20}$/
const sessionPattern = /^\d{2}-[0-9a-f]{32}$/i
const filePattern = /^(?:REGZEC|JMHZ)[_0-9A-Za-z-]*\.xml$/
const escapeXml = value => String(value).replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char])
const node = (name, value) => value == null ? `<${name} xsi:nil="true"/>` : `<${name}>${escapeXml(value)}</${name}>`
const getText = (message, name) => message.match(new RegExp(`<(?:[\\w.-]+:)?${name}(?: [^<>]*)?>([^<>]+)</(?:[\\w.-]+:)?${name}>`))?.[1]?.trim()
const attr = (source, name) => source.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`))?.[1]
const wsError = (message, status = 400) => Object.assign(new Error(message), { status })

export function validGatewayCertificate(cert, key, now = Date.now()) {
  try {
    const certificate = new X509Certificate(cert)
    const purposes = certificate.keyUsage
    return !certificate.ca && Date.parse(certificate.validFrom) <= now && now < Date.parse(certificate.validTo) &&
      (!purposes?.length || purposes.includes('1.3.6.1.5.5.7.3.2') || purposes.includes('2.5.29.37.0')) &&
      certificate.checkPrivateKey(createPrivateKey(key))
  } catch {
    return false
  }
}

export function readGatewayConfig(env) {
  const mode = env.OLVEND_ISDS_MODE
  if (!['production', 'test'].includes(mode) || !/^\d+$/.test(env.OLVEND_ISDS_ATS_ID || '') ||
    !validGatewayCertificate(env.OLVEND_ISDS_CERT_PEM, env.OLVEND_ISDS_KEY_PEM)) return null
  const domain = mode === 'production' ? 'datovka.gov.cz' : 'datovka-test.gov.cz'
  const recipient = mode === 'production' ? csszRecipient : env.OLVEND_ISDS_TEST_RECIPIENT
  if (!target.test(recipient || '') || (mode === 'test' && recipient === csszRecipient)) return null
  if (mode === 'production' && !/^\d{10}$/.test(env.OLVEND_ISDS_CSSZ_PAYER || '')) return null
  return { mode, recipient, atsId: env.OLVEND_ISDS_ATS_ID, cert: env.OLVEND_ISDS_CERT_PEM, key: env.OLVEND_ISDS_KEY_PEM,
    payer: env.OLVEND_ISDS_CSSZ_PAYER, portal: `https://www.${domain}`, ws: `https://cert.${domain}/asws/` }
}

export function gatewayUrl(config, appToken, conceptId) {
  const url = new URL(conceptId ? '/as/koncept/view' : '/as/login', config.portal)
  url.searchParams.set(conceptId ? 'konceptId' : 'atsId', conceptId || config.atsId)
  url.searchParams.set('appToken', appToken)
  return url.href
}

export function confirmationSoap(sessionId) {
  return `<authConfirmationRequest xmlns="${authNs}">${node('sessionId', sessionId)}</authConfirmationRequest>`
}

export function payrollMessageXml({ recipient, subject, reference, fileName, xml }, concept = true) {
  const operation = concept ? 'SetConcept' : 'CreateMessage'
  const namespace = concept ? conceptNs : 'http://isds.czechpoint.cz/v20'
  const envelope = [
    node('dmSenderOrgUnit'), node('dmSenderOrgUnitNum'), node('dbIDRecipient', recipient),
    node('dmRecipientOrgUnit'), node('dmRecipientOrgUnitNum'), node('dmToHands'), node('dmAnnotation', subject),
    node('dmRecipientRefNumber'), node('dmSenderRefNumber', reference), node('dmRecipientIdent'), node('dmSenderIdent'),
    node('dmLegalTitleLaw'), node('dmLegalTitleYear'), node('dmLegalTitleSect'), node('dmLegalTitlePar'), node('dmLegalTitlePoint'),
    node('dmPersonalDelivery', false), node('dmAllowSubstDelivery', true),
  ].join('')
  return `<${operation} xmlns="${namespace}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dmEnvelope>${envelope}</dmEnvelope>` +
    `<dmFiles><dmFile dmMimeType="application/xml" dmFileMetaType="main" dmFileDescr="${escapeXml(fileName)}">` +
    `<dmEncodedContent>${Buffer.from(xml, 'utf8').toString('base64')}</dmEncodedContent></dmFile></dmFiles></${operation}>`
}

export function confirmationResult(response, token) {
  if (getText(response, 'status') !== 'OK') throw wsError('Přihlášení do ISDS nebylo potvrzeno.', 422)
  const attributes = Object.fromEntries([...response.matchAll(/<(?:[\w.-]+:)?attribute\s+([^<>]+)\/>/g)]
    .map(match => [attr(match[1], 'name'), attr(match[1], 'value')]))
  if (attributes.appToken !== token) throw wsError('Odpověď ISDS neodpovídá otevřenému podání.', 422)
  return attributes
}

function attachment(input, config) {
  if (config.mode === 'test') {
    return { fileName: 'OLVEND-test.xml', xml: '<?xml version="1.0" encoding="UTF-8"?><TestOLVEND>Test bez osobnich udaju</TestOLVEND>',
      subject: 'Test OLVEND – mzdové podání' }
  }
  const { xml, fileName } = input
  if (typeof xml !== 'string' || Buffer.byteLength(xml) > 10_000_000 ||
    /<!\s*(?:DOCTYPE|ENTITY)\b|\x00/i.test(xml) || !filePattern.test(fileName || '')) {
    throw wsError('Zvolte ověřené XML ČSSZ.')
  }
  const root = xml.replace(/^\s*<\?xml[^?]*\?>\s*/i, '').match(/^\s*<([\w:]+)\s+([^<>]+)>/)
  const ns = root && attr(root[2], root[1].includes(':') ? `xmlns:${root[1].split(':')[0]}` : 'xmlns')
  const name = root?.[1].split(':').at(-1)
  if (name === 'REGZEC' && ['http://schemas.cssz.cz/REGZEC/2025', 'http://schemas.cssz.cz/REGZEC/2027'].includes(ns)) {
    const payers = [...xml.matchAll(/<(?:[\w.-]+:)?comp\s+([^<>]+)>/g)].map(match => attr(match[1], 'vs'))
    if (payers.length && payers.every(payer => payer === config.payer)) return { fileName, xml, subject: 'REGZEC – registrace zaměstnance' }
  }
  if (name === 'jmhz' && ['http://schemas.cssz.cz/JMHZ/podani/1.0', 'http://schemas.cssz.cz/JMHZ/podani/2027'].includes(ns) &&
    getText(xml, 'variabilniSymbol') === config.payer) return { fileName, xml, subject: 'JMHZ – měsíční hlášení zaměstnavatele' }
  throw wsError('XML neodpovídá podání ČSSZ pro nastaveného zaměstnavatele.')
}

function soap(config, endpoint, content, action = '', password) {
  const payload = `<?xml version="1.0" encoding="UTF-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${content}</soap:Body></soap:Envelope>`
  return new Promise((resolve, reject) => {
    const req = request(new URL(endpoint, config.ws), {
      method: 'POST', cert: config.cert, key: config.key, minVersion: 'TLSv1.2',
      auth: password ? `ExtWS:${password}` : undefined,
      headers: { 'Content-Type': 'text/xml; charset=utf-8', 'Content-Length': Buffer.byteLength(payload), SOAPAction: `"${action}"` },
    }, res => {
      if (res.statusCode !== 200) {
        res.resume()
        reject(wsError('ISDS odmítlo technický požadavek.', 502))
        return
      }
      let response = ''
      res.setEncoding('utf8').on('data', chunk => {
        response += chunk
        if (response.length > 200_000) res.destroy(new Error('Invalid ISDS response.'))
      }).on('end', () => resolve(response)).on('error', () => reject(wsError('Odpověď ISDS se nepodařilo načíst.', 502)))
    })
    req.setTimeout(15000, () => req.destroy())
    req.on('error', () => reject(wsError('Spojení s ISDS se nepodařilo ověřit.', 502)))
    req.end(payload)
  })
}

export function createPayrollGateway({ store, encrypt, decrypt, config, exchange = soap }) {
  const view = entry => ({
    state: entry.state, messageId: entry.message_id, reference: entry.token, mode: entry.mode, createdAt: entry.created_at, expiresAt: entry.expires_at, transport: entry.transport,
    ...(['login', 'concept'].includes(entry.state) && entry.transport === 'gateway' && config?.mode === entry.mode && Date.parse(entry.expires_at) > Date.now()
      ? { url: gatewayUrl(config, entry.token, entry.concept_id) } : {}),
  })
  return async ({ employee, action, input }) => {
    if (action === 'status') return { available: Boolean(config), mode: config?.mode || null }
    if (action === 'history') return (await store.history(employee)).map(view)
    if (!config) throw wsError('Odesílací brána ISDS zatím není připojená.', 503)
    if (action === 'begin') {
      const file = attachment(input, config)
      const token = Array.from({ length: 5 }, () => String(randomInt(10000)).padStart(4, '0')).join('')
      await store.create({ token, employee_id: employee, mode: config.mode, transport: 'gateway', state: 'login',
        expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
        payload: encrypt(JSON.stringify(file)),
      })
      return { reference: token, mode: config.mode, url: gatewayUrl(config, token) }
    }
    const { reference, sessionId } = input
    if (action !== 'resume' || !appTokenPattern.test(reference || '') || !sessionPattern.test(sessionId || '')) {
      throw wsError('Návratový odkaz ISDS je neplatný.')
    }
    const entry = await store.find(reference, employee)
    if (!entry || entry.transport !== 'gateway' || entry.mode !== config.mode) throw wsError('Podání nebylo nalezeno.', 404)
    if (['sent', 'declined', 'failed', 'unconfirmed'].includes(entry.state)) return view(entry)
    if (Date.parse(entry.expires_at) <= Date.now()) throw wsError('Platnost otevřeného podání vypršela.', 422)
    if (entry.state === 'concept' && entry.callback_id === sessionId) return view(entry)
    if (!['login', 'concept'].includes(entry.state) || !await store.claim(entry, sessionId)) {
      throw wsError('Návrat z ISDS se již zpracovává. Ověřte stav v historii podání.', 409)
    }

    try {
      const confirmation = await exchange(config, 'extIs2Endpoint', confirmationSoap(sessionId))
      const attributes = confirmationResult(confirmation, reference)
      if (entry.state === 'login') {
        if (!/^[\w-]{10,100}$/.test(attributes.timeLimitedId || '') || attributes.conceptDmId) {
          throw wsError('ISDS nevrátilo oprávnění k založení konceptu.', 422)
        }
        const file = JSON.parse(decrypt(entry.payload))
        const response = await exchange(config, 'konceptEndpoint', payrollMessageXml({
          ...file, recipient: config.recipient, reference: `OLVEND-${reference}`,
        }), 'SetConcept', attributes.timeLimitedId)
        const concept = getText(response, 'dmID')
        if (getText(response, 'dmStatusCode') !== '0000' || !/^[\w-]{1,120}$/.test(concept || '')) {
          throw wsError('ISDS nepřijalo koncept zprávy.', 422)
        }
        return view(await store.finish(entry, { state: 'concept', concept_id: concept, payload: null }))
      }
      const accepted = attributes.conceptStatusCode === '0000' && /^\d{1,22}$/.test(attributes.conceptDmId || '')
      return view(await store.finish(entry, { state: accepted ? 'sent' : attributes.conceptStatusCode === '2305' ? 'declined' : 'unconfirmed',
        message_id: accepted ? attributes.conceptDmId : null, payload: null }))
    } catch (error) {
      await store.finish(entry, { state: entry.state === 'concept' ? 'unconfirmed' : 'failed', payload: null })
      throw error
    }
  }
}
