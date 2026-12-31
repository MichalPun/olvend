import assert from 'node:assert/strict'
import { filingSchemas, registrationSchemaBase } from '../payroll-jmhz-2027.mjs'
import { readFile } from 'node:fs/promises'
import {
  createRegzecAutomation, prepareAutomaticRegzec, validateAutomaticRegzec,
} from '../backend/mail-service/isds-regzec-automation.mjs'
import { createRegzecProtocolMatcher, readRegzecProtocol } from '../backend/mail-service/isds-regzec-protocol.mjs'

const today = '2026-12-31'
const effective = '2027-01-04'
const fields = {
  company:'Test s.r.o.', payer:'7721234567', office:'772', eventDate:effective, activity:'T',
  nkpz:'1221', workmode:'4', continuous:'N', lead:'N', workplace:'Brno', municipality:'Brno', municipalityCode:'582786',
}
const source = {
  job:{ action:'start', draft_updated_at:'same', verified_fields:fields, allow_send:true },
  contract:{ id:'contract', employment_kind:'dpp', current_version:true, record_state:'locked', status:'active',
    valid_from:'2027-01-01', signed_on:'2026-12-31', job_title:'Technik', cz_isco_code:'31199' },
  draft:{ updated_at:'same', fields },
  employee:{ name:'Anna', surname:'Testová' },
  profile:{ birth_date:'1985-01-21', data_verified_at:'2026-12-30', birth_surname:'Testová', national_id:'855121/1234',
    gender:'female', place_of_birth:'Brno', country_of_birth_code:'CZ', citizenship_code:'CZ', tax_residency_code:'CZ',
    street:'Testovací 123/4', city:'Brno', postal_code:'60200', country_code:'CZ', pension_recipient:false, health_insurer_code:'111' },
  documents:[{ lifecycle_state:'signed', signed_at:'2026-12-31', document_type:'dpp', effective_from:'2027-01-01' }],
  relatedContracts:[], earlierVersions:false, outbox:[], verifierActive:true,
}
const okay = prepareAutomaticRegzec(source, today)
assert.equal(okay.state, 'ready')
assert.match(okay.xml, /reducedAge="N"/)
await validateAutomaticRegzec(okay)
await assert.rejects(validateAutomaticRegzec({ ...okay, xml: okay.xml.replace('early="N"','early="bad"') }))
assert.equal(prepareAutomaticRegzec({ ...source, documents:[] }, today).state, 'waiting')
assert.equal(prepareAutomaticRegzec(source, '2026-12-26').state, 'waiting')
assert.equal(prepareAutomaticRegzec(source, effective).state, 'attention')
assert.equal(prepareAutomaticRegzec({ ...source, draft:{ ...source.draft, fields:{ ...fields, activity:'U' } } }, today).state, 'attention')
assert.equal(prepareAutomaticRegzec({ ...source, verifierActive:false }, today).state, 'attention')
assert.equal(prepareAutomaticRegzec({ ...source, outbox:[{ state:'sending' }] }, today).state, 'attention')
assert.equal(prepareAutomaticRegzec({ ...source, outbox:[{ state:'sent' }] }, today).state, 'sent')
assert.equal(prepareAutomaticRegzec({ ...source, outbox:[{ state:'rejected' }] }, today).state, 'attention')

const termination = {
  ...source, job:{ ...source.job, action:'end', verified_fields:{ ...fields, endType:'exempt' } },
  contract:{ ...source.contract, status:'ended', valid_to:effective, jmhz_employment_id:'12345' },
  profile:{ ...source.profile, cssz_oic:'1234567890' },
  draft:{ ...source.draft, fields:{ ...fields, endType:'exempt' } },
  documents:[{ lifecycle_state:'signed', signed_at:'2026-12-31', document_type:'termination', effective_to:effective }],
}
assert.equal(prepareAutomaticRegzec(termination, effective).state, 'waiting')
const preparedEnd = prepareAutomaticRegzec(termination,'2027-01-05')
assert.equal(preparedEnd.state, 'ready')
await validateAutomaticRegzec(preparedEnd)
assert.equal(prepareAutomaticRegzec(termination,'2027-01-13').state, 'attention')

