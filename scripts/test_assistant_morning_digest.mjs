import assert from 'node:assert/strict'
import { test } from 'node:test'
import { morningDigest } from '../backend/supabase/functions/assistant-morning-digest/digest.mjs'

const empty = {
  dispatcher: { critical_count: 0, warning_count: 0 },
  daily: { counts: {}, service: [], routes: [] },
  monitors: { attendance: [], fuel: [], sales_drops: [] },
  inventory: 0, bank: 0, invoices: 0, attachments: 0,
}
const origin = 'https://olvend.onrender.com'
const day = '2027-01-03'

test('urgent work precedes the backlog and morning mail contains at most three topics', () => {
  const mail = morningDigest({
    ...empty,
    dispatcher: { critical_count: 1 },
    daily: { counts: { routes_unassigned: 1 }, service: [{ critical: true }] },
    inventory: 6, bank: 8, invoices: 19,
  }, day, origin)
  assert.deepEqual(mail.focus, ['Kritické provozní odchylky', 'Servis vyžaduje pozornost', 'Trasy ke kontrole'])
  assert.match(mail.firstAction, /Prověř kritické/)
  assert.match(mail.text, /Další otevřené kontroly/)
  assert.match(mail.html, /https:\/\/olvend\.onrender\.com\/ai-assistant\.html/)
  assert.doesNotMatch(mail.text, /19/)
})

test('incomplete data is visible and quiet days still have a morning digest', () => {
  const partial = morningDigest({ ...empty, monitors: null }, day, origin)
  assert.deepEqual(partial.missing, ['docházka, spotřeba a prodeje'])
  assert.match(partial.text, /V dostupných kontrolách teď nic nečeká/)
  const quiet = morningDigest(empty, day, origin)
  assert.match(quiet.text, /Dnes bez výjimek k řešení/)
  assert.doesNotMatch(quiet.html, /<ul/)
})
