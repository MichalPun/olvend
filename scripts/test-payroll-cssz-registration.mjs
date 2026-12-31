import assert from 'node:assert/strict'
import { csszTasksForMonth } from '../payroll-registration-queue.mjs'
import { registrationXml, officialMatch, estimateNkpz } from '../payroll-cssz-registration.mjs'
import { createPayrollGateway, readGatewayConfig } from '../backend/mail-service/isds-payroll.mjs'

const employee = { name:'Zkušební', surname:'Jednatel' }
const profile = { birth_date:'1985-01-21', data_verified_at:'2026-01-01', birth_surname:'Jednatel', national_id:'850121/1234',
  gender:'male', place_of_birth:'Brno', country_of_birth_code:'Česká republika', citizenship_code:'CZ', tax_residency_code:'CZ',
  street:'Testovací 123/4', city:'Brno', postal_code:'602 00', country_code:'Čes', pension_recipient:false, health_insurer_code:'211' }
const contract = { employment_kind:'executive', current_version:true, record_state:'locked', status:'active', employee_id:'employee',
  valid_from:'2027-01-01', valid_to:null, job_title:'Jednatel', cz_isco_code:'11204', small_scale_employment:true }
const input = { company:'OLMIKA s.r.o.', payer:'7721234567', office:'772', eventDate:'2027-01-01', reviewed:'yes', activity:'S',
  nkpz:'2210', workmode:'4', continuous:'N', lead:'A', workplace:'Brno', municipality:'Brno', municipalityCode:'582786', education:'C' }
const base = { action:'start', employee, profile, contract, input, today:'2026-12-25' }
const start = registrationXml(base)
assert.deepEqual(start.missing,[])
assert.match(start.xml, /rel="S" relDetail="1" sme="A"/)
assert.match(start.xml, /<pens early="N" reducedAge="N"\/>/)
assert.doesNotMatch(start.xml, /\boid=/)
assert.match(registrationXml({...base,today:'2026-12-23'}).missing.join(' '), /nejdříve 8 dnů/)
assert.match(registrationXml({...base,previousVersions:true}).missing.join(' '), /dodatkem/)
assert.match(registrationXml({...base,input:{...input,education:''}}).missing.join(' '), /vzdělání/)
assert.equal(estimateNkpz(contract, [{...contract, employment_kind:'hpp', signed_on:'2026-12-22', contract_term:'indefinite'}]),'1111')
const ordinary = registrationXml({...base, contract:{...contract, employment_kind:'dpp', job_title:'Údržbář'},
  input:{...input, activity:'T', education:'', nkpz:'1222'}})
assert.match(ordinary.xml,/rel="T" relDetail="1" sme="N"/)
const occupationFromDraft = registrationXml({ ...base, contract:{ ...contract, cz_isco_code:null }, input:{ ...input, czIsco:'43233' } })
assert.deepEqual(occupationFromDraft.missing, [])
assert.match(occupationFromDraft.xml, /<prof clas="43233"/)
assert.match(registrationXml({ ...base, input:{ ...input, czIsco:'43233' } }).xml, /<prof clas="11204"/)

const end = { ...base, action:'end', today:'2027-01-01', knownOic:'1012345678',
  contract:{...contract, employment_kind:'dpp', valid_from:'2024-01-01', valid_to:'2026-12-31', jmhz_employment_id:'12345'},
  input:{...input, activity:'T', endType:'exempt'} }
const end26 = registrationXml(end)
assert.deepEqual(end26.missing,[])
assert.match(end26.xml,/\/REGZEC\/2025/)
assert.match(end26.xml, /rsn="2"/)
assert.match(registrationXml({...end,today:'2026-12-25'}).missing.join(' '), /skutečném skončení/)
const end27 = registrationXml({...end, today:'2027-02-01', contract:{...end.contract, valid_to:'2027-01-31'},
  input:{...end.input, endType:'insured', insuranceFrom:'2027-01-01', insuranceTo:'2027-01-31', averageNet:'3000', terminationCode:'3', simpleEnd:'yes'}})