let state
let submitted = 0
const store = {
  async pending() { return [source.job] },
  async load() { return source },
  async record(_, result) { state = result.state; return true },
}
const noSend = createRegzecAutomation({ store, mode:'preview', today:() => today, submit:() => submitted++ })
await noSend()
assert.equal(state, 'ready')
assert.equal(submitted, 0)
const oldPreview = createRegzecAutomation({
  store: { ...store, async pending() { return [{ ...source.job, allow_send:false }] } },
  mode:'live', today:() => today, submit:() => submitted++,
})
await oldPreview()
assert.equal(submitted, 0)
const testTransport = createRegzecAutomation({
  store, mode:'live', today:() => today,
  submit: async () => { submitted++; throw Error('unconfirmed') },
})
await Promise.all([testTransport(),testTransport()])
assert.equal(submitted, 1)
assert.equal(state, 'attention')
const rejectedBySchema = createRegzecAutomation({
  store, mode:'live', today:() => today, submit:() => submitted++,
  validate:async () => { throw Error('bad schema') },
})
await rejectedBySchema()
assert.equal(submitted, 1)
assert.equal(state, 'attention')

const protocolXml = `<?xml version="1.0"?>
<!-- Identifikátor podání (ISDS): 12345 -->
<GovTalkMessage xmlns="http://www.govtalk.gov.uk/CM/envelope"><Header><MessageDetails><Class>CSSZ_REGZEC</Class><Qualifier>response</Qualifier></MessageDetails></Header>
<Body><Message xmlns="http://www.cssz.cz/XMLSchema/envelope"><Body>
<ProcessingResult type="CSSZ_REGZEC" result="OK" count="1" countErr="0">
<Details><Item sqnr="" result="OK"/><Item sqnr="1" result="OK" identifier="8551211234;1234567890;12345"/></Details>
</ProcessingResult></Body></Message></Body></GovTalkMessage>`
assert.equal(readRegzecProtocol(protocolXml).status, 'accepted')
assert.equal(readRegzecProtocol(protocolXml.replace('countErr="0"','countErr="1"')).status, 'review')
assert.equal(readRegzecProtocol(protocolXml.replace('Identifikátor podání (ISDS):','Jiné číslo:')), null)
let matched = 0
const protocolStore = {
  async lookupSubmission(id) { return id === '12345' ? { state:'sent' } : null },
  async applyProtocol(job, status, messageId, ids) {
    assert.equal(status, 'accepted')
    assert.equal(ids.employmentId, '12345')
    matched++
    return true
  },
}
const match = createRegzecProtocolMatcher({ store: protocolStore, client:{ async attachments() {
  return [{ name:'test.xml', size:protocolXml.length, base64:Buffer.from(protocolXml).toString('base64') }]
} } })
await match([{ id:'12347', senderId:'forged1', subject:'REGZEC' }])
assert.equal(matched, 0)
const received = [{ id:'12347', senderId:'5ffu6xk', subject:'REGZEC' }]
await match(received)
await match(received)
assert.equal(matched, 1)

for (const kind of ['reg', 'reg2026']) {
  const { main, dependencies, namespace } = filingSchemas[kind]
  const schema = await readFile(new URL(`${kind}/${main}`, registrationSchemaBase), 'utf8')
  assert.ok(schema.includes(namespace))
  for (const dependency of dependencies) {
    assert.ok(schema.includes(dependency))
    await readFile(new URL(`${kind}/${dependency}`, registrationSchemaBase))
  }
}
console.log('Automatizace REGZEC prošla testy termínu, podpisu, XSD, duplicit, nejistého odeslání a párování protokolů.')
