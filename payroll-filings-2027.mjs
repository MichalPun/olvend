import { aggregatePayroll2027 } from './payroll-settlement-2027.mjs'

const xml = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c])
const element = (name, value) => `<${name}>${xml(value)}</${name}>`

export const healthFilingFormats = Object.freeze({
  '111': Object.freeze({
    name: 'VZP', portal: 'https://point.vzp.cz/',
    source: 'https://www.vzp.cz/platci/informace/povinnosti-platcu-metodika/3-8-predavani-dat-pres-portal-vzp',
    namespaces: { ppz: 'http://vzp.cz/prehledPlatbyZamestnavatele/11', hoz: 'http://vzp.cz/hromadneOznameniZamestnavatele/4' },
    eventTag: 'zmenaZamestnance', codeTag: 'kodZmeny',
  }),
  '205': Object.freeze({
    name: 'ČPZP', dataBox: 'mk5ab8i', portal: 'https://portal.cpzp.cz/',
    source: 'https://www.cpzp.cz/povinna-elektronicka-komunikace',
    namespaces: { ppz: 'http://xmlns.vzp.cz/PrehledPlatbyZamestnavatele/v1', hoz: 'http://xmlns.vzp.cz/hromadneOznameniZamestnavatele/v1' },
    eventTag: 'zmenaZamestance', codeTag: 'kodzmeny',
  }),
})

export const healthEventCodes = Object.freeze({
  P: 'Přihlášení zaměstnance', O: 'Odhlášení zaměstnance', Q: 'Jednodenní zaměstnání',
  A: 'Nástup občana EU s přiděleným číslem pojištěnce', E: 'První přihlášení občana EU',
  C: 'První přihlášení cizince mimo EU bez trvalého pobytu v ČR',
  M: 'Zahájení mateřské nebo rodičovské dovolené', U: 'Ukončení mateřské nebo rodičovské dovolené',
  X: 'Oprava čísla pojištěnce', Y: 'Oprava data přihlášení', Z: 'Oprava data odhlášení',
})

const monthPattern = /^2027-(0[1-9]|1[0-2])$/
const validText = (value, limit, required = true) => typeof value === 'string' &&
  (!required || Boolean(value.trim())) && Array.from(value).length <= limit &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(value)

function formatFor(insurerCode) {
  const format = Object.hasOwn(healthFilingFormats, insurerCode) ? healthFilingFormats[insurerCode] : null
  if (!format) throw new RangeError('Pro tuto pojišťovnu zatím použijte její oficiální formulář.')
  return format
}

function payerElement(payer) {
  if (!/^\d{10}$/.test(payer.number) || !validText(payer.name, 80) || !validText(payer.houseNumber, 60) ||
      !validText(payer.street ?? '', 60, false) || !validText(payer.city, 60) || !/^\d{5}$/.test(payer.postalCode)) {
    throw new TypeError('Ověřte desetimístné číslo plátce, název a úplnou adresu.')
  }
  return `<identifikaceZamestnavatele>
    ${element('identifikacniCisloPlatce', payer.number)}
    ${element('nazevPlatce', payer.name.trim())}
    ${element('adresaPlatceUlice', payer.street?.trim() || '')}
    ${element('adresaPlatceCisloPopisneOrientacni', payer.houseNumber.trim())}
    ${element('adresaPlatcePsc', payer.postalCode)}
    ${element('adresaPlatceObec', payer.city.trim())}
  </identifikaceZamestnavatele>`
}

// § 5 zákona č. 592/1992 Sb., posun na následující pracovní den podle VZP.
const nonWorkingDays = new Set(['2027-01-01', '2027-03-26', '2027-03-29', '2027-05-01', '2027-05-08',
  '2027-07-05', '2027-07-06', '2027-09-28', '2027-10-28', '2027-11-17', '2027-12-24',
  '2027-12-25', '2027-12-26', '2028-01-01'])

