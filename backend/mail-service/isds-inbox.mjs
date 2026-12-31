import { DOMParser, XMLSerializer } from '@xmldom/xmldom'

const portal = 'https://ws1.datovka.gov.cz'
const namespace = 'http://isds.czechpoint.cz/v20'
const soap = 'http://schemas.xmlsoap.org/soap/envelope/'
const pageSize = 50
const maxMessageResponse = 30 * 1024 * 1024
const messageId = /^\d{1,22}$/
const mailboxId = /^[a-z0-9]{7}$/
const error = (message, status = 400) => Object.assign(new Error(message), { status })
const child = (node, name, ns = namespace) => Array.from(node?.children || [])
  .find(element => element.localName === name && element.namespaceURI === ns)
const value = (node, name) => child(node, name)?.textContent.trim() || null

function binaryContent(node, name) {
  const encoded = child(node, name)?.textContent.replace(/\s/g, '')
  return encoded !== undefined && encoded.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(encoded) ? encoded : null
}

async function boundedText(response, maxBytes) {
  if (Number(response.headers.get('content-length')) > maxBytes || !response.body) {
    throw error('Odpověď je příliš velká. Zprávu lze stáhnout v portálu Datových schránek.', 502)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let bytes = 0
  let text = ''
  try {
    for (;;) {
      const { value: chunk, done } = await reader.read()
      if (done) return text + decoder.decode()
      bytes += chunk.byteLength
      if (bytes > maxBytes) {
        throw error('Odpověď je příliš velká. Zprávu lze stáhnout v portálu Datových schránek.', 502)
      }
      text += decoder.decode(chunk, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

function readResponse(xml, operation) {
  const malformed = () => error('ISDS vrátilo nečitelnou odpověď.', 502)
  if (/<!(DOCTYPE|ENTITY)\b/i.test(xml)) throw malformed()
  let document
  try {
    document = new DOMParser({ onError: () => { throw malformed() } }).parseFromString(xml, 'application/xml')
  } catch {
    throw malformed()
  }
  const root = document.documentElement
  if (root?.localName !== 'Envelope' || root.namespaceURI !== soap) throw malformed()
  const result = child(child(root, 'Body', soap), operation + 'Response')
  if (!result) throw malformed()
  const statusPrefix = ['GetOwnerInfoFromLogin', 'ISDSSearch3'].includes(operation) ? 'db' : 'dm'
  const code = value(child(result, statusPrefix + 'Status'), statusPrefix + 'StatusCode')
  if (code === '3006') throw error('ISDS stále zpracovává doručení. Stav ověřte v portálu nebo načtěte seznam znovu.', 503)
  if (code === '1222') throw error('Zpráva zatím není přístupná ke stažení.', 409)
  if (code !== '0000') {
    throw Object.assign(error('ISDS požadavek odmítlo. Zkontrolujte oprávnění a údaje v portálu Datových schránek.', 502), { isdsCode: code })
  }
  return result
}

export function readInboxSettings(env) {
  const username = env.OLVEND_ISDS_INBOX_USERNAME?.trim()
  const password = env.OLVEND_ISDS_INBOX_PASSWORD
  const sender = env.OLVEND_ISDS_INBOX_SENDER?.trim()
  if (!username || /[:\r\n]/.test(username) || !password || !mailboxId.test(sender || '')) return null
  return { username, password, sender }
}

export function createInboxClient(settings, exchange = fetch) {
  const authorization = 'Basic ' + Buffer.from(`${settings.username}:${settings.password}`, 'utf8').toString('base64')

  async function request(endpoint, operation, input, maxBytes) {
    const body = `<?xml version="1.0" encoding="UTF-8"?><soap:Envelope xmlns:soap="${soap}"><soap:Body><${operation} xmlns="${namespace}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${input}</${operation}></soap:Body></soap:Envelope>`
    const response = await exchange(new URL(endpoint, portal), {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(25000),
      headers: { Authorization: authorization, 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '""', 'User-Agent': 'OLVEND ISDS' },
      body,
    })
    if (response.status === 401) throw error('ISDS odmítlo přihlašovací údaje ke schránce.', 502)
    if (!response.ok) throw error('ISDS neodpovědělo. Výsledek můžete ověřit v portálu.', 502)
    return readResponse(await boundedText(response, maxBytes), operation)
  }

  return {
    async verifySender() {
      const result = await request('/DS/DsManage', 'GetOwnerInfoFromLogin', '<dbDummy/>', 1024 * 1024)
      if (value(child(result, 'dbOwnerInfo'), 'dbID') !== settings.sender) {
        throw error('Přihlášená schránka neodpovídá nastavenému ID firemní schránky.', 409)
      }
    },
    async findRecipient(id) {
      // ISDSSearch3 numbers the first page 0, even for an exact ID lookup.
      const result = await request('/DS/df', 'ISDSSearch3',
        `<searchText>${id}</searchText><searchType>DBID</searchType><searchScope>ALL</searchScope><page>0</page><pageSize>10</pageSize><highlighting>false</highlighting>`,
        1024 * 1024)
      const candidates = Array.from(child(result, 'dbResults')?.children || [])
        .filter(row => row.namespaceURI === namespace && row.localName === 'dbResult' && value(row, 'dbID') === id)
      if (candidates.length !== 1) throw error('ISDS nenašlo jednoznačnou schránku s tímto ID.', 404)
      const row = candidates[0]
      return { id, name: value(row, 'dbName'), address: value(row, 'dbAddress'), options: value(row, 'dbSendOptions') }
    },
    async createMessage(messageXml) {
      const result = await request('/DS/dz', 'CreateMessage', messageXml, 1024 * 1024)
      const id = value(result, 'dmID')
      if (typeof id !== 'string' || !messageId.test(id)) throw error('ISDS nepotvrdilo číslo zprávy.', 502)
      return id
    },
    async list(page, sent = false) {
      const offset = (page - 1) * pageSize + 1
      const orgUnit = sent ? 'dmSenderOrgUnitNum' : 'dmRecipientOrgUnitNum'
      const input = `<dmFromTime xsi:nil="true"/><dmToTime xsi:nil="true"/><${orgUnit} xsi:nil="true"/><dmStatusFilter>-1</dmStatusFilter>`
        + `<dmOffset>${offset}</dmOffset><dmLimit>${pageSize}</dmLimit>`
      const operation = sent ? 'GetListOfSentMessages' : 'GetListOfReceivedMessages'
      const result = await request('/DS/dx', operation, input, 1024 * 1024)
      const records = Array.from(child(result, 'dmRecords')?.children || [])
        .filter(row => row.namespaceURI === namespace && row.localName === 'dmRecord')
      const messages = records.map(row => ({
        id: value(row, 'dmID'),
        subject: value(row, 'dmAnnotation'),
        sender: value(row, 'dmSender'),
        senderId: value(row, 'dbIDSender'),
        recipient: value(row, 'dmRecipient'),
        recipientId: value(row, 'dbIDRecipient'),
        delivered: value(row, 'dmDeliveryTime'),
        accepted: value(row, 'dmAcceptanceTime'),
        state: value(row, 'dmMessageStatus'),
        large: ['true', '1'].includes(row.getAttribute('dmVODZ')),
      })).filter(message => messageId.test(message.id))
      return { messages, page, hasMore: records.length === pageSize }
    },
    async attachments(id) {
      const result = await request('/DS/dz', 'MessageDownload',
        `<dmID>${id}</dmID>`, maxMessageResponse)
      const message = child(child(result, 'dmReturnedMessage'), 'dmDm')
      if (value(message, 'dmID') !== id) throw error('ISDS vrátilo jinou než vybranou zprávu.', 502)
      const files = Array.from(child(message, 'dmFiles')?.children || [])
        .filter(file => file.namespaceURI === namespace && file.localName === 'dmFile')
      return files.map((file, index) => {
        const name = (file.getAttribute('dmFileDescr') || '').replace(/[\/\\\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '_').trim()
          || `priloha-${index + 1}`
        const xml = child(file, 'dmXMLContent')?.firstElementChild
        const base64 = xml ? Buffer.from(new XMLSerializer().serializeToString(xml)).toString('base64')
          : binaryContent(file, 'dmEncodedContent')
        if (base64 === null) throw error('ISDS vrátilo nečitelnou přílohu.', 502)
        return { name, base64, size: Buffer.byteLength(base64, 'base64') }
      })
    },
    async download(id, type, sent) {
      const receipt = type === 'receipt'
      const originalOperation = sent ? 'SignedSentMessageDownload' : 'SignedMessageDownload'
      const result = await request(receipt ? '/DS/dx' : '/DS/dz',
        receipt ? 'GetSignedDeliveryInfo' : originalOperation, `<dmID>${id}</dmID>`, maxMessageResponse)
      const signature = binaryContent(result, 'dmSignature')
      if (!signature) throw error('ISDS neposkytlo podepsaný soubor ZFO.', 502)
      return { bytes: Buffer.from(signature, 'base64'), fileName: `${receipt ? 'dorucenka' : 'zprava'}-${id}.zfo` }
    },
  }
}

export function createInboxFlow(client) {
  return async ({ action, input }) => {
    if (action === 'availability') return { available: Boolean(client) }
    if (!client) throw error('Přihlašovací údaje pro přijaté zprávy zatím nejsou nastavené.', 503)
    if (action === 'list' || action === 'sent') {
      if (action === 'list' && input.confirmDelivery !== true) throw error('Potvrďte načtení přijatých zpráv a jeho účinek na doručení.')
      const page = input.page ?? 1
      if (!Number.isSafeInteger(page) || page < 1 || page * pageSize > 2147483647) throw error('Neplatná stránka zpráv.')
      await client.verifySender()
      return await client.list(page, action === 'sent')
    }
    if (['attachments', 'original', 'receipt'].includes(action)) {
      if (typeof input.id !== 'string' || !messageId.test(input.id)) throw error('Vyberte platnou datovou zprávu.')
      await client.verifySender()
      if (action === 'attachments') return { files: await client.attachments(input.id) }
      return await client.download(input.id, action, input.sent === true)
    }
    throw error('Neznámá akce datové schránky.', 404)
  }
}
