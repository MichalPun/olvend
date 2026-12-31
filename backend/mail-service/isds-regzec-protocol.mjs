import { DOMParser } from '@xmldom/xmldom'

const govTalk = 'http://www.govtalk.gov.uk/CM/envelope'
const csszEnvelope = 'http://www.cssz.cz/XMLSchema/envelope'
const csszMailbox = '5ffu6xk'
const isMessageId = value => /^[0-9]{1,22}$/.test(value || '')

function direct(parent, name, namespace) {
  const elements = Array.from(parent?.children || []).filter(node =>
    node.localName === name && node.namespaceURI === namespace)
  return elements.length === 1 ? elements[0] : null
}

export function readRegzecProtocol(xml) {
  if (typeof xml !== 'string' || xml.length > 1_000_000 ||
      /<!\s*(DOCTYPE|ENTITY)\b|\x00/i.test(xml)) return null
  let document
  try {
    document = new DOMParser({ onError: () => { throw new Error('Invalid protocol XML') } })
      .parseFromString(xml, 'application/xml')
  } catch { return null }
  const envelope = document.documentElement
  if (envelope?.localName !== 'GovTalkMessage' || envelope.namespaceURI !== govTalk) return null
  const details = direct(direct(envelope, 'Header', govTalk), 'MessageDetails', govTalk)
  if (direct(details, 'Class', govTalk)?.textContent !== 'CSSZ_REGZEC' ||
      direct(details, 'Qualifier', govTalk)?.textContent !== 'response') return null
  const references = Array.from(document.childNodes).filter(node => node.nodeType === 8)
    .flatMap(node => [...node.data.matchAll(/^\s*Identifikátor podání \(ISDS\):[^\S\r\n]*([0-9]{1,22})\s*$/gm)])
  if (references.length !== 1) return null
  const message = direct(direct(envelope, 'Body', govTalk), 'Message', csszEnvelope)
  const result = direct(direct(message, 'Body', csszEnvelope), 'ProcessingResult', csszEnvelope)
  if (result?.getAttribute('type') !== 'CSSZ_REGZEC') return null
  const items = Array.from(direct(result,'Details',csszEnvelope)?.children || [])
    .filter(node => node.localName === 'Item' && node.namespaceURI === csszEnvelope && node.getAttribute('sqnr'))
  const single = items.length === 1 && items[0].getAttribute('sqnr') === '1' ? items[0] : null
  const ids = single?.getAttribute('identifier')?.split(';') || []
  const accepted = result.getAttribute('result') === 'OK' && result.getAttribute('countErr') === '0' &&
    result.getAttribute('count') === '1' && single?.getAttribute('result') === 'OK' && ids.length === 3
  return {
    outgoingId: references[0][1], status: accepted ? 'accepted' : 'review',
    identifiers: { nationalId: ids[0] || null, oic: ids[1] || null, employmentId: ids[2] || null },
  }
}

export function createRegzecProtocolMatcher({ store, client }) {
  const examined = new Set()
  let running = false
  return async function matchProtocols(messages) {
    if (!client || running) return
    running = true
    try {
      const candidates = messages.filter(message => message.senderId === csszMailbox && isMessageId(message.id) &&
        /REGZEC|registrace zaměstnance/i.test(message.subject || '') && !examined.has(message.id)).slice(0, 5)
      for (const message of candidates) {
        const files = await client.attachments(message.id)
        const protocols = files.filter(file => /\.xml$/i.test(file.name) && file.size <= 1_000_000)
          .map(file => readRegzecProtocol(Buffer.from(file.base64,'base64').toString('utf8')))
          .filter(Boolean)
        if (protocols.length === 1) {
          const protocol = protocols[0]
          const job = await store.lookupSubmission(protocol.outgoingId)
          if (job && job.state !== 'accepted') {
            const recorded = await store.applyProtocol(job, protocol.status, message.id, protocol.identifiers)
            if (!recorded && protocol.status === 'accepted') {
              await store.applyProtocol(job, 'review', message.id, {})
            }
          }
        }
        if (examined.size >= 300) examined.delete(examined.values().next().value)
        examined.add(message.id)
      }
    } finally { running = false }
  }
}