export function healthPaymentDueDate2027(month) {
  if (!monthPattern.test(month)) throw new TypeError('Ověřte období zdravotního pojištění.')
  const [year, monthNumber] = month.split('-').map(Number)
  const date = new Date(Date.UTC(year, monthNumber, 20))
  while ([0, 6].includes(date.getUTCDay()) || nonWorkingDays.has(date.toISOString().slice(0, 10))) {
    date.setUTCDate(date.getUTCDate() + 1)
  }
  return date.toISOString().slice(0, 10)
}

export function healthPaymentOverview2027({ month, insurerCode, payerNumber, settlements }) {
  if (!/^\d{10}$/.test(payerNumber)) throw new TypeError('Doplňte desetimístné číslo plátce.')
  const totals = healthPpzTotals2027({ month, insurerCode, settlements })
  return { month, insurerCode, payerNumber, dueDate: healthPaymentDueDate2027(month),
    employeeCount: totals.count, assessmentBaseCzk: (totals.baseCents / 100).toFixed(2), premiumCzk: totals.contributions }
}

export function healthPpzTotals2027({ month, insurerCode, settlements }) {
  if (!monthPattern.test(month)) throw new TypeError('Ověřte období hlášení.')
  if (!settlements.length || new Set(settlements.map((row) => row.employeeId)).size !== settlements.length ||
      settlements.some((row) => !row.employeeId || row.insurerCode !== insurerCode || row.settlement.month !== month)) {
    throw new TypeError('Přehled vyžaduje právě jeden výsledek osoby za daný měsíc a stejnou pojišťovnu.')
  }
  const covered = settlements.filter(({ settlement }) => settlement.details.some((row) => row.healthInsured))
  if (!covered.length) throw new RangeError('Chybí pojištěné osoby pro přehled.')
  if (covered.some(({ settlement }) => !Number.isSafeInteger(settlement.healthBaseCents) || settlement.healthBaseCents < 0 ||
      !Number.isSafeInteger(settlement.healthTotalCzk) || settlement.healthTotalCzk < 0)) {
    throw new RangeError('Přehled vyžaduje ověřené vyměřovací základy a pojistné.')
  }
  return covered.reduce((totals, { settlement }) => ({
    count: totals.count + 1,
    baseCents: totals.baseCents + settlement.healthBaseCents,
    contributions: totals.contributions + settlement.healthTotalCzk,
  }), { count: 0, baseCents: 0, contributions: 0 })
}

export function createHealthPpz2027({ month, insurerCode, payer, settlements, type = 'radny' }) {
  const format = formatFor(insurerCode)
  if (!['radny', 'opravny'].includes(type)) throw new TypeError('Zvolte řádný nebo opravný přehled.')
  const { count, baseCents, contributions } = healthPpzTotals2027({ month, insurerCode, settlements })
  const [year, monthNumber] = month.split('-').map(Number)
  return `<?xml version="1.0" encoding="UTF-8"?>
<prehledPlatbyZamestnavatele xmlns="${format.namespaces.ppz}">
  ${element('identifikacePredmetuPodaniText', 'Přehled platby zaměstnavatele pro ZP 2026+')}
  ${element('identifikacePredmetuPodaniKod', '1079e224-84f4-46e4-99e8-6095bd282301')}
  ${element('kodZdravotniPojistovny', insurerCode)}
  ${element('typPrehledu', type)}
  ${payerElement(payer)}
  <udajePlatby>
    ${element('mesicHlaseni', monthNumber)}
    ${element('rokHlaseni', year)}
    ${element('pocetZamestnancu', count)}
    ${element('soucetZakladuPojistneho', (baseCents / 100).toFixed(2))}
    ${element('soucetPojistneho', contributions)}
  </udajePlatby>
</prehledPlatbyZamestnavatele>`
}

