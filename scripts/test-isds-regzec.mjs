import assert from 'node:assert/strict'
import { createOutboxFlow } from '../backend/mail-service/isds-outbox.mjs'
import { createRegzecOutbox } from '../backend/mail-service/isds-regzec.mjs'
import { registrationXml } from '../payroll-cssz-registration.mjs'

const contractId = 'c65c851d-0a76-4877-8cb7-c3505bc59902'
const secondContractId = '75aa40c9-8794-476f-b6a4-4d61f5295e60'
const thirdContractId = 'a4d77746-af4a-4a46-8513-39c994446fd4'
const employee = { name:'Zkušební', surname:'Jednatel' }
const profile = { birth_date:'1985-01-21', data_verified_at:'2026-01-01', birth_surname:'Jednatel', national_id:'850121/1234',
  gender:'male', place_of_birth:'Brno', country_of_birth_code:'Česká republika', citizenship_code:'CZ', tax_residency_code:'CZ',
  street:'Testovací 123/4', city:'Brno', postal_code:'602 00', country_code:'Čes', pension_recipient:false, health_insurer_code:'211',
  cssz_oic:'1234567890' }
const contract = { employment_kind:'executive', current_version:true, record_state:'locked', status:'active', employee_id:'employee',
  valid_from:'2027-01-01', valid_to:null, job_title:'Jednatel', cz_isco_code:'11204', small_scale_employment:true }
const fields = { company:'OLVEND TEST', payer:'7721234567', office:'772', eventDate:'2027-01-01', reviewed:'yes', activity:'S',
  nkpz:'2210', workmode:'4', continuous:'N', lead:'N', workplace:'Brno', municipality:'Brno', municipalityCode:'582786', education:'M' }
const today = () => '2026-12-31'
const filing = registrationXml({ action:'start', employee, contract, profile, input:fields, today:today() })
assert.deepEqual(filing.missing, [])
const ended = { ...contract, employment_kind:'dpp', status:'ended', valid_to:today(), jmhz_employment_id:'12345' }
const endFields = { ...fields, activity:'T', endType:'exempt' }
const endFiling = registrationXml({ action:'end', employee, contract:ended, profile, input:endFields,
  today:today(), knownOic:profile.cssz_oic })
assert.deepEqual(endFiling.missing, [])
const input = { contractId, action:'start', xml:filing.xml, fileName:filing.name, requestId:'274cda8f-bbbf-4efb-82b8-a691477d4308' }
const records = new Map()
const store = {
  async loadFiling(id, action) {
    if ([contractId, secondContractId, thirdContractId].includes(id)) return action === 'start' ? { contract, fields, profile }
      : { contract:ended, fields:endFields, profile }
  },
  async findFiling(key) {
    return [...records.values()].find(record => record.filing_key === key && ['sending', 'sent'].includes(record.state))
  },
  async find(intent) { return records.get(intent.id) },
  async reserve(intent, filingKeys = [intent.filing_key]) {
    for (const key of filingKeys) if (await this.findFiling(key)) return null
    records.set(intent.id, { ...intent, state:'sending' })
    if (filingKeys.length > 1) {
      for (const key of filingKeys) records.set(key, { ...intent, state:'sending', filing_key:key, parent_submission_id:intent.id })
    }
    return true
  },
  async finish(intent, values) {
    Object.assign(records.get(intent.id), values)
    for (const record of records.values()) {
      if (record.parent_submission_id === intent.id) Object.assign(record, values)
    }
  },
}
const dry = createRegzecOutbox({ store, today })
const call = (handler, action, values = input, operator = 'admin') => handler({ employee:operator, action, input:values })
assert.deepEqual(await call(dry, 'regzec-preview'), { recipient:'5ffu6xk', fileName:filing.name,
  subject:'REGZEC – přihláška zaměstnance', state:'ready', messageId:null, sendingEnabled:false })
assert.equal((await call(dry, 'regzec-preview', { ...input, action:'end', xml:endFiling.xml, fileName:endFiling.name })).fileName,
  endFiling.name)
