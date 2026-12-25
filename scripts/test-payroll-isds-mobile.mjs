import assert from 'node:assert/strict'
import { createPayrollGateway } from '../backend/mail-service/isds-payroll.mjs'
import { createMobileTestClient, createMobileTestFlow, readMobileCheckSettings, readMobileTestSettings } from '../backend/mail-service/isds-mobile-test.mjs'

const env = {
  OLVEND_ISDS_MOBILE_TEST_USERNAME: 'fictional-test-user',
  OLVEND_ISDS_MOBILE_TEST_CODE: 'fictional-communication-code',
  OLVEND_ISDS_MOBILE_TEST_SENDER: 'sender1',
  OLVEND_ISDS_MOBILE_TEST_RECIPIENT: 'recip01',
}
const settings = readMobileTestSettings(env)
assert.ok(settings)
assert.equal(readMobileTestSettings({ ...env, OLVEND_ISDS_MOBILE_TEST_RECIPIENT: '5ffu6xk' }), null)
assert.equal(readMobileTestSettings({ ...env, OLVEND_ISDS_MOBILE_TEST_SENDER: 'recip01' }), null)

const records = new Map()
const requests = []
let mobileStatus = 11
let sender = settings.sender
const client = createMobileTestClient(settings, async (url, options) => {
  assert.equal(url.origin, 'https://www.datovka-test.gov.cz')
  assert.equal(options.redirect, 'manual')
  const { headers, method, body } = options
  requests.push(url.pathname)
  if (url.pathname === '/as/processLogin') {
    assert.equal(method, 'POST')
    assert.equal(url.searchParams.get('type'), 'mep-ws')
    assert.equal(url.searchParams.get('applicationName'), 'OLVEND – test mezd')
    assert.equal(url.searchParams.get('uri'), 'https://www.datovka-test.gov.cz/apps/DS/dz')
    const expected = 'Basic ' + Buffer.from(`${settings.username}:${settings.code}`).toString('base64')
    assert.equal(headers.Authorization, expected)
    return new Response(null, { status: 302, headers: {
      'set-cookie': headers.Cookie ? 'IPCZ-X-COOKIE=test-session; Secure' : 'S-COOKIE=test-pending; Secure',
    } })
  }
  if (url.pathname === '/as/mepWsStateUpdate2') {
    assert.equal(headers.Cookie, 'S-COOKIE=test-pending')
    assert.equal(headers.Authorization, undefined)
    return Response.json({ status: mobileStatus })
  }
  assert.equal(headers.Cookie, 'IPCZ-X-COOKIE=test-session')
  assert.equal(headers.Authorization, undefined)
  if (url.pathname === '/apps/DS/DsManage') {
    assert.match(body, /<GetOwnerInfoFromLogin xmlns="http:\/\/isds.czechpoint.cz\/v20"><dbDummy\/><\/GetOwnerInfoFromLogin>/)
    return new Response(`<GetOwnerInfoFromLoginResponse><dbOwnerInfo><dbID>${sender}</dbID></dbOwnerInfo><dbStatus><dbStatusCode>0000</dbStatusCode></dbStatus></GetOwnerInfoFromLoginResponse>`)
  }
  if (url.pathname === '/as/processLogout') return new Response(null, { status: 302 })
  assert.equal(url.pathname, '/apps/DS/dz')
  assert.match(body, /<CreateMessage xmlns="http:\/\/isds.czechpoint.cz\/v20"/)
  assert.match(body, /<dbIDRecipient>recip01<\/dbIDRecipient>/)
  const data = body.match(/<dmEncodedContent>([^<]+)<\/dmEncodedContent>/)?.[1]
  assert.match(Buffer.from(data, 'base64').toString('utf8'), /<TestOLVEND>Test bez osobnich udaju<\/TestOLVEND>/)
  assert.doesNotMatch(body, /5ffu6xk/)
  return new Response('<CreateMessageResponse><dmID>120034</dmID><dmStatus><dmStatusCode>0000</dmStatusCode></dmStatus></CreateMessageResponse>')
})

