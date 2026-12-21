import assert from 'node:assert/strict'
import { payrollSigningEntries } from '../payroll-signing-overview.mjs'

const now = Date.parse('2026-12-21T14:00:00Z')
const created_at = '2026-12-20T12:00:00Z'
const employee_id = 'me'
const request = { role_signing:true, employee_id, status:'sent', created_at }
const document = { id:'hpp', document_type:'employment_contract', lifecycle_state:'sent_for_signature', payroll_signing_requests:[request] }
const employeeStep = { id:'employee-step', document, status:'sent', role_label:'Jako zaměstnanec', created_at }
const directorStep = { ...employeeStep, id:'director-step', status:'signed', role_label:'Jako jednatel' }
const [hpp] = payrollSigningEntries([document], [employeeStep,directorStep], employee_id, now)
assert.equal(hpp.mine, true)
assert.equal(hpp.state, 'waiting_signature')
assert.equal(hpp.roles.length, 2)
const [assignedOnly] = payrollSigningEntries([], [employeeStep], 'another-signer', now)
assert.equal(assignedOnly.mine, true)
const [waitingForOthers] = payrollSigningEntries([document], [directorStep], employee_id, now)
assert.equal(waitingForOthers.mine, false)
assert.equal(waitingForOthers.state, 'waiting_signature')
const [signed] = payrollSigningEntries([{ ...document, lifecycle_state:'signed' }], [], employee_id, now)
assert.equal(signed.state, 'completed')
assert.equal(signed.mine, false)
const [legacy] = payrollSigningEntries([{ ...document, payroll_signing_requests:[{ ...request, role_signing:false }] }], [], employee_id, now)
assert.equal(legacy.mine, true)
const [expired] = payrollSigningEntries([{ ...document, payroll_signing_requests:[{ ...request, expires_at:created_at }] }], [], employee_id, now)
assert.equal(expired.state, 'expired')
assert.equal(expired.mine, false)
assert.deepEqual(payrollSigningEntries([{ ...document, lifecycle_state:'prepared', payroll_signing_requests:[] }], [], employee_id, now), [])
console.log('Podpisy: více rolí, přístup přiděleného podepisujícího, rozpracovaný a dokončený spis, vypršení platnosti.')
