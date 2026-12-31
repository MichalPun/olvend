import { DOMParser, XMLSerializer } from '@xmldom/xmldom'

const recipient = '5ffu6xk'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const date = /^\d{4}-\d{2}-\d{2}$/
const cleanId = value => String(value || '').replace(/[\s/]/g, '')
const error = (message, status = 400) => Object.assign(new Error(message), { status })
const invalidXml = () => error('XML REGZEC neodpovídá uloženému návrhu. Zkontrolujte a uložte návrh znovu.')
const todayInPrague = () => new Intl.DateTimeFormat('sv-SE', { timeZone:'Europe/Prague', dateStyle:'short' }).format(new Date())

function oneElement(parent, localName, namespace) {
  const nodes = Array.from(parent.getElementsByTagNameNS(namespace, localName))
  if (nodes.length !== 1) throw invalidXml()
  return nodes[0]
}

function inspectRegistration(input, saved, today) {
  const starts = input.action === 'start'
  const { contract, fields, profile } = saved
  const effective = starts ? fields.eventDate : contract.valid_to
  if (!date.test(effective || '') || contract.record_state !== 'locked' || !contract.current_version ||
    (starts ? contract.jmhz_employment_id || contract.status === 'ended' || effective < '2027-01-01'
      : !contract.jmhz_employment_id || fields.endConfirmation || effective > today)) throw invalidXml()
  const advanceDays = (Date.parse(effective) - Date.parse(today)) / 86_400_000
  if (starts && advanceDays > 8) throw invalidXml()

  const actionNumber = starts ? '1' : '2'
  const namespace = 'http://schemas.cssz.cz/REGZEC/' + (effective < '2027-01-01' ? '2025' : '2027')
  if (!/^\d{10}$/.test(fields.payer || '') || !/^\d{3}$/.test(fields.office || '') ||
    !/^[0-9A-Z]{1,2}$/.test(fields.activity || '')) throw invalidXml()
  const fileName = `REGZEC_A${actionNumber}_${effective}_${fields.activity}.xml`
  const xml = input.xml
  if (input.fileName !== fileName || typeof xml !== 'string' || Buffer.byteLength(xml) > 120_000 ||
    /<!\s*(DOCTYPE|ENTITY)\b|\x00/i.test(xml)) throw invalidXml()
  let doc
  try {
    doc = new DOMParser({ onError: () => { throw invalidXml() } }).parseFromString(xml, 'application/xml')
  } catch { throw invalidXml() }
  if (doc.documentElement?.localName !== 'REGZEC' || doc.documentElement.namespaceURI !== namespace) throw invalidXml()
  const row = oneElement(doc, 'employee', namespace)
  const company = oneElement(row, 'comp', namespace)
  const job = oneElement(row, 'job', namespace)
  const person = oneElement(row, 'client', namespace)
  if (starts && oneElement(row, 'pens', namespace).getAttribute('reducedAge') !== 'N') throw invalidXml()
  const personMatches = starts
    ? /^\d{9,10}$/.test(cleanId(profile?.national_id)) && person.getAttribute('bno') === cleanId(profile.national_id)
    : /^\d{10}$/.test(profile?.cssz_oic || '') && person.getAttribute('ikmpsv') === profile.cssz_oic &&
      job.getAttribute('oid') === contract.jmhz_employment_id
  if (row.getAttribute('act') !== actionNumber || row.getAttribute('dat') !== today || row.getAttribute('dep') !== fields.office ||
    company.getAttribute('vs') !== fields.payer || job.getAttribute('rel') !== fields.activity || !personMatches ||
    job.getAttribute(starts ? 'fro' : 'to') !== effective) throw invalidXml()
  return { doc, row, namespace, payer:fields.payer, fileName,
    subject: starts ? 'REGZEC – přihláška zaměstnance' : 'REGZEC – odhláška zaměstnance' }
}

function batchFiles(entries, action, today) {
  const grouped = new Map()
  for (const { filing, details } of entries) {
    const key = `${details.namespace}:${details.payer}`
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key).push({ filing, details })
  }
  const actionNumber = action === 'start' ? '1' : '2'
  return Array.from(grouped.values(), (group, index) => {
    const [{ filing, details }] = group
    if (group.length === 1) return { name:details.fileName, xml:filing.xml }
    const { doc, namespace, row } = details
    const root = row.parentNode
    row.setAttribute('sqnr', '1')
    for (const [offset, entry] of group.slice(1).entries()) {
      const additional = doc.importNode(entry.details.row, true)
      additional.setAttribute('sqnr', String(offset + 2))
      root.appendChild(additional)
    }
    return { name:`REGZEC_A${actionNumber}_${today}_davka_${namespace.split('/').at(-1)}_${index + 1}.xml`,
      xml:new XMLSerializer().serializeToString(doc) }
  })
}