const store = {
  async create(row) { records.set(row.token, { ...row }) },
  async find(token, employee) {
    const row = records.get(token)
    return row?.employee_id === employee ? { ...row } : null
  },
  async claim(row) {
    const current = records.get(row.token)
    if (row.state !== current.state) return false
    current.state = row.state === 'login' ? 'confirming' : 'sending'
    return true
  },
  async finish(row, changes) { return { ...Object.assign(records.get(row.token), changes) } },
}
const flow = createMobileTestFlow({ settings, store, client, encrypt: value => `test:${value}`, decrypt: value => value.slice(5) })
const employee = 'internal-fixture'
const started = await flow({ employee, action: 'mobile-begin', input: { fileName: 'REGZEC.xml', xml: '<DoNotForward/>' } })
const input = { reference: started.reference }
assert.equal(started.state, 'login')
assert.equal(started.messageId, undefined)
assert.equal((await flow({ employee, action: 'mobile-status', input })).state, 'login')
await assert.rejects(flow({ employee, action: 'mobile-send', input }), /potvrzení přihlášení/)
await assert.rejects(flow({ employee: 'another-user', action: 'mobile-status', input }), /nebyla nalezena/)
mobileStatus = 2
assert.equal((await flow({ employee, action: 'mobile-status', input })).state, 'ready')
assert.ok(!requests.includes('/apps/DS/dz'))
const result = await flow({ employee, action: 'mobile-send', input })
assert.equal(result.state, 'sent')
assert.equal(result.messageId, '120034')
assert.equal(records.get(started.reference).payload, null)
assert.equal(requests.at(-1), '/as/processLogout')
await flow({ employee, action: 'mobile-send', input })
assert.equal(requests.filter(path => path === '/apps/DS/dz').length, 1)

mobileStatus = 3
const refused = await flow({ employee, action: 'mobile-begin', input: {} })
assert.equal((await flow({ employee, action: 'mobile-status', input: refused })).state, 'declined')
assert.ok(!records.get(refused.reference).payload)

mobileStatus = 2
sender = 'wrong01'
const wrong = await flow({ employee, action: 'mobile-begin', input: {} })
await assert.rejects(flow({ employee, action: 'mobile-status', input: wrong }), /schránka neodpovídá/)
assert.ok(!records.get(wrong.reference).payload)
assert.equal(requests.filter(path => path === '/apps/DS/dz').length, 1)
console.log('Mobilní klíč: potvrzení a odmítnutí přihlášení, ověření schránky, samostatné odeslání a odhlášení prošly proti simulovanému ISDS.')