await assert.rejects(call(dry, 'regzec-send', { ...input, confirmed:true }), { status:403 })
await assert.rejects(call(dry, 'regzec-preview', { ...input, xml:filing.xml.replace('7721234567','7721111111') }), { status:400 })
await assert.rejects(call(dry, 'regzec-preview', { ...input, xml:filing.xml.replace('8501211234','8501211235') }), { status:400 })
await assert.rejects(call(dry, 'regzec-preview', { ...input, xml:filing.xml.replace(' reducedAge="N"','') }), { status:400 })
assert.equal(records.size, 0)

let transmissions = 0
const client = {
  async verifySender() {},
  async findRecipient(id) { assert.equal(id,'5ffu6xk'); return { options:'DZ' } },
  async createMessage(message) {
    transmissions++
    assert.match(message, /<dbIDRecipient>5ffu6xk<\/dbIDRecipient>/)
    assert.equal(Buffer.from(message.match(/<dmEncodedContent>([^<]+)<\/dmEncodedContent>/)[1], 'base64').toString(), filing.xml)
    return '987654321'
  },
}
const live = createRegzecOutbox({ store, today, sendingEnabled:true, outbox:createOutboxFlow({ client, enabled:true, store }) })
assert.equal((await call(live, 'regzec-preview')).sendingEnabled, true)
await assert.rejects(call(live, 'regzec-send'), { status:400 })
assert.equal(transmissions, 0)
assert.deepEqual(await call(live, 'regzec-send', { ...input, confirmed:true }), { messageId:'987654321' })
assert.equal((await call(live, 'regzec-preview')).state, 'sent')
assert.equal((await call(live, 'regzec-send', { ...input, confirmed:true }, 'another-admin')).alreadySent, true)
assert.equal(transmissions, 1)
assert.equal(records.size, 1)
const entry = records.get(input.requestId)
assert.equal(entry.filing_key, contractId + ':start')
assert.equal(entry.state, 'sent')
assert.equal(entry.xml, undefined)

const selection = [contractId, secondContractId, thirdContractId].map(id =>
  ({ contractId:id, fileName:filing.name, xml:filing.xml }))
const batch = { filings:selection, action:'start', requestId:'1b855203-989c-4041-9018-647abb869442' }
const batchPreview = await call(dry, 'regzec-preview', batch)
assert.deepEqual(batchPreview.included, [secondContractId, thirdContractId])
assert.deepEqual(batchPreview.excluded.map(item => item.state), ['sent'])
assert.equal(batchPreview.files.length, 1)
assert.equal(batchPreview.sendingEnabled, false)
assert.equal(records.size, 1)
await assert.rejects(call(dry, 'regzec-preview', { ...batch, filings:[selection[1], selection[1]] }), { status:400 })

const batchClient = {
  ...client,
  async createMessage(message) {
    transmissions++
    assert.match(message, /<dbIDRecipient>5ffu6xk<\/dbIDRecipient>/)
    const body = message.match(/<dmEncodedContent>([^<]+)<\/dmEncodedContent>/g)
    assert.equal(body.length, 1)
    const submission = Buffer.from(body[0].replace(/<\/?dmEncodedContent>/g,''),'base64').toString()
    assert.deepEqual([...submission.matchAll(/sqnr="(\d+)"/g)].map(match=>match[1]), ['1','2'])
    return '987654322'
  },
}
const liveBatch = createRegzecOutbox({ store, today, sendingEnabled:true,
  outbox:createOutboxFlow({ client:batchClient, enabled:true, store }) })
await assert.rejects(call(liveBatch, 'regzec-send', { ...batch, confirmed:true }), { status:409 })
assert.equal(transmissions, 1)
assert.deepEqual(await call(liveBatch, 'regzec-send', { ...batch, filings:selection.slice(1), confirmed:true }), { messageId:'987654322' })
assert.equal((await store.findFiling(secondContractId + ':start')).message_id, '987654322')
assert.equal((await store.findFiling(thirdContractId + ':start')).message_id, '987654322')
assert.equal((await call(liveBatch, 'regzec-preview',batch)).included.length, 0)
assert.equal(transmissions, 2)
console.log('REGZEC: náhled A1 a A2, ochrana údajů, blokace ostrého režimu a evidence simulované zprávy prošly.')