export function createRegzecOutbox({ store, outbox, sendingEnabled, today = todayInPrague }) {
  async function prepareBatch({ employee, action, input }) {
    const filings = input.filings
    if (!Array.isArray(filings) || !filings.length || filings.length > 50 ||
      !['start','end'].includes(input.action) ||
      filings.some(filing => !uuid.test(filing?.contractId || '')) ||
      new Set(filings.map(filing => filing.contractId)).size !== filings.length) {
      throw error('Vyberte až 50 různých úvazků pro přihlášení nebo odhlášení.')
    }
    const sending = action === 'regzec-send'
    if (sending && !sendingEnabled) throw error('Ostré odesílání REGZEC je vypnuté.', 403)
    const processed = await Promise.all(filings.map(async filing => {
      const filingKey = `${filing.contractId}:${input.action}`
      const [saved, recorded] = await Promise.all([
        store.loadFiling(filing.contractId, input.action),
        store.findFiling(filingKey),
      ])
      if (recorded) return { filing, state:recorded.state, messageId:recorded.message_id }
      if (!saved) throw invalidXml()
      return { filing, filingKey, details:inspectRegistration({ ...filing, action:input.action }, saved, today()) }
    }))
    const ready = processed.filter(entry => entry.details)
    const files = batchFiles(ready, input.action, today())
    const subject = input.action === 'start' ? 'REGZEC – hromadná přihláška' : 'REGZEC – hromadná odhláška'
    if (!sending) {
      return { recipient, subject, files:files.map(file => file.name), sendingEnabled:Boolean(sendingEnabled) && ready.length > 0,
        included:ready.map(entry => entry.filing.contractId),
        excluded:processed.filter(entry => entry.state).map(({ filing, state, messageId }) =>
          ({ contractId:filing.contractId, state, messageId })),
      }
    }
    if (processed.length !== ready.length) {
      throw error('Od kontroly se změnil stav podání. Otevřete nový náhled dávky a ověřte odeslané zprávy v ISDS.', 409)
    }
    const keys = ready.map(entry => entry.filingKey)
    return outbox({ employee, action:'send',
      ...(keys.length === 1 ? { filingKey:keys[0] } : { filingKeys:keys }),
      input:{ recipient, subject, requestId:input.requestId, confirmed:input.confirmed,
        files:files.map(file => ({ name:file.name, base64:Buffer.from(file.xml,'utf8').toString('base64') })),
      } })
  }

  return async ({ employee, action, input }) => {
    if (input?.filings !== undefined) return prepareBatch({ employee, action, input })
    if (!uuid.test(input?.contractId || '') || !['start', 'end'].includes(input.action)) throw invalidXml()
    const saved = await store.loadFiling(input.contractId, input.action)
    if (!saved) throw invalidXml()
    const filingKey = `${input.contractId}:${input.action}`
    const recorded = await store.findFiling(filingKey)
    const state = recorded?.state || 'ready'
    if (action === 'regzec-send' && state === 'sent') return { messageId: recorded.message_id, alreadySent: true }
    if (action === 'regzec-send' && state === 'sending') {
      throw error('Výsledek předchozího odeslání zatím není potvrzený. Ověřte zprávu ve složce Odeslané v ISDS.', 409)
    }

    const { fileName, subject } = inspectRegistration(input, saved, today())
    if (action === 'regzec-preview') {
      return { recipient, fileName, subject, state, messageId: recorded?.message_id || null,
        sendingEnabled: Boolean(sendingEnabled) && state === 'ready' }
    }
    if (action !== 'regzec-send' || !sendingEnabled) throw error('Ostré odesílání REGZEC je vypnuté.', 403)
    return outbox({ employee, action:'send', filingKey, input: {
      recipient, subject, requestId: input.requestId, confirmed: input.confirmed,
      files: [{ name: fileName, base64: Buffer.from(input.xml, 'utf8').toString('base64') }],
    } })
  }
}
