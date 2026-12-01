const decodeHtml = value => String(value || '')
  .replace(/&nbsp;|&#160;/gi, ' ')
  .replace(/&amp;/gi, '&')
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/&quot;/gi, '"')
  .replace(/&#39;|&apos;/gi, "'")
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))

const htmlToText = value => decodeHtml(value)
  .replace(/<\s*br\s*\/?>/gi, '\n')
  .replace(/<\/(?:p|div|tr|table|h[1-6])\s*>/gi, '\n')
  .replace(/<\/(?:td|th)\s*>/gi, '\t')
  .replace(/<[^>]+>/g, ' ')

const normalizedText = value => String(value || '')
  .replace(/[\u00a0\u202f]/g, ' ')
  .replace(/\r/g, '')
  .replace(/[ \t]+/g, ' ')
  .replace(/ *\n+ */g, '\n')
  .trim()

const compactText = value => normalizedText(value).replace(/\s+/g, ' ')

const decimal = value => {
  const parsed = Number(String(value || '').replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'))
  return Number.isFinite(parsed) ? parsed : null
}

const isoDate = value => {
  const match = String(value || '').match(/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/)
  if (!match) return null
  const date = `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`
  return Number.isNaN(Date.parse(`${date}T00:00:00Z`)) ? null : date
}

const lastMoneyAfter = (text, label) => {
  const values = []
  const pattern = new RegExp(`${label}\\s*:?\\s*([0-9][0-9\\s]*(?:[.,][0-9]{2}))\\s*Kč`, 'gi')
  for (const match of text.matchAll(pattern)) values.push(decimal(match[1]))
  return values.filter(value => value != null).at(-1) ?? null
}

export function looksLikeBapaOrderEmail(message = {}) {
  const addresses = Array.isArray(message.from?.value) ? message.from.value : (Array.isArray(message.from) ? message.from : [])
  const sender = addresses.map(item => item?.address || '').join(' ')
  const source = compactText(`${message.subject || ''}\n${message.text || ''}\n${htmlToText(message.html || '')}`)
  return /(?:web\.objednavka@bapa\.cz|objednavky\.bapa@orkla\.cz)/i.test(sender + source)
    || (/\bbapa\b/i.test(source) && /(?:potvrzen[ií]\s+objedn[aá]vky|č[ií]slo\s+objedn[aá]vky)/i.test(source))
}

export function parseBapaOrderEmail(message = {}) {
  if (!looksLikeBapaOrderEmail(message)) return null

  const text = compactText(`${message.subject || ''}\n${message.text || ''}\n${htmlToText(message.html || '')}`)
  const orderNumber = text.match(/(?:č[ií]slo\s+objedn[aá]vky|objedn[aá]vky)\s*:?[\s-]*(I\d{5,})\b/i)?.[1]?.toUpperCase() || null
  const orderDate = isoDate(text.match(/datum\s+objedn[aá]vky\s*:?\s*(\d{1,2}\.\d{1,2}\.\d{4})/i)?.[1])
  const deliveryDate = isoDate(text.match(/datum\s+dod[aá]n[ií]\s*:?\s*(\d{1,2}\.\d{1,2}\.\d{4})/i)?.[1])
  const totalAmount = lastMoneyAfter(text, 'celkem')
  const items = []
  const seen = new Set()

  for (const codeMatch of text.matchAll(/\b(\d{8})\b/g)) {
    const supplierItemCode = codeMatch[1]
    if (seen.has(supplierItemCode)) continue
    const tail = text.slice((codeMatch.index || 0) + supplierItemCode.length, (codeMatch.index || 0) + supplierItemCode.length + 100)
    const values = tail.match(/^\s+(\d+(?:[.,]\d+)?)\s+([0-9][0-9\s]*(?:[.,]\d{1,4})?)\s*Kč(?=\s|$)/i)
    if (!values) continue
    const quantity = decimal(values[1])
    const unitCost = decimal(values[2])
    if (!(quantity > 0) || !(unitCost >= 0)) continue
    seen.add(supplierItemCode)
    items.push({ supplier_item_code: supplierItemCode, quantity, unit_cost: unitCost })
  }

  const missing = []
  if (!orderNumber) missing.push('číslo objednávky')
  if (!orderDate) missing.push('datum objednávky')
  if (!deliveryDate) missing.push('datum dodání')
  if (!items.length) missing.push('položky')
  if (missing.length) throw new Error(`Potvrzení BAPA nelze zaevidovat: chybí ${missing.join(', ')}.`)
  if (deliveryDate < orderDate) throw new Error('Potvrzení BAPA má datum dodání před datem objednávky.')

  return {
    supplier: 'BAPA s.r.o.',
    external_order_number: orderNumber,
    order_date: orderDate,
    delivery_date: deliveryDate,
    total_amount: totalAmount,
    currency: 'CZK',
    total_quantity: items.reduce((sum, item) => sum + item.quantity, 0),
    items
  }
}
