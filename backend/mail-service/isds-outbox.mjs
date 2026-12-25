import { createHash } from 'node:crypto'

const error = (message, status = 400) => Object.assign(new Error(message), { status })
const mailboxId = /^[a-z0-9]{7}$/
const requestIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/
const maxBytes = 20_000_000
const formats = new Map(Object.entries({
  pdf: 'application/pdf', txt: 'text/plain', rtf: 'application/rtf', csv: 'text/csv',
  xml: 'application/xml', xsd: 'application/xml', json: 'application/json',
  isdoc: 'text/isdoc', isdocx: 'text/isdocx',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  tif: 'image/tiff', tiff: 'image/tiff',
  zip: 'application/zip', zfo: 'application/vnd.software602.filler.form-xml-zip',
  sce: 'application/vnd.etsi.asic-e+zip', scs: 'application/vnd.etsi.asic-s+zip',
  p7s: 'application/pkcs7-signature', p7m: 'application/pkcs7-mime',
}))

export const outboxFileExtensions = [...formats.keys()]

const invalidText = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/
const xml = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[char])

function readId(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!mailboxId.test(id)) throw error('Zadejte sedmimístné ID datové schránky.')
  return id
}

function compose(input) {
  const recipient = readId(input.recipient)
  const subject = typeof input.subject === 'string' ? input.subject.trim() : ''
  if (!subject || [...subject].length > 255 || invalidText.test(subject)) throw error('Zadejte předmět do 255 znaků.')
  if (!requestIdPattern.test(input.requestId || '') || input.confirmed !== true) throw error('Potvrďte odeslání zkontrolované zprávy.')
  if (!Array.isArray(input.files) || input.files.length < 1 || input.files.length > 100) {
    throw error('Zpráva musí obsahovat jednu až 100 písemností.')
  }
  let bytes = 0
  let containers = 0
  const files = input.files.map((file, index) => {
    const name = typeof file?.name === 'string' ? file.name.trim() : ''
    if (!name || [...name].length > 255 || invalidText.test(name) || /[\\/]/.test(name)) {
      throw error(`Písemnost ${index + 1} má neplatný název.`)
    }
    const ext = name.includes('.') ? name.split('.').at(-1).toLowerCase() : ''
    const type = formats.get(ext)
    if (!type) throw error(`Formát souboru ${name} zatím v tomto formuláři nepodporujeme.`)
    const content = file.base64
    if (typeof content !== 'string' || content.length % 4 !== 0 || !base64Pattern.test(content)) {
      throw error(`Soubor ${name} je prázdný nebo se nepodařilo načíst jeho obsah.`)
    }
    bytes += Buffer.byteLength(content, 'base64')
    if (bytes > maxBytes) throw error('Přílohy mohou mít dohromady nejvýše 20 MB.')
    if (['zip', 'sce', 'scs'].includes(ext) && ++containers > 10) throw error('Zpráva může mít nejvýše deset ZIP nebo ASiC příloh.')
    const kind = index === 0 ? 'main' : 'enclosure'
    return `<dmFile dmMimeType="${type}" dmFileMetaType="${kind}" dmFileDescr="${xml(name)}"><dmEncodedContent>${content}</dmEncodedContent></dmFile>`
  })
  const optional = [
    'dmSenderOrgUnit', 'dmSenderOrgUnitNum', 'dmRecipientOrgUnit', 'dmRecipientOrgUnitNum', 'dmToHands',
    'dmRecipientRefNumber', 'dmRecipientIdent', 'dmSenderIdent', 'dmLegalTitleLaw', 'dmLegalTitleYear', 'dmLegalTitleSect',
    'dmLegalTitlePar', 'dmLegalTitlePoint',
  ].map(name => `<${name} xsi:nil="true"/>`)
  const envelope = '<dmEnvelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + optional.slice(0, 2).join('') + `<dbIDRecipient>${recipient}</dbIDRecipient>`
    + optional.slice(2, 5).join('') + `<dmAnnotation>${xml(subject)}</dmAnnotation>`
    + optional[5] + `<dmSenderRefNumber>OLVEND-${input.requestId}</dmSenderRefNumber>`
    + optional.slice(6).join('') + '<dmPersonalDelivery>false</dmPersonalDelivery><dmAllowSubstDelivery>true</dmAllowSubstDelivery></dmEnvelope>'
  return { recipient, body: envelope + '<dmFiles>' + files.join('') + '</dmFiles>' }
}

const unknownDelivery = () => error(
  'Výsledek odeslání není potvrzený. Než zprávu pošlete znovu, ověřte ji ve složce Odeslané v ISDS.', 409,
)

export function createOutboxFlow({ client, enabled, store }) {
  return async ({ employee, action, input, filingKey, filingKeys }) => {
    if (!client) throw error('Účet ISDS zatím není nastavený.', 503)
    if (action === 'recipient') {
      const id = readId(input.recipient)
      await client.verifySender()
      return client.findRecipient(id)
    }
    if (action !== 'send') throw error('Neznámá akce datové schránky.', 404)
    if (!enabled) throw error('Odesílání z této schránky zatím není zapnuté.', 403)

    const message = compose(input)
    const intent = { id: input.requestId, employee_id: employee, recipient: message.recipient,
      ...(filingKey ? { filing_key: filingKey } : {}),
      fingerprint: createHash('sha256').update(message.body).digest('hex') }
    const previous = await store.find(intent)
    if (previous) {
      if (previous.fingerprint !== intent.fingerprint) throw error('Po kontrole se obsah zprávy změnil. Zkontrolujte ji znovu.', 409)
      if (previous.state === 'sent') return { messageId: previous.message_id }
      if (previous.state === 'rejected') throw error('ISDS tuto zprávu odmítlo. Před novým pokusem upravte podklady.', 422)
      throw unknownDelivery()
    }

    await client.verifySender()
    const recipient = await client.findRecipient(message.recipient)
    if (!['DZ', 'PDZ', 'ALL'].includes(recipient.options)) throw error('Do této schránky nyní nelze odeslat zprávu.', 409)
    if (recipient.options !== 'DZ' && input.acceptPaid !== true) {
      throw error('Potvrďte případný poplatek za poštovní datovou zprávu.')
    }
    if (!await store.reserve(intent, filingKeys)) throw unknownDelivery()

    let id
    try {
      id = await client.createMessage(message.body)
    } catch (cause) {
      if (cause.isdsCode) {
        await store.finish(intent, { state: 'rejected' }, filingKeys)
        throw error(`ISDS zprávu odmítlo (kód ${cause.isdsCode}).`, 422)
      }
      throw unknownDelivery()
    }
    try { await store.finish(intent, { state: 'sent', message_id: id }, filingKeys) } catch { throw unknownDelivery() }
    return { messageId: id }
  }
}