assert.deepEqual(end27.missing,[])
const official = { payer:input.payer, date:input.eventDate, activity:'S', id:'900001', oic:end.knownOic, nationalId:'8501211234' }
assert.equal(officialMatch([official],base).id,'900001')
assert.throws(()=>officialMatch([official,official],base),/více shodných/)
assert.throws(()=>officialMatch([{...official,payer:'7721234568'}],base),/chybí jednoznačná/)

const registrationContracts = [
  { ...contract, id:'new' },
  { ...end.contract, id:'old', status:'ended' },
  { ...contract, id:'history', current_version:false, version_group_id:'existing', valid_from:'2025-01-01' },
  { ...contract, id:'amended', version_group_id:'existing' },
  { ...contract, id:'next', valid_from:'2027-02-08' },
  { ...contract, id:'later', valid_from:'2027-02-09' },
  { ...contract, id:'confirmed', jmhz_employment_id:'88888' },
]
const monthlyTasks = csszTasksForMonth('2027-01', registrationContracts, [{ contract_id:'new', action:'start' }])
assert.deepEqual(monthlyTasks.map(task => [task.contract.id, task.action, task.label, task.saved]), [
  ['amended', 'start', 'Ověřit evidenci ČSSZ', false],
  ['old', 'end', 'Ověřit odhlášku', false],
  ['new', 'start', 'Přihláška', true],
  ['next', 'start', 'Přihláška', false],
])

const filed = csszTasksForMonth('2027-01', registrationContracts, [
  { contract_id:'new', action:'start', fields:{ eventDate:'2027-01-04' } },
], { submissionStates:[{ contract_id:'new', action:'start', state:'sent', message_id:'12345' }] })
const filedTask = filed.find(task => task.contract.id === 'new')
assert.equal(filedTask.date, '2027-01-04')
assert.equal(filedTask.state, 'waiting')
assert.equal(filedTask.saved, false)
assert.match(filedTask.note, /12345.*Čeká na výsledek ČSSZ/)
const rejected = csszTasksForMonth('2027-01', registrationContracts, [
  { contract_id:'new', action:'start', fields:{ eventDate:'2027-01-04' } },
], { submissionStates:[{ contract_id:'new', action:'start', state:'cssz_rejected', message_id:'12345' }] })
assert.equal(rejected.find(task => task.contract.id === 'new').saved, true)


const legacyEnd = { ...end.contract, id:'external-end', record_state:'draft', status:'ended', jmhz_employment_id:null }
const pendingEnd = { ...end.contract, id:'pending-end', status:'ended' }
const externalConfirmation = { source:'employer', endDate:legacyEnd.valid_to }
const endDrafts = [{ contract_id:legacyEnd.id, action:'end', endConfirmation:externalConfirmation }]
assert.deepEqual(csszTasksForMonth('2027-01', [legacyEnd, pendingEnd], endDrafts).map(task => task.contract.id), ['pending-end'])
const archivedEnds = csszTasksForMonth('2027-01', [legacyEnd, pendingEnd], endDrafts, { includeCompleted:true })
assert.equal(archivedEnds[0].label,'Vyřízená odhláška')
assert.match(archivedEnds[0].note, /potvrzení zaměstnavatele/)
assert.equal(archivedEnds[1].label,'Ověřit odhlášku')
assert.match(csszTasksForMonth('2027-01', [legacyEnd], [
  { ...endDrafts[0], endConfirmation:{ ...externalConfirmation, source:'registry' } },
], { includeCompleted:true })[0].note, /exportem ČSSZ/)
assert.equal(csszTasksForMonth('2027-01', [{ ...legacyEnd, valid_to:'2027-01-02' }], endDrafts)[0].label,'Ověřit odhlášku')
assert.equal(csszTasksForMonth('2027-01', [legacyEnd], [{ contract_id:legacyEnd.id, action:'end' }])[0].label,'Ověřit odhlášku')

const inactiveDraft = { ...contract, id:'inactive-draft', employee_id:'inactive', employment_kind:'dpp',
  status:'draft', record_state:'draft', valid_from:null }
