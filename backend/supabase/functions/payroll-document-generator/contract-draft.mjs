import { drawContractSignatureLines } from './signature-placement.mjs'

const filled = (value) => typeof value === 'string' && value.trim().length > 0
const isDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
const isNumber = (value) => value != null && value !== '' && Number.isFinite(Number(value))

export const draftTypes = {
  hpp: { label: 'Pracovní smlouva', documentType: 'employment_contract', legal: '§ 34' },
  dpp: { label: 'Dohoda o provedení práce', documentType: 'dpp', legal: '§ 75' },
}

export function missingContractDraftFields(source) {
  const missing = []
  if (!filled(source.name)) missing.push('jméno zaměstnance')
  if (!isDate(source.birth_date)) missing.push('datum narození')
  if (![source.street, source.city, source.postal_code, source.country_code].every(filled)) {
    missing.push('úplná adresa zaměstnance')
  }

  if (!filled(source.job_title)) missing.push('sjednaný druh práce')
  if (!filled(source.workplace)) missing.push('místo výkonu práce')
  if (!isDate(source.valid_from)) missing.push('den nástupu nebo začátek dohody')
  if (source.term === 'fixed') {
    if (!isDate(source.valid_to) || source.valid_to < source.valid_from) missing.push('platný konec doby určité')
  } else if (source.term !== 'indefinite' || source.valid_to) {
    missing.push('sjednaná doba trvání')
  }

  if (!Object.hasOwn(draftTypes, source.kind)) missing.push('typ pracovního vztahu')
  if (source.kind === 'hpp' && (!isNumber(source.weekly_hours) || source.weekly_hours <= 0 || source.weekly_hours > 40)) {
    missing.push('sjednaná týdenní pracovní doba')
  }
  if (source.kind === 'dpp' &&
      (!isNumber(source.dpp_max_hours) || !Number.isInteger(Number(source.dpp_max_hours)) ||
       source.dpp_max_hours < 1 || source.dpp_max_hours > 300)) {
    missing.push('sjednaný maximální rozsah DPP (1–300 hodin za kalendářní rok)')
  }

  if (!['monthly', 'hourly', 'task'].includes(source.pay_type) ||
      !isNumber(source.base_amount) || source.base_amount <= 0) missing.push('platný typ a výše odměny')
  if (source.pay_type === 'task' && !filled(source.work_description)) missing.push('popis úkolu pro úkolovou odměnu')
  if (!isDate(source.wage_effective_from) || source.wage_effective_from > source.valid_from) {
    missing.push('odměna platná při nástupu')
  }
  if (!isNumber(source.payday_day) || !Number.isInteger(Number(source.payday_day)) ||
      source.payday_day < 1 || source.payday_day > 31) missing.push('výplatní den')
  if (source.kind === 'dpp' && source.probation_until) missing.push('DPP bez zkušební doby')
  if (source.probation_until && source.probation_until < source.valid_from) missing.push('platný konec zkušební doby')
  return missing
}

const countryNames = new Intl.DisplayNames(['cs'], { type: 'region' })
function countryLabel(value) {
  const code = value.trim().toUpperCase()
  if (code === 'CZ' || code === 'CZE') return 'Česká republika'
  return /^(?:[A-Z]{2}|[0-9]{3})$/.test(code) ? countryNames.of(code) : value.trim()
}

