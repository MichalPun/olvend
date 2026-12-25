import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPayrollGateway, readGatewayConfig, validGatewayCertificate } from '../backend/mail-service/isds-payroll.mjs'

const testDirectory = process.argv[2]

function makeCertificates(directory) {
  function openssl(...args) {
    execFileSync('openssl', args, { cwd: directory, stdio: 'pipe' })
  }
  writeFileSync(join(directory, 'ca.cnf'), [
    '[req]', 'distinguished_name=subject', 'prompt=no', 'x509_extensions=ca',
    '[subject]', 'CN=OLVEND local ISDS test CA',
    '[ca]', 'basicConstraints=critical,CA:TRUE', 'keyUsage=critical,keyCertSign,cRLSign',
  ].join('\n'))
  openssl('req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-config', 'ca.cnf', '-keyout', 'ca-key.pem', '-out', 'ca.pem')
  for (const [name, usage] of [['server', 'serverAuth'], ['client', 'clientAuth']]) {
    openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=OLVEND local ${name}`,
      '-keyout', `${name}-key.pem`, '-out', `${name}.csr`)
    writeFileSync(join(directory, `${name}.ext`),
      `basicConstraints=critical,CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=${usage}\nsubjectAltName=IP:127.0.0.1\n`)
    openssl('x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca-key.pem',
      '-CAcreateserial', '-days', '1', '-extfile', `${name}.ext`, '-out', `${name}.pem`)
  }
}

if (!testDirectory) {
  const directory = mkdtempSync(join(tmpdir(), 'olvend-isds-mtls-'))
  process.umask(0o077)
  try {
    makeCertificates(directory)
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), directory], {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: join(directory, 'ca.pem') },
      stdio: 'inherit',
    })
    if (child.error) throw child.error
    process.exitCode = child.status ?? 1
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
} else {
  await runTest()
}

async function runTest() {
  const pem = name => readFileSync(join(testDirectory, name + '.pem'), 'utf8')
  const env = {
    OLVEND_ISDS_MODE: 'test',
    OLVEND_ISDS_ATS_ID: '123',
    OLVEND_ISDS_TEST_RECIPIENT: '1test23',
    OLVEND_ISDS_CERT_PEM: pem('client'),
    OLVEND_ISDS_KEY_PEM: pem('client-key'),
  }
  const config = readGatewayConfig(env)
  assert.ok(config)
  assert.equal(config.portal, 'https://www.datovka-test.gov.cz')
  assert.equal(config.ws, 'https://cert.datovka-test.gov.cz/asws/')
  assert.equal(readGatewayConfig({ ...env, OLVEND_ISDS_TEST_RECIPIENT: '5ffu6xk' }), null)
  assert.equal(readGatewayConfig({ ...env, OLVEND_ISDS_KEY_PEM: pem('server-key') }), null)
  assert.equal(readGatewayConfig({ ...env, OLVEND_ISDS_CERT_PEM: pem('server'), OLVEND_ISDS_KEY_PEM: pem('server-key') }), null)
  assert.equal(validGatewayCertificate(pem('client'), pem('client-key'), Date.now() + 172800000), false)

  const sessions = new Map()
  const records = new Map()
  const observed = []
  const store = {
    async create(row) { records.set(row.token, { ...row }) },
    async history(employee) { return [...records.values()].filter(row => row.employee_id === employee) },
    async find(reference, employee) {
      const row = records.get(reference)
      return row?.employee_id === employee ? { ...row } : null
    },
    async claim(row, sessionId) {
      const entry = records.get(row.token)
      if (row.state !== entry.state) return false
      Object.assign(entry, { callback_id: sessionId, state: row.state === 'login' ? 'confirming' : 'sending' })
      return true
    },
    async finish(row, changes) { return { ...Object.assign(records.get(row.token), changes) } },
  }
  let serverError
  const server = createServer({
    cert: pem('server'), key: pem('server-key'), ca: pem('ca'),
    requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.2',
  }, async (req, res) => {
    try {
      assert.equal(req.socket.authorized, true)
      assert.equal(req.socket.getPeerCertificate().subject.CN, 'OLVEND local client')
      assert.equal(req.method, 'POST')
      let body = ''
      for await (const chunk of req) body += chunk
      assert.match(body, /<soap:Envelope xmlns:soap="http:\/\/schemas.xmlsoap.org\/soap\/envelope\/">/)
      observed.push(req.url)
      let response
      if (req.url === '/asws/extIs2Endpoint') {
        assert.equal(req.headers.soapaction, '""')
        assert.match(body, /<authConfirmationRequest xmlns="http:\/\/agw-as.cz\/ats-ws\/v1">/)
        const id = body.match(/<sessionId>([^<]+)<\/sessionId>/)?.[1]
        const data = sessions.get(id)
        assert.ok(data)
        sessions.delete(id)
        const attrs = Object.entries(data).map(([name, value]) => `<m:attribute name="${name}" value="${value}"/>`)
        response = `<m:authConfirmationResponse xmlns:m="http://agw-as.cz/ats-ws/v1"><m:status>OK</m:status><m:attributes>${attrs.join('')}</m:attributes></m:authConfirmationResponse>`
      } else {
        assert.equal(req.url, '/asws/konceptEndpoint')
        assert.equal(req.headers.soapaction, '"SetConcept"')
        assert.equal(Buffer.from(req.headers.authorization.slice(6), 'base64').toString('utf8'), 'ExtWS:T01-local-fixture')
        assert.match(body, /<SetConcept xmlns="http:\/\/isds.czechpoint.cz\/v20\/koncept"/)
        assert.match(body, /<dbIDRecipient>1test23<\/dbIDRecipient>/)
        assert.match(body, /dmFileDescr="OLVEND-test\.xml"/)
        const encoded = body.match(/<dmEncodedContent>([^<]+)<\/dmEncodedContent>/)?.[1]
        assert.equal(Buffer.from(encoded, 'base64').toString('utf8'),
          '<?xml version="1.0" encoding="UTF-8"?><TestOLVEND>Test bez osobnich udaju</TestOLVEND>')
        response = '<SetConceptResponse xmlns="http://isds.czechpoint.cz/v20/koncept"><dmID>concept-123</dmID><dmStatus><dmStatusCode>0000</dmStatusCode><dmStatusMessage>OK</dmStatusMessage></dmStatus></SetConceptResponse>'
      }
      res.setHeader('Content-Type', 'text/xml; charset=utf-8')
      res.end(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>${response}</s:Body></s:Envelope>`)
    } catch (error) {
      serverError = error
      res.writeHead(500).end()
    }
  })

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const ws = `https://127.0.0.1:${server.address().port}/asws/`
    await assert.rejects(new Promise((resolve, reject) => {
      const req = request(new URL('extIs2Endpoint', ws), { method: 'POST' }, resolve)
      req.on('error', reject).end()
    }), /certificate required|handshake failure/i)

    // The test changes the destination only in memory. The production resolver always uses ISDS.
    const service = createPayrollGateway({ store, config: { ...config, ws }, encrypt: value => value, decrypt: value => value })
    for (const [initial, final, code, messageId, state] of [
      ['a', 'b', '0000', '9123456', 'sent'],
      ['c', 'd', '2305', '', 'declined'],
    ]) {
      const employee = 'fictional-test-user'
      const begin = await service({ employee, action: 'begin', input: { fileName: 'REGZEC.xml', xml: '<DoNotForward/>' } })
      const login = new URL(begin.url)
      assert.equal(login.origin, config.portal)
      assert.equal(login.pathname, '/as/login')
      assert.equal(login.searchParams.get('atsId'), '123')
      const reference = login.searchParams.get('appToken')
      assert.equal(reference, begin.reference)
      const sessionId = '01-' + initial.repeat(32)
      sessions.set(sessionId, { appToken: reference, timeLimitedId: 'T01-local-fixture' })
      const resume = { employee, action: 'resume', input: { reference, sessionId } }
      const concept = await service(resume)
      assert.equal(concept.state, 'concept')
      assert.equal(new URL(concept.url).pathname, '/as/koncept/view')
      assert.equal(new URL(concept.url).searchParams.get('konceptId'), 'concept-123')
      assert.equal(records.get(reference).payload, null)
      const beforeReplay = observed.length
      assert.equal((await service(resume)).state, 'concept')
      assert.equal(observed.length, beforeReplay)
      const finalId = '01-' + final.repeat(32)
      sessions.set(finalId, { appToken: reference, conceptStatusCode: code, conceptDmId: messageId })
      const result = await service({ ...resume, input: { reference, sessionId: finalId } })
      assert.equal(result.state, state)
      assert.equal(result.messageId, messageId || null)
    }
    assert.equal(observed.filter(path => path.endsWith('konceptEndpoint')).length, 2)
  } catch (error) {
    throw serverError || error
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
  console.log('ISDS: mTLS, přihlášení, předání fiktivní přílohy a návrat po potvrzení i zamítnutí ověřeny na lokálním serveru.')
}
