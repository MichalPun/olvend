import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

const source = await readFile(new URL('../backend/supabase/functions/create-employee-account/index.ts', import.meta.url), 'utf8')
const handlerSource = stripTypeScriptTypes(source.replace(/^import .*?;\r?\n/, ''))
const basePayload = { name: 'Fiktivní', surname: 'Zaměstnanec', email: 'fiction@example.invalid', password: 'local-fixture', role: 'operator' }

function endpoint({ existing, writeError, activeAttendance = true, role = 'admin' } = {}) {
  const calls = []
  const admin = {
    auth: { admin: {
      async createUser() {
        calls.push('auth-created')
        return { data: { user: { id: 'login' } }, error: null }
      },
      async deleteUser(id) {
        calls.push(['auth-deleted', id])
        return { error: null }
      },
    } },
    from(table) {
      const filters = {}
      const write = (type, payload) => {
        calls.push([type, payload])
        return { select: () => ({ single: finish }), eq: (key, value) => (filters[key] = value, guarded) }
      }
      const finish = async () => ({ data: { id: 'employee' }, error: writeError || null })
      const guarded = { is: (key, value) => (calls.push(['update-guard', key, value]), { select: () => ({ single: finish }) }) }
      const builder = {
        select: () => builder,
        eq: (key, value) => (filters[key] = value, builder),
        maybeSingle: async () => ({
          data: table === 'attendance_profiles'
            ? (activeAttendance ? { id: filters.id } : null)
            : (filters.auth_user_id ? { active: true, role } : existing),
          error: null,
        }),
        insert: (payload) => write('insert', payload),
        update: (payload) => write('update', payload),
      }
      return builder
    },
  }
  const user = { auth: { getUser: async () => ({ data: { user: { id: 'actor' } }, error: null }) } }
  let handler
  runInNewContext(handlerSource, {
    createClient: (_url, key) => (key === 'SUPABASE_ANON_KEY' ? user : admin),
    Deno: { env: { get: (name) => name }, serve: (fn) => { handler = fn } },
    Response, console,
  })
  return {
    calls,
    invoke: (payload) => handler(new Request('https://local.invalid/create-employee-account', {
      method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, ...payload }),
    })),
  }
}

test('založení účtu uloží nástup, úvazek a docházkové údaje ke stejnému zaměstnanci', async () => {
  const { calls, invoke } = endpoint()
  const response = await invoke({ employment_type: 'dpp', employment_start_date: '2027-01-04', employment_end_date: '2027-12-31',
    attendance_profile_id: '15', contracted_weekly_hours: '6.25', annual_hours_limit: '300', vacation_carryover_days: '0' })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).employee.id, 'employee')
  const payload = calls.find(([kind]) => kind === 'insert')[1]
  assert.equal(payload.auth_user_id, 'login')
  assert.equal(payload.employment_type, 'dpp')
  assert.equal(payload.employment_start_date, '2027-01-04')
  assert.equal(payload.employment_end_date, '2027-12-31')
  assert.equal(payload.attendance_profile_id, 15)
  assert.equal(payload.contracted_weekly_hours, 6.25)
  assert.equal(payload.annual_hours_limit, 300)
  assert.equal(payload.vacation_carryover_days, 0)
  assert.equal(payload.vacation_allowance_days, null)
})

test('neplatný termín, limit a neaktivní docházkový profil se odmítnou před vznikem účtu', async () => {
  for (const payload of [
    { employment_type: 'dpp', annual_hours_limit: '301' },
    { employment_start_date: '2027-02-29' },
    { employment_start_date: '2027-02-01', employment_end_date: '2027-01-10' },
    { attendance_profile_id: '15' },
  ]) {
    const { calls, invoke } = endpoint({ activeAttendance: false })
    assert.equal((await invoke(payload)).status, 400)
    assert.equal(calls.length, 0)
  }
})

test('připojení účtu ke stávajícímu zaměstnanci nepřepíše prázdnými poli jeho nástup a profil', async () => {
  const { calls, invoke } = endpoint({ existing: { id: 'employee', auth_user_id: null, employment_start_date: '2026-03-01' } })
  assert.equal((await invoke({ employment_start_date: null, attendance_profile_id: null, employment_type: 'hpp' })).status, 200)
  const payload = calls.find(([kind]) => kind === 'update')[1]
  assert.equal(payload.employment_type, 'hpp')
  assert.equal(Object.hasOwn(payload, 'employment_start_date'), false)
  assert.equal(Object.hasOwn(payload, 'attendance_profile_id'), false)
  assert.deepEqual(calls.at(-1), ['update-guard', 'auth_user_id', null])
})

test('selhání uložení odstraní nově vytvořený účet a nevydává úspěch', async () => {
  const { calls, invoke } = endpoint({ writeError: { message: 'Fixture write failed' } })
  assert.equal((await invoke({})).status, 400)
  assert.deepEqual(calls.at(-1), ['auth-deleted', 'login'])
})

test('běžný zaměstnanec nemůže vytvořit jiný účet', async () => {
  const { calls, invoke } = endpoint({ role: 'operator' })
  assert.equal((await invoke({})).status, 403)
  assert.equal(calls.length, 0)
})
