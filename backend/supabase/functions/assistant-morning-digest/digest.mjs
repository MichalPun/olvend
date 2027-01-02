const number = new Intl.NumberFormat('cs-CZ')
const date = new Intl.DateTimeFormat('cs-CZ', { dateStyle: 'medium', timeZone: 'Europe/Prague' })

const whole = value => number.format(value)
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char])

export function morningDigest(facts, localDay, appOrigin) {
  const { dispatcher, daily, monitors, inventory, bank, invoices, attachments } = facts
  const items = []
  const add = (count, area, detail, action, href, urgent = false) => {
    if (count > 0) items.push({ count, area, detail, action, href, urgent })
  }
  const assistantHref = new URL('/ai-assistant.html', appOrigin).href

  add(dispatcher?.critical_count, 'Kritické provozní odchylky',
    `Evidováno ${whole(dispatcher?.critical_count)} kritických odchylek tras nebo automatů.`,
    'Prověř kritické odchylky a otevři nejbližší dotčenou trasu nebo automat.',
    '/ai-assistant.html', true)

  const dueService = daily?.service?.some(item => item.critical || item.due)
  if (dueService) {
    add(daily.service.filter(item => item.critical || item.due).length, 'Servis vyžaduje pozornost',
      'V evidenci jsou kritické zásahy nebo servis s dnešním či prošlým termínem.',
      'Otevři servisní frontu a zkontroluj termín a řešitele prvního zásahu.',
      '/technical-jobs.html?tab=service', true)
  }

  const lateRoutes = daily?.counts?.routes_late ?? 0
  const upcomingRoutes = daily?.counts?.routes_unassigned ?? 0
  add(lateRoutes + upcomingRoutes, 'Trasy ke kontrole',
    `Po termínu stále otevřené ${whole(lateRoutes)}. Blížící se bez operátora ${whole(upcomingRoutes)}.`,
    'Zkontroluj nejbližší výjezdy a přiřaď chybějící obsluhu.',
    '/routes.html', lateRoutes > 0)

  add(inventory, 'Otevřené inventury', `Nedokončené soupisy ${whole(inventory)}.`,
    'Před nejbližším výjezdem prověř soupis vozidla, které má jet.',
    '/inventory-year-end.html')

  if (!dueService) {
    add(daily?.counts?.service_unassigned, 'Servis bez řešitele',
      `Nepřiřazené požadavky ${whole(daily?.counts?.service_unassigned)}.`,
      'Zkontroluj nepřiřazený servis a stanov, kdo ho vezme.',
      '/technical-jobs.html?tab=service')
  }

  const attendance = monitors?.attendance?.length ?? 0
  add(attendance, 'Docházka ke kontrole', `Otevřené či neschválené záznamy ${whole(attendance)}.`,
    'Projdi výjimky docházky a ověř, které záznamy potřebují uzavřít nebo schválit.',
    '/report-attendance.html')

  const salesDrops = monitors?.sales_drops?.length ?? 0
  const lowCoverage = monitors?.sales_coverage?.needs_review === true
  if (lowCoverage || salesDrops > 0) {
    add(salesDrops || 1, 'Neobvyklé prodeje automatů',
      lowCoverage ? 'Evidované prodeje jsou plošně slabší nebo jsou údaje neúplné.'
        : `Výrazně slabší prodeje proti srovnatelným dnům u ${whole(salesDrops)} automatů.`,
      'Zohledni provozní režim daného dne a ověř přenos telemetrie.',
      '/report-telemetry.html?report=sales-machine')
  }

  const fuel = monitors?.fuel?.length ?? 0
  add(fuel, 'Vozidla nad limitem spotřeby', `Orientační překročení limitu u ${whole(fuel)} vozidel.`,
    'Porovnej poslední tankování a nájezd v reportu vozidel.',
    '/report-vehicles.html')

  add(daily?.counts?.vehicle_logs, 'Provozní záznamy vozidel',
    `Záznamy vozidel ke kontrole ${whole(daily?.counts?.vehicle_logs)}.`,
    'Projdi provozní záznamy označené ke kontrole.', '/vehicles.html')
  add(dispatcher?.warning_count, 'Výjimky provozu',
    `Další provozní výjimky ${whole(dispatcher?.warning_count)}.`,
    'Prověř neuzavřené výjimky na trasách.', '/ai-assistant.html')
  add(bank, 'Bankovní párování', `Pohyby ke kontrole ${whole(bank)}.`,
    'Projdi nepřiřazené pohyby a zkontroluj návrhy párování.', '/liabilities.html?tab=bank')
  add(invoices, 'Dotazy k fakturám', `Otevřené dotazy ${whole(invoices)}.`,
    'Odpověz na otevřený dotaz u nejbližšího dokladu.', '/finance-ai.html?review=1')
  add(attachments, 'Přílohy ke kontrole', `Přílohy vyžadující kontrolu ${whole(attachments)}.`,
    'Ověř doklady, které potřebují ruční kontrolu.', '/finance-ai.html?review=1#invoicePanel')

  const missing = Object.entries({
    'provozní výjimky': dispatcher, 'servis a trasy': daily, 'docházka, spotřeba a prodeje': monitors,
    inventury: inventory, banka: bank, faktury: invoices, přílohy: attachments,
  }).filter(([, value]) => value == null).map(([label]) => label)
  const unavailable = missing.length ? `Teď se nepodařilo načíst ${missing.join(', ')}.` : ''
  const shown = items.slice(0, 3)
  const dateLabel = date.format(new Date(`${localDay}T12:00:00Z`))
  const subject = `Ranní přehled OLVENDU · ${dateLabel}`
  const headline = shown[0] ? shown[0].urgent ? 'Vyžaduje pozornost dnes' : 'Čím začít'
    : missing.length ? 'V dostupných kontrolách teď nic nečeká' : 'Dnes bez výjimek k řešení'
  const firstAction = shown[0]?.action || ''
  const rest = items.length > shown.length ? 'Další otevřené kontroly najdeš v AI asistentovi.' : ''
  const text = [
    subject, headline, firstAction, '',
    ...shown.flatMap(item => [`${item.area} — ${item.detail}`, new URL(item.href, appOrigin).href]),
    '', unavailable, rest, assistantHref,
  ].filter(Boolean).join('\n')
  const rows = shown.map(item =>
    `<li style="margin:0 0 12px"><strong>${escapeHtml(item.area)}</strong><br>${escapeHtml(item.detail)} <a href="${escapeHtml(new URL(item.href, appOrigin).href)}">Otevřít</a></li>`
  ).join('')
  const html = `<div style="font:15px/1.5 system-ui,sans-serif;color:#172033;max-width:560px;margin:0 auto;padding:16px">
    <p style="font-size:13px;font-weight:700;color:#9e1721">OLVEND · ${escapeHtml(dateLabel)}</p>
    <h1 style="font-size:25px;margin:6px 0">Ranní přehled</h1>
    <h2 style="font-size:17px;margin:16px 0 0">${escapeHtml(headline)}</h2>
    ${firstAction ? `<p style="margin:4px 0 12px">${escapeHtml(firstAction)}</p>` : ''}
    ${rows ? `<ul style="padding-left:22px;margin:14px 0">${rows}</ul>` : ''}
    ${unavailable ? `<p>${escapeHtml(unavailable)}</p>` : ''}
    ${rest ? `<p>${escapeHtml(rest)}</p>` : ''}
    <p><a href="${escapeHtml(assistantHref)}">Otevřít AI asistenta</a></p>
  </div>`
  return { subject, html, text, firstAction, focus: shown.map(item => item.area), missing }
}
