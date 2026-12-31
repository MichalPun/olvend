import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { estimateNkpz, registrationXml } from './regzec-xml.mjs'

const nowInPrague = () => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Prague', dateStyle: 'short',
}).format(new Date())
const DAY = 86_400_000

function outcome(state, note) {
  return { state, note }
}

export function prepareAutomaticRegzec(source, today) {
  const { job, draft, contract, profile, employee, documents, earlierVersions, outbox } = source
  if (outbox.some(row => row.state === 'sent')) return outcome('sent', 'Podáno do ISDS. Čeká na výsledek ČSSZ.')
  if (outbox.length) return outcome('attention', 'Ověřte předchozí pokus v datové schránce.')
  if (!draft || job.draft_updated_at !== draft.updated_at || !isDeepStrictEqual(job.verified_fields, draft.fields)) {
    return outcome('attention', 'Podklady se změnily. Znovu je ověřte.')
  }
  if (!contract?.current_version || contract.record_state !== 'locked' || !source.verifierActive) {
    return outcome('attention', 'Ověřte aktuální úvazek a oprávnění k podání.')
  }
  if (!profile || !employee) return outcome('attention', 'Doplňte mzdovou kartu zaměstnance.')

  const starts = job.action === 'start'
  const effective = starts ? draft.fields.eventDate : contract.valid_to
  const gap = (Date.parse(effective) - Date.parse(today)) / DAY
  if (!Number.isInteger(gap)) return outcome('attention', 'Chybí ověřený den nástupu nebo skončení.')
  if (starts && gap <= 0) return outcome('attention', 'Ověřte čas nástupu a lhůtu podání.')
  if (!starts && gap < -8) return outcome('attention', 'Uplynula lhůta pro odhlášení. Ověřte další postup.')
  if (starts ? gap > 8 : gap >= 0) return outcome('waiting', 'Čeká na den, od kdy lze podat.')
  if (!starts && draft.fields.endConfirmation?.endDate === effective) {
    return outcome('attention', 'Skončení už je evidované. Zkontrolujte podklad.')
  }

  const signed = documents.filter(document => document.lifecycle_state === 'signed' && document.signed_at)
  const expectedType = { hpp: 'employment_contract', dpp: 'dpp', dpc: 'dpc', executive: 'other' }[contract.employment_kind]
  const signedStart = Boolean(expectedType && contract.signed_on && signed.some(document =>
    document.document_type === expectedType && document.effective_from === contract.valid_from &&
    (contract.employment_kind !== 'executive' || /smlouva o výkonu funkce/i.test(document.title || ''))))
  const signedEnd = signed.some(document => document.document_type === 'termination' && document.effective_to === effective)
  const fixedEnd = signedStart && contract.contract_term === 'fixed' && contract.status === 'ended'
  if (starts ? !signedStart : !(signedEnd || fixedEnd)) {
    return outcome('waiting', starts ? 'Čeká na podpis dokumentu k úvazku.' : 'Čeká na doložené skončení úvazku.')
  }
  const input = {
    nkpz: estimateNkpz(contract, source.relatedContracts),
    ...draft.fields,
    reviewed: 'yes',
  }
  const result = registrationXml({
    action: job.action, employee, contract, profile, input, today,
    knownOic: profile.cssz_oic, previousVersions: earlierVersions,
  })
  if (result.missing.length) return outcome('attention', result.missing.join('. ').slice(0, 1000))
  return { ...outcome('ready', 'Podklady jsou ověřené a termín je otevřený.'), xml: result.xml, name: result.name, effective }
}

export function validateAutomaticRegzec({ xml, effective }) {
  const schema = effective < '2027-01-01' ? 'reg2026/REGZEC25.xsd' : 'reg/REGZEC27_1_5.xsd'
  const path = fileURLToPath(new URL('./regzec-schemas/' + schema, import.meta.url))
  return new Promise((resolve, reject) => {
    const validator = execFile('xmllint', ['--nonet','--noout','--schema',path,'-'],
      { timeout: 5000, maxBuffer: 64 * 1024 }, error => {
        if (error) reject(new Error('XML neprošlo ověřením schématu ČSSZ.'))
        else resolve()
      })
    validator.stdin.on('error', () => {})
    validator.stdin.end(xml)
  })
}

export function createRegzecAutomation({ store, submit, mode, today = nowInPrague, validate = validateAutomaticRegzec }) {
  let running = false
  return async function run() {
    if (mode === 'off' || running) return
    running = true
    try {
      for (const job of await store.pending()) {
        const day = today()
        const source = await store.load(job)
        if (!source) continue
        let result = prepareAutomaticRegzec(source, day)
        if (result.state === 'ready') {
          try {
            await validate(result)
          } catch {
            result = outcome('attention', 'XML neprošlo ověřením schématu ČSSZ.')
          }
        }
        const { state, note } = result
        const current = await store.record(job, { state, note, checked_at: new Date().toISOString() })
        if (!current || state !== 'ready' || mode !== 'live' || !job.allow_send) continue
        try {
          await submit(source, result, day, randomUUID())
          await store.record(job, outcome('sent', 'Podáno do ISDS. Čeká na výsledek ČSSZ.'))
        } catch {
          await store.record(job, outcome('attention', 'Ověřte výsledek pokusu ve složce Odeslané.'))
        }
      }
    } finally { running = false }
  }
}
