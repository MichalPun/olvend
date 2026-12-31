import assert from 'node:assert/strict'
import { createOutboxFlow } from '../backend/mail-service/isds-outbox.mjs'
import { createInboxClient, createInboxFlow, readInboxSettings } from '../backend/mail-service/isds-inbox.mjs'

const ns = 'http://isds.czechpoint.cz/v20'
const sender = 'sender1'
const requests = []
let box = sender
let invalid = false
let sentCount = 0
let uncertain = false
let recipientOptions = 'DZ'

function soap(operation, content) {
  const boxStatus = ['GetOwnerInfoFromLogin', 'ISDSSearch3'].includes(operation) ? '<v:dbStatus><v:dbStatusCode>0000</v:dbStatusCode></v:dbStatus>'
    : '<v:dmStatus><v:dmStatusCode>0000</v:dmStatusCode></v:dmStatus>'
  return new Response(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:v="${ns}"><s:Body><v:${operation}Response>${content}${boxStatus}</v:${operation}Response></s:Body></s:Envelope>`)
}

const settings = readInboxSettings({
  OLVEND_ISDS_INBOX_USERNAME: 'test-user', OLVEND_ISDS_INBOX_PASSWORD: 'test-password', OLVEND_ISDS_INBOX_SENDER: sender,
})
assert.ok(settings)
assert.equal(readInboxSettings({ OLVEND_ISDS_INBOX_USERNAME: 'test-user' }), null)
const client = createInboxClient(settings, async (url, options) => {
  assert.equal(url.origin, 'https://ws1.datovka.gov.cz')
  assert.equal(options.redirect, 'manual')
  const { headers, body } = options
  requests.push(url.pathname)
  assert.equal(headers.Cookie, undefined)
  assert.equal(headers.Authorization, 'Basic ' + Buffer.from('test-user:test-password').toString('base64'))
  if (url.pathname === '/DS/DsManage') return soap('GetOwnerInfoFromLogin', `<v:dbOwnerInfo><v:dbID>${box}</v:dbID></v:dbOwnerInfo>`)
  if (body.includes('<ISDSSearch3 ')) {
    assert.equal(url.pathname, '/DS/df')
    assert.match(body, /<searchText>office1<\/searchText><searchType>DBID/)
    assert.match(body, /<page>0<\/page>/)
    return soap('ISDSSearch3', `<v:dbResults><v:dbResult><v:dbID>office1</v:dbID><v:dbName>Fiktivní úřad</v:dbName><v:dbSendOptions>${recipientOptions}</v:dbSendOptions></v:dbResult></v:dbResults>`)
  }
  if (body.includes('<CreateMessage ')) {
    assert.equal(url.pathname, '/DS/dz')
    sentCount++
    assert.match(body, /<dbIDRecipient>office1<\/dbIDRecipient>/)
    assert.match(body, /<dmAnnotation>Test &amp; kontrola<\/dmAnnotation>/)
    assert.match(body, /dmMimeType="text\/plain" dmFileMetaType="main" dmFileDescr="test.txt"/)
    if (uncertain) return new Response('upstream failure', { status: 503 })
    return soap('CreateMessage', '<v:dmID>120099</v:dmID>')
  }
  if (body.includes('<GetListOfSentMessages ')) {
    assert.equal(url.pathname, '/DS/dx')
    assert.match(body, /<dmSenderOrgUnitNum xsi:nil="true"\/>/)
    return soap('GetListOfSentMessages', '<v:dmRecords><v:dmRecord><v:dmID>120099</v:dmID><v:dmAnnotation>Test</v:dmAnnotation><v:dmRecipient>Fiktivní úřad</v:dmRecipient><v:dbIDRecipient>office1</v:dbIDRecipient></v:dmRecord></v:dmRecords>')
  }
  if (body.includes('<GetListOfReceivedMessages ')) {
    assert.equal(url.pathname, '/DS/dx')
    assert.match(body, /<dmOffset>1<\/dmOffset><dmLimit>50<\/dmLimit>/)
    if (invalid) return new Response('<!DOCTYPE x><x/>')
    return soap('GetListOfReceivedMessages', '<v:dmRecords><v:dmRecord><v:dmID>120034</v:dmID><v:dmAnnotation>Výzva &amp; příloha</v:dmAnnotation><v:dmSender>Úřad</v:dmSender><v:dbIDSender>sender0</v:dbIDSender><v:dmDeliveryTime>2026-12-01T10:00:00+01:00</v:dmDeliveryTime><v:dmAcceptanceTime>2026-12-02T10:00:00+01:00</v:dmAcceptanceTime></v:dmRecord></v:dmRecords>')
  }
  if (body.includes('<MessageDownload ')) {
    assert.equal(url.pathname, '/DS/dz')
    return soap('MessageDownload', '<v:dmReturnedMessage><v:dmDm><v:dmID>120034</v:dmID><v:dmFiles><v:dmFile dmFileDescr="test.pdf"><v:dmEncodedContent>YXNk</v:dmEncodedContent></v:dmFile></v:dmFiles></v:dmDm></v:dmReturnedMessage>')
  }
  if (body.includes('<GetSignedDeliveryInfo ')) {
    assert.equal(url.pathname, '/DS/dx')
    return soap('GetSignedDeliveryInfo', '<v:dmSignature>YWJjZA==</v:dmSignature>')
  }
  if (body.includes('<SignedSentMessageDownload ')) {
    assert.equal(url.pathname, '/DS/dz')
    return soap('SignedSentMessageDownload', '<v:dmSignature>YWJjZA==</v:dmSignature>')
  }
  assert.equal(url.pathname, '/DS/dz')
  assert.match(body, /<SignedMessageDownload .*><dmID>120034<\/dmID>/)
  return soap('SignedMessageDownload', '<v:dmSignature>YWJj</v:dmSignature>')
})

const flow = createInboxFlow(client)
const call = (action, input = {}) => flow({ action, input })
assert.deepEqual(await call('availability'), { available: true })
assert.equal(requests.length, 0)
await assert.rejects(call('list'), /doručení/)
assert.equal(requests.length, 0)
box = 'wrong01'
await assert.rejects(call('list', { confirmDelivery: true }), /neodpovídá/)
assert.deepEqual(requests, ['/DS/DsManage'])
box = sender
const inbox = await call('list', { confirmDelivery: true })
assert.equal(inbox.messages[0].subject, 'Výzva & příloha')
assert.equal(inbox.messages[0].accepted, '2026-12-02T10:00:00+01:00')
assert.equal(inbox.hasMore, false)
const selected = { id: '120034' }
assert.equal((await call('original', selected)).bytes.toString(), 'abc')
assert.equal((await call('receipt', selected)).fileName, 'dorucenka-120034.zfo')
assert.deepEqual((await call('attachments', selected)).files, [{ name: 'test.pdf', base64: 'YXNk', size: 3 }])
invalid = true
await assert.rejects(call('list', { confirmDelivery: true }), /nečitelnou/)
await assert.rejects(call('send', selected), /Neznámá akce/)
console.log('Přijaté zprávy: automatické přihlášení, ověření schránky, explicitní načtení, přílohy a soubory prošly se simulovaným ISDS.')

const sent = await call('sent')
assert.equal(sent.messages[0].recipient, 'Fiktivní úřad')
assert.equal((await call('original', { id: '120099', sent: true })).bytes.toString(), 'abcd')
const submissions = new Map()
const store = {
  async find(entry) { return submissions.get(entry.id) },
  async reserve(entry) {
    if (submissions.has(entry.id)) return false
    submissions.set(entry.id, { ...entry, state:'sending' })
    return true
  },
  async finish(entry, values) { Object.assign(submissions.get(entry.id), values) },
}
const compose = {
  employee: 'fixture', action: 'send',
  input: { recipient:'office1', subject:'Test & kontrola', confirmed:true, requestId:'aaaaaaaa-0000-4000-8000-000000000001',
    files:[{name:'test.txt', base64:'YQ=='}] },
}
const outbox = createOutboxFlow({client, enabled:true, store})
const disabled = createOutboxFlow({client, enabled:false, store})
await assert.rejects(disabled(compose), /není zapnuté/)
assert.equal((await disabled({ ...compose, action:'recipient' })).name, 'Fiktivní úřad')
await assert.rejects(outbox({ ...compose, input:{...compose.input, confirmed:false} }), /Potvrďte/)
await assert.rejects(outbox({ ...compose, input:{...compose.input, files:[{name:'test.exe', base64:'YQ=='}]} }), /nepodporujeme/)
recipientOptions = 'PDZ'
await assert.rejects(outbox(compose), /poplatek/)
recipientOptions = 'DZ'
assert.equal(sentCount, 0)
assert.deepEqual(await outbox(compose), {messageId:'120099'})
assert.deepEqual(await outbox(compose), {messageId:'120099'})
await assert.rejects(outbox({ ...compose, input:{...compose.input, subject:'Změněná zpráva'} }), /obsah zprávy změnil/)
assert.equal(sentCount, 1)
uncertain = true
const another = { ...compose, input:{ ...compose.input, requestId:'aaaaaaaa-0000-4000-8000-000000000002' } }
await assert.rejects(outbox(another), /Výsledek odeslání není potvrzený/)
await assert.rejects(outbox(another), /Výsledek odeslání není potvrzený/)
assert.equal(sentCount, 2)
console.log('Odeslané zprávy, ověření adresáta a odeslání po potvrzení prošly proti simulovanému ISDS.')