const inactiveEnd = { ...pendingEnd, employee_id:'inactive' }
const employeeStates = { employees:[{ id:'inactive', active:false }, { id:'employee', active:true }] }
const draftsWithoutDates = [
  inactiveDraft,
  { ...inactiveDraft, id:'active-draft', employee_id:'employee' },
  { ...inactiveDraft, id:'signed-draft', signed_on:'2026-12-15' },
  { ...inactiveDraft, id:'dated-draft', valid_from:'2027-01-05' },
  { ...inactiveDraft, id:'saved-draft' },
  inactiveEnd,
]
const visibleTasks = csszTasksForMonth('2027-01', draftsWithoutDates,
  [{ contract_id:'saved-draft', action:'start' }], employeeStates)
assert.deepEqual(visibleTasks.map(task => [task.contract.id, task.action]), [
  ['active-draft','start'], ['signed-draft','start'], ['saved-draft','start'], [inactiveEnd.id,'end'], ['dated-draft','start'],
])

const config = { mode: 'test', atsId: '123', portal: 'https://www.datovka-test.gov.cz', recipient: '1test23' }
assert.equal(readGatewayConfig({OLVEND_ISDS_MODE:'production'}),null)
const records = new Map()
const store = {
  async create(row) { records.set(row.token, { ...row }) },
  async history(employee) { return [...records.values()].filter(row => row.employee_id === employee) },
  async find(token, employee) { const row = records.get(token); return row?.employee_id === employee ? { ...row } : null },
  async claim(row, sessionId) { Object.assign(records.get(row.token), { state:'confirming',callback_id:sessionId }); return true },
  async finish(row, changes) { return { ...Object.assign(records.get(row.token), changes) } },
}
let token, conceptCalls=0, accepted = true, returning = false
const service = createPayrollGateway({ store, config, encrypt:x=>x, decrypt:x=>x,
  exchange:async (conf, endpoint, payload, soapAction, password)=>{
    if (endpoint === 'konceptEndpoint') {
      conceptCalls++
      assert.equal(soapAction,'SetConcept')
      assert.equal(password,'T01-test-fixture')
      assert.ok(payload.includes('1test23'))
      assert.ok(!payload.includes(Buffer.from(start.xml).toString('base64')))
      return '<SetConceptResponse><dmID>concept-123</dmID><dmStatusCode>0000</dmStatusCode></SetConceptResponse>'
    }
    const result = returning ? (accepted ? ['0000','9123456'] : ['2305','']) : []
    return `<r><status>OK</status><attribute name="appToken" value="${token}"/><attribute name="timeLimitedId" value="T01-test-fixture"/>${result.length ? `<attribute name="conceptStatusCode" value="${result[0]}"/><attribute name="conceptDmId" value="${result[1]}"/>` : ''}</r>`
  } })
const begin = await service({employee:'A',action:'begin',input:{xml:start.xml,fileName:start.name}})
token = begin.reference
assert.equal(conceptCalls,0)
const resume = { employee:'A', action:'resume', input:{ reference:token, sessionId:'01-'+'a'.repeat(32) } }
await assert.rejects(service({...resume, employee:'B'}), /nebylo nalezeno/)
const created = await service(resume)
assert.equal(created.state,'concept')
assert.match(created.url,/konceptId=concept-123/)
assert.equal(records.get(token).payload,null)
assert.equal((await service(resume)).state,'concept')
assert.equal(conceptCalls,1)
returning = true
const done = await service({...resume,input:{...resume.input,sessionId:'01-'+'b'.repeat(32)}})
assert.equal(done.state,'sent')
assert.equal(done.messageId,'9123456')
returning = false
accepted = false
const second = await service({employee:'A',action:'begin',input:{}})
token=second.reference
await service({...resume,input:{...resume.input,reference:token}})
returning = true
assert.equal((await service({...resume,input:{reference:token,sessionId:'01-'+'c'.repeat(32)}})).state,'declined')
console.log('Přihlášky, odhlášky, párování ID a zkušební přesměrování ISDS prošly.')