const checkEnv = {
  OLVEND_ISDS_MOBILE_CHECK_USERNAME: 'fictional-company-user',
  OLVEND_ISDS_MOBILE_CHECK_CODE: 'fictional-company-code',
  OLVEND_ISDS_MOBILE_CHECK_SENDER: 'sender1',
}
const checkSettings = readMobileCheckSettings(checkEnv)
assert.ok(checkSettings?.verifyOnly)
assert.equal(readMobileCheckSettings({ ...checkEnv, OLVEND_ISDS_MOBILE_CHECK_CODE: '' }), null)
const checkRequests = []
let checkedSender = 'sender1'
const checkEndpoint = 'https://www.datovka.gov.cz/apps/DS/DsManage'
const checkClient = createMobileTestClient(checkSettings, async (url, options) => {
  assert.equal(url.origin, 'https://www.datovka.gov.cz')
  assert.equal(options.redirect, 'manual')
  checkRequests.push(url.pathname)
  if (url.pathname === '/as/processLogin') {
    assert.equal(url.searchParams.get('uri'), checkEndpoint)
    assert.equal(url.searchParams.get('applicationName'), 'OLVEND – ověření datovky')
    if (options.headers.Cookie) assert.equal(options.headers.Cookie, 'IPCZ-S-COOKIE=check-pending')
    return new Response(null, { status: 302, headers: {
      'set-cookie': options.headers.Cookie ? 'IPCZ-X-COOKIE=check-session' : 'IPCZ-S-COOKIE=check-pending',
    } })
  }
  assert.equal(options.headers.Authorization, undefined)
  if (url.pathname === '/as/mepWsStateUpdate2') {
    assert.equal(options.headers.Cookie, 'IPCZ-S-COOKIE=check-pending')
    return Response.json({ status: 2 })
  }
  assert.equal(options.headers.Cookie, 'IPCZ-X-COOKIE=check-session')
  if (url.pathname === '/as/processLogout') {
    assert.equal(url.searchParams.get('uri'), checkEndpoint)
    return new Response(null, { status: 302 })
  }
  assert.equal(url.href, checkEndpoint)
  assert.match(options.body, /<GetOwnerInfoFromLogin xmlns="http:\/\/isds.czechpoint.cz\/v20"><dbDummy\/><\/GetOwnerInfoFromLogin>/)
  assert.doesNotMatch(options.body, /CreateMessage|REGZEC/)
  return new Response(`<GetOwnerInfoFromLoginResponse><dbOwnerInfo><dbID>${checkedSender}</dbID></dbOwnerInfo><dbStatus><dbStatusCode>0000</dbStatusCode></dbStatus></GetOwnerInfoFromLoginResponse>`)
})
const checkFlow = createMobileTestFlow({
  settings: checkSettings, store, client: checkClient,
  encrypt: value => `test:${value}`, decrypt: value => value.slice(5),
})
const activeCheck = await checkFlow({ employee, action: 'mobile-check-begin', input: { xml: '<REGZEC/>' } })
await assert.rejects(checkFlow({ employee, action: 'mobile-check-send', input: activeCheck }), /neodesílá/)
await assert.rejects(checkClient.send('IPCZ-X-COOKIE=check-session', activeCheck.reference), /neodesílá/)
await assert.rejects(flow({ employee, action: 'mobile-status', input: activeCheck }), /nebyla nalezena/)
const productionGateway = createPayrollGateway({
  config: { mode: 'production' }, store: { ...store, history: () => [...records.values()] },
  exchange: () => assert.fail('Kontrolu přihlášení nelze převzít odesílací bránou.'),
})
const history = await productionGateway({ employee, action: 'history' })
assert.equal(history.find(row => row.reference === activeCheck.reference).url, undefined)
await assert.rejects(productionGateway({
  employee, action: 'resume', input: { reference: activeCheck.reference, sessionId: '01-012345678901234567890123456789ab' },
}), /nebylo nalezeno/)
const checked = await checkFlow({ employee, action: 'mobile-check-status', input: activeCheck })
assert.equal(checked.state, 'verified')
assert.equal(checked.mailboxId, checkSettings.sender)
assert.equal(checked.messageId, undefined)
assert.equal(checked.recipient, undefined)
assert.equal(records.get(activeCheck.reference).payload, null)
assert.deepEqual(checkRequests, ['/as/processLogin', '/as/mepWsStateUpdate2', '/as/processLogin', '/apps/DS/DsManage', '/as/processLogout'])
checkedSender = 'wrong01'
const wrongCheck = await checkFlow({ employee, action: 'mobile-check-begin', input: {} })
await assert.rejects(checkFlow({ employee, action: 'mobile-check-status', input: wrongCheck }), /schránka neodpovídá/)
assert.equal(records.get(wrongCheck.reference).state, 'failed')
assert.equal(records.get(wrongCheck.reference).payload, null)
assert.equal(checkRequests.at(-1), '/as/processLogout')
console.log('Ověření na produkční adrese ISDS volá jen přihlášení, ověření ID schránky a odhlášení. Test prošel se simulovaným ISDS.')