export function createHealthHoz2027({ insurerCode, payer, events }) {
  const format = formatFor(insurerCode)
  if (!events.length || events.some((event) => {
    const date = new Date(event.date + 'T00:00:00Z')
    return !Object.hasOwn(healthEventCodes, event.code) || !/^2027-\d{2}-\d{2}$/.test(event.date) ||
      !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== event.date ||
      !/^(?:\d{9,10}|[MZ]\d{8})$/.test(event.insuranceNumber) ||
      !validText(event.firstName, 60) || !validText(event.lastName, 60) ||
      (event.street || event.city || event.postalCode) &&
        (!validText(event.street ?? '', 60, false) || !validText(event.city, 60) || !/^\d{5}$/.test(event.postalCode))
  })) throw new TypeError('Ověřte kód a datum změny, jméno a číslo pojištěnce. Volitelná adresa vyžaduje obec a PSČ.')
  const keys = new Set(events.map((event) => `${event.insuranceNumber}:${event.code}:${event.date}`))
  if (keys.size !== events.length) throw new TypeError('Oznámení obsahuje duplicitní pojistnou událost.')
  const rows = events.map((event) => `
    <${format.eventTag}>
      ${element(format.codeTag, event.code)}
      ${element('datumZmeny', event.date)}
      ${element('cisloPojistence', event.insuranceNumber)}
      ${element('jmeno', event.firstName.trim())}
      ${element('prijmeni', event.lastName.trim())}
      ${event.city ? `<adresa>${event.street ? element('ulice', event.street) : ''}${element('obec', event.city)}${element('psc', event.postalCode)}</adresa>` : ''}
    </${format.eventTag}>`)
  return `<?xml version="1.0" encoding="UTF-8"?>
<hromadneOznameniZamestnavatele xmlns="${format.namespaces.hoz}">
  ${element('identifikacePredmetuPodaniText', 'Hromadné oznámení zaměstnavatele 2026+')}
  ${element('identifikacePredmetuPodaniKod', '882b97d9-3a41-4552-887b-3942ae92c3ea')}
  ${element('kodZdravotniPojistovny', insurerCode)}
  ${payerElement(payer)}
  <seznamZmenZamestnancu>${rows.join('')}
  </seznamZmenZamestnancu>
</hromadneOznameniZamestnavatele>`
}

export function createVzpPpz2027(options) {
  return createHealthPpz2027({ ...options, insurerCode: '111' })
}

export function createVzpHoz2027(options) {
  return createHealthHoz2027({ ...options, insurerCode: '111' })
}

// Kontrolní podklad má pouze údaje vypočtené mzdovým modulem. Postup validace
// plného JMHZ vyžaduje doplnění identifikace a povinných nemzdových atributů.
export function createJmhzCalculationData2027({ month, settlements }) {
  if (!/^2027-(0[1-9]|1[0-2])$/.test(month) || settlements.some((row) => row.settlement.month !== month)) {
    throw new TypeError('Výsledky patří do různých mzdových období.')
  }
  return {
    month,
    schemaVersion: '1.5.0.4',
    purpose: 'calculation-data',
    totals: aggregatePayroll2027(settlements),
    employees: settlements.map(({ employeeId, settlement, registrationByContract = {} }) => ({
      employeeId,
      regularTaxBaseCzk: settlement.tax.regularBaseCzk,
      ordinaryTaxCzk: settlement.tax.regularAdvanceCzk,
      separateTaxCzk: settlement.tax.separateDppAdvanceCzk + settlement.tax.separateOtherAdvanceCzk,
      socialBaseCents: settlement.socialBaseCents,
      sickPayCents:settlement.sickPayCents ?? 0,
      mealAllowanceExemptCents:settlement.mealAllowance?.exemptCents ?? 0,
      mealAllowanceTaxableCents:settlement.mealAllowance?.taxableCents ?? 0,
      otherExemptCashCents:(settlement.exemptIncome || []).reduce((total,entry)=>total+entry.amountCents,0),
      contracts: settlement.details.map((contract) => ({
        contractId: contract.id,
        employmentId: registrationByContract[contract.id] || null,
        kind: contract.kind,
        grossCents: contract.grossCents,
        vacationMinutes: contract.vacationMinutes,
        sickMinutes:contract.sickMinutes ?? 0,
        sickPayCents:contract.sickPayCents ?? 0,
      })),
    })),
  }
}
