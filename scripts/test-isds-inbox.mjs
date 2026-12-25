import assert from 'node:assert/strict'
import { createInboxClient, createInboxFlow, readInboxSettings } from '../backend/mail-service/isds-inbox.mjs'

const ns = 'http://isds.czechpoint.cz/v20'
const sender = 'sender1'
const requests = []
let box = sender
let invalid = false

function soap(operation, content) {
  const boxStatus = operation === 'GetOwnerInfoFromLogin' ? '<v:dbStatus><v:dbStatusCode>0000</v:dbStatusCode></v:dbStatus>'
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
  assert.doesNotMatch(body, /CreateMessage/)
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
assert.deepEqual((await call('attachments', selected)).files, [{ name: 'test.pdf', base64: 'YXNk' }])
invalid = true
await assert.rejects(call('list', { confirmDelivery: true }), /nečitelnou/)
await assert.rejects(call('send', selected), /Neznámá akce/)
console.log('Přijaté zprávy: automatické přihlášení, ověření schránky, explicitní načtení, přílohy a soubory prošly se simulovaným ISDS.')