const date = (value) => new Date(value + 'T12:00:00Z').toLocaleDateString('cs-CZ', { timeZone: 'UTC' })
const currency = new Intl.NumberFormat('cs-CZ', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
const monthPay = { monthly: 'měsíčně', hourly: 'za odpracovanou hodinu', task: 'za dokončení sjednaného úkolu' }

export function describeContractDraft(source, code) {
  const missing = missingContractDraftFields(source)
  if (missing.length) throw new Error('Doplňte: ' + missing.join(', '))
  const type = draftTypes[source.kind]
  const starts = date(source.valid_from)
  const duration = source.term === 'fixed' ? 'do ' + date(source.valid_to) : 'na dobu neurčitou'
  const term = source.term === 'fixed' ? `na dobu určitou od ${starts} do ${date(source.valid_to)}` : `na dobu neurčitou od ${starts}`
  const amount = `${currency.format(source.base_amount)} Kč hrubého ${monthPay[source.pay_type]}`
  const isDpp = source.kind === 'dpp'
  const work = [
    isDpp
      ? `Zaměstnanec se zavazuje osobně vykonávat sjednanou práci v druhu „${source.job_title}“. Dohoda se uzavírá ${term}.`
      : `Zaměstnavatel přijímá zaměstnance do pracovního poměru ${term}. Sjednaným dnem nástupu do práce je ${starts}. Sjednaný druh práce je „${source.job_title}“.`,
    source.work_description?.trim(),
    `Místem výkonu práce je ${source.workplace}.`,
  ].filter(Boolean)
  const hours = isDpp
    ? [
      `Sjednaný rozsah práce činí nejvýše ${source.dpp_max_hours} hodin za kalendářní rok. Součet doby práce ze všech DPP u téhož zaměstnavatele v jednom kalendářním roce nesmí přesáhnout 300 hodin.`,
      'Zaměstnavatel rozvrhne pracovní dobu písemně a seznámí zaměstnance s rozvrhem nebo jeho změnou nejpozději 3 dny před začátkem směny nebo období rozvrhu, pokud se smluvní strany nedohodnou na jiné době.',
    ]
    : [
      `Sjednaná týdenní pracovní doba činí ${source.weekly_hours} hodin. Pracovní dobu rozvrhuje zaměstnavatel podle zákoníku práce.`,
      source.probation_until ? `Zkušební doba se sjednává do ${date(source.probation_until)}.` : undefined,
    ].filter(Boolean)
  const pay = [
    `Za vykonanou práci náleží zaměstnanci ${isDpp ? 'odměna z dohody' : 'mzda'} ve výši ${amount}.`,
    `Pravidelným výplatním termínem je ${source.payday_day}. den následujícího kalendářního měsíce. Pokud tento den v měsíci není, připadá na jeho poslední den.`,
    'Právo na dovolenou a případné náhrady se posuzuje podle zákoníku práce a podmínek platných u zaměstnavatele.',
  ]
  const ending = [
    source.notice_terms?.trim(),
    isDpp ? 'Dohodu lze skončit způsoby podle § 77 zákoníku práce za podmínek platných pro sjednaný způsob skončení.'
      : 'Pracovní poměr lze skončit způsoby a za podmínek stanovených zákoníkem práce.',
    `Zaměstnavatel poskytne zaměstnanci případné další písemné informace podle ${isDpp ? '§ 77a' : '§ 37'} zákoníku práce v zákonné lhůtě.`,
  ].filter(Boolean)
  return {
    ...type, code, name: source.name, position: source.job_title, starts, duration, amount,
    address: `${source.street}, ${source.postal_code} ${source.city}, ${countryLabel(source.country_code)}`,
    birthDate: date(source.birth_date),
    sections: [
      [isDpp ? 'Sjednaná práce a místo výkonu' : 'Druh práce, nástup a místo výkonu', work],
      ['Pracovní doba', hours],
      [isDpp ? 'Odměna a výplata' : 'Mzda a výplata', pay],
      ['Další ustanovení', ending],
    ],
  }
}

const scheduleDescriptions = {
  regular: 'rovnoměrně',
  irregular: 'nerovnoměrně',
  individual: 'podle individuálního rozvrhu',
}

export function missingEmploymentInformationFields(source) {
  const missing = missingContractDraftFields(source)
  if (!filled(source.collective_agreement)) missing.push('kolektivní smlouva a její smluvní strany, nebo údaj, že se žádná nevztahuje')
  if (!filled(source.social_security_authority)) missing.push('orgán sociálního zabezpečení')
  if (!['bank', 'cash'].includes(source.payment_method)) missing.push('způsob výplaty v osobní kartě')
  if (source.kind === 'dpp' && (!isNumber(source.expected_weekly_hours) || source.expected_weekly_hours <= 0 ||
      source.expected_weekly_hours > Math.min(40, source.dpp_max_hours || 40))) {
    missing.push('předpokládaný počet hodin DPP týdně')
  }
  if (source.kind === 'hpp') {
    if (!Object.hasOwn(scheduleDescriptions, source.work_pattern)) missing.push('způsob rozvržení pracovní doby')
    if (source.work_pattern === 'irregular') {
      const limit = /^(?:žádná|žádný|ne|bez kolektivní smlouvy)$/i.test(source.collective_agreement?.trim() || '') ? 26 : 52
      if (!Number.isInteger(Number(source.averaging_weeks)) || source.averaging_weeks < 1 || source.averaging_weeks > limit) {
        missing.push(`vyrovnávací období v rozsahu 1 až ${limit} týdnů`)
      }
    }
  }
  return missing
}

export function describeEmploymentInformation(source, code) {
  const missing = missingEmploymentInformationFields(source)
  if (missing.length) throw new Error('Doplňte: ' + missing.join(', '))
  const contract = describeContractDraft(source, code)
  const dpp = source.kind === 'dpp'
  const section = dpp ? '§ 77a' : '§ 37'
  const label = dpp ? 'Informace o podmínkách DPP' : 'Informace o obsahu pracovního poměru'
  const job = [
    `Druh sjednané práce je „${source.job_title}“. Místem výkonu práce je ${source.workplace}.`,
    source.work_description?.trim(),
    `Podmínky platí od ${contract.starts}. Pracovní vztah je sjednán ${contract.duration}.`,
    !dpp && source.probation_until
      ? `Zkušební doba je sjednaná do ${date(source.probation_until)}. Její podmínky, případné prodloužení a zrušení pracovního poměru ve zkušební době upravují § 35 a § 66 zákoníku práce.`
      : null,
  ].filter(Boolean)
  const workTime = dpp ? [
    `Předpokládaný rozsah pracovní doby je ${source.expected_weekly_hours} hodin týdně. Sjednané roční maximum činí ${source.dpp_max_hours} hodin a do zákonného limitu 300 hodin se počítá práce na všech DPP u OLMIKY podle § 75 zákoníku práce.`,
    'Směny rozvrhuje zaměstnavatel písemně podle provozní potřeby a seznamuje s nimi zaměstnance alespoň 3 dny předem, pokud nebyla sjednána jiná doba (§ 74 odst. 2 zákoníku práce). Vyrovnávací období podle § 76 odst. 3 se vztahuje na DPČ.',
  ] : [
    `Týdenní pracovní doba tohoto úvazku činí ${source.weekly_hours} hodin a rozvrhuje se ${scheduleDescriptions[source.work_pattern]}.`,
    source.work_pattern === 'irregular' ? `Vyrovnávací období trvá ${source.averaging_weeks} týdnů.` : null,
    'Stanovená týdenní pracovní doba, rozvrh směn a seznámení s rozvrhem se řídí § 79 až 84 zákoníku práce. Rozsah a podmínky nařízené i dohodnuté práce přesčas stanoví § 93 zákoníku práce.',
  ].filter(Boolean)
  workTime.push('Přestávky v práci a případnou přiměřenou dobu na oddech a jídlo upravuje § 88 zákoníku práce. Minimální denní a týdenní odpočinek stanoví § 90 až 92 zákoníku práce.')
  const pay = [
    `${dpp ? 'Odměna z dohody' : 'Mzda'} sjednaná pro tento vztah činí ${contract.amount}. Splatnost a výplatu upravují ${dpp ? '§ 141, § 142 a § 144' : '§ 141 a § 142'} zákoníku práce. Pravidelný termín je ${source.payday_day}. den následujícího kalendářního měsíce, případně jeho poslední den u kratšího měsíce.`,
    source.payment_method === 'bank'
      ? 'Výplata probíhá bezhotovostně na účet určený zaměstnancem podle § 142 zákoníku práce.'
      : 'Výplata probíhá v hotovosti na pracovišti v pracovní době, není-li dohodnuto jiné místo nebo jiná doba podle § 142 odst. 4 zákoníku práce.',
  ]
  const leave = []
  if (dpp) {
    leave.push('Při nepřetržitém trvání dohody alespoň 28 kalendářních dnů se pro nárok na dovolenou posuzuje také splnění alespoň čtyřnásobku fiktivní týdenní pracovní doby. Pro tento výpočet činí fiktivní týdenní pracovní doba 20 hodin (§ 77 odst. 8 a § 213 zákoníku práce).')
  } else if (isNumber(source.vacation_hours) && source.vacation_hours >= 4 * source.weekly_hours) {
    leave.push(`Evidovaná dovolená za celý rok při uvedeném úvazku činí ${source.vacation_hours} hodin. Délka skutečného nároku se stanoví podle započitatelné doby.`)
  }
  leave.push('Roční výměru v týdnech, určení nároku v hodinách a pravidla čerpání stanoví § 211 až 223 zákoníku práce.')
  const ending = dpp
    ? 'Pokud není sjednán jiný postup, lze právní vztah skončit písemnou dohodou ke sjednanému dni nebo písemnou výpovědí doručenou druhé straně. Výpovědní doba činí 15 dnů a začíná dnem doručení. Okamžité zrušení lze sjednat jen ze zákonných důvodů (§ 77 odst. 5 a 6 zákoníku práce).'
    : 'Pracovní poměr se rozvazuje způsobem podle § 48 až 73a zákoníku práce. Výpověď vyžaduje písemnou formu a doručení. Běh, délku výpovědní doby a výjimky stanoví zejména § 50 a § 51 zákoníku práce.'
  const collective = /^(?:žádná|žádný|ne|bez kolektivní smlouvy)$/i.test(source.collective_agreement.trim())
    ? 'Na tento vztah se nevztahuje kolektivní smlouva.'
    : `Kolektivní smlouva a její smluvní strany: ${source.collective_agreement.trim()}`
  return {
    ...contract, label, shortLabel: dpp ? 'DPP' : 'HPP',
    subtitle: `Písemná informace zaměstnavatele podle ${section} zákoníku práce`,
    intro: `Příloha k dokumentu ${code}. Podmínky jsou převzaty z evidovaného pracovního vztahu.`,
    information: true,
    sections: [
      ['Práce, místo výkonu a trvání', job],
      ['Pracovní doba, rozvrh a odpočinek', workTime],
      [dpp ? 'Odměna, splatnost a výplata' : 'Mzda, splatnost a výplata', pay],
      ['Dovolená', leave],
      ['Skončení pracovního vztahu', [ending, source.notice_terms?.trim()].filter(Boolean)],
      ['Odborný rozvoj, kolektivní smlouva a pojištění', [
        source.development?.trim() || 'Odborný rozvoj, pokud jej zaměstnavatel zabezpečuje, se řídí § 227 až 235 zákoníku práce.',
        collective,
        `Orgán sociálního zabezpečení pro tento vztah: ${source.social_security_authority.trim()}. Pojistné se odvádí při splnění podmínek účasti na pojištění.`,
      ]],
    ],
  }
}

export async function renderContractDraft(model, { PDFDocument, rgb, fontkit, fonts, logo, company }) {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const regular = await doc.embedFont(fonts.regular, { subset: true })
  const bold = await doc.embedFont(fonts.bold, { subset: true })
  const mark = await doc.embedPng(logo)
  const paper = [595.28, 841.89]
  const left = 49
  const right = paper[0] - left
  const width = right - left
  const ink = rgb(.075, .09, .12)
  const muted = rgb(.32, .36, .44)
  const red = rgb(.69, .05, .11)
  const border = rgb(.83, .85, .89)
  const neutral = rgb(.953, .958, .967)
  const rosy = rgb(.988, .95, .955)
  const white = rgb(1, 1, 1)
  let page
  let y

  function text(value, x, baseline, size = 10.6, font = regular, color = ink) {
    page.drawText(value, { x, y: baseline, size, font, color })
  }

  function breakLines(value, maxWidth, font = regular, size = 10.6) {
    const lines = []
    let line = ''
    for (const word of value.trim().split(/\s+/)) {
      let next = line ? line + ' ' + word : word
      if (font.widthOfTextAtSize(next, size) <= maxWidth) {
        line = next
        continue
      }
      if (line) lines.push(line)
      next = word
      let part = ''
      for (const letter of next) {
        if (font.widthOfTextAtSize(part + letter, size) > maxWidth) {
          lines.push(part)
          part = ''
        }
        part += letter
      }
      line = part
    }
    if (line) lines.push(line)
    return lines
  }

  function rule(x, end, baseline, color = border) {
    page.drawLine({ start: { x, y: baseline }, end: { x: end, y: baseline }, thickness: .7, color })
  }

  function newPage() {
    page = doc.addPage(paper)
    const scaled = mark.scaleToFit(125, 35)
    page.drawImage(mark, { x: left, y: 778, ...scaled })
    const label = 'PERSONÁLNÍ DOKUMENTACE'
    text(label, right - bold.widthOfTextAtSize(label, 9), 802, 9, bold, red)
    const reference = `${model.code}  ·  ${company.name}  ·  IČO ${company.ico}`
    text(reference, right - regular.widthOfTextAtSize(reference, 9), 789, 9, regular, muted)
    rule(left, right, 767)
    y = 742
  }

  function room(points) {
    if (y - points < 62) newPage()
  }

  function writeLines(value, { x = left, maxWidth = right - x, size = 10.6, font = regular, color = ink } = {}) {
    for (const line of breakLines(value, maxWidth, font, size)) {
      room(size * 1.31)
      text(line, x, y, size, font, color)
      y -= size * 1.31
    }
  }

  function cells(items, fill) {
    const size = width / items.length
    const values = items.map(([, value]) => breakLines(value, size - 20, bold, 11))
    const height = 28 + Math.max(...values.map((lines) => lines.length)) * 14
    room(height)
    for (const [index, [label]] of items.entries()) {
      const x = left + index * size
      page.drawRectangle({ x, y: y - height, width: size, height, color: fill, borderColor: border, borderWidth: .6 })
      text(label, x + 10, y - 14, 8, bold, muted)
      values[index].forEach((line, n) => text(line, x + 10, y - 29 - 14 * n, 11, bold))
    }
    y -= height + 16
  }

  function party(label, partyName, details) {
    const x = left + 106
    const lines = details.flatMap((detail) => breakLines(detail, right - x - 12))
    const names = breakLines(partyName, right - x - 12, bold)
    const height = 14 * (lines.length + names.length) + 15
    room(height)
    page.drawRectangle({ x: left, y: y - height, width, height, borderColor: border, borderWidth: .6 })
    page.drawRectangle({ x: left, y: y - height, width: 94, height, color: ink })
    text(label, left + 10, y - height / 2 - 3, 8, bold, white)
    for (const [index, line] of [...names, ...lines].entries()) text(line, x, y - 16 - 14 * index, 10.6, index < names.length ? bold : regular)
    y -= height
  }

  newPage()
  text(model.shortLabel || (model.legal === '§ 34' ? 'HPP' : 'DPP'), left, y, 10, bold, red)
  y -= 28
  writeLines(model.label, { size: 26, font: bold })
  writeLines(model.subtitle || model.position, { size: 12, color: muted })
  y -= 15
  cells([[model.information ? 'SOUVISEJÍCÍ SMLOUVA' : 'DOKUMENT', model.code], ['VYDÁNÍ', model.edition || '1.0'], ['ZAČÁTEK', model.starts]], neutral)
  text('SMLUVNÍ STRANY', left, y, 9, bold, red)
  y -= 10
  const representatives = model.representatives
  const employerDetails = [company.registeredAddress, 'IČO ' + company.ico, 'Krajský soud v Brně, oddíl C, vložka 90740']
  if (representatives) {
    employerDetails.push(
      'Za zaměstnavatele jednají',
      `${representatives.employer_chair.name}, předseda sboru jednatelů`,
      `${representatives.employer_director.name}, jednatel`,
    )
  }
  party('ZAMĚSTNAVATEL', company.name, employerDetails)
  party('ZAMĚSTNANEC', model.name, model.information ? [model.position] : ['Datum narození ' + model.birthDate, model.address])
  y -= 18
  text('SJEDNANÉ PODMÍNKY', left, y, 9, bold, red)
  y -= 9
  cells([['HRUBÁ ODMĚNA', model.amount], ['DOBA TRVÁNÍ', model.duration]], rosy)
  writeLines(model.intro || `Zaměstnavatel a zaměstnanec uzavírají tento dokument podle ${model.legal} zákoníku práce.`)
  y -= 13

  for (const [index, [heading, paragraphs]] of model.sections.entries()) {
    room(72)
    text(String(index + 1).padStart(2, '0'), left, y, 11, bold, red)
    writeLines(heading, { x: left + 28, size: 13, font: bold })
    y -= 7
    for (const [paragraphIndex, paragraph] of paragraphs.entries()) {
      room(32)
      text(`${index + 1}.${paragraphIndex + 1}`, left, y, 9, bold, red)
      writeLines(paragraph, { x: left + 28 })
      y -= 7
    }
    y -= 9
  }

  let signaturePlacements
  if (!model.information) {
    room(88)
    const pageIndex = doc.getPageCount() - 1
    const names = representatives && {
      employer_chair: representatives.employer_chair.name,
      employer_director: representatives.employer_director.name,
      employee: model.name,
    }
    signaturePlacements = drawContractSignatureLines(page, pageIndex, left, right, y - 51, regular, muted, names, bold, ink)
  }

  const pages = doc.getPages()
  for (const [index, target] of pages.entries()) {
    page = target
    rule(left, right, 45)
    text(`${company.name}  ·  ${model.code}  ·  vydání ${model.edition || '1.0'}`, left, 30, 8.5, regular, muted)
    const count = `${index + 1} / ${pages.length}`
    text(count, right - regular.widthOfTextAtSize(count, 8.5), 30, 8.5, regular, muted)
  }

  doc.setTitle(`${model.code} · ${model.label}`)
  doc.setAuthor(company.name)
  return { bytes: await doc.save({ useObjectStreams: false }), signaturePlacements }
}
