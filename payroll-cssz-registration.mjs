import { filingSchemas, readFilingXml } from './payroll-jmhz-2027.mjs?v=payroll-registration'

const boundary = '2027-01-01'
const activityPatterns = { hpp: /^[1-9]$/, dpp: /^(?:[T-Z]|Z[A-C])$/, dpc: /^[A-J]$/, executive: /^S$/ }
const flag = /^[AN]$/
const datePattern = /^\d{4}-\d\d-\d\d$/
const idPattern = /^\d{1,22}$/
const oicPattern = /^\d{10}$/
const payerPattern = /^\d{10}$/
const xmlEscape = (value) => String(value).replace(/[&<>"']/g, (char) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char])

function element(tag, attributes = {}, children = []) {
  const values = Object.entries(attributes).filter(([, value]) => value != null && value !== '')
  const attrs = values.map(([key, value]) => ` ${key}="${xmlEscape(value)}"`).join('')
  return children.length ? `<${tag}${attrs}>${children.join('')}</${tag}>` : `<${tag}${attrs}/>`
}

const text = (value) => String(value ?? '').trim()
const nationalId = (value) => text(value).replace(/[\s/]/g, '')
const cz = (value) => /^(?:cz|ces|cesko|ceska republika)$/i.test(text(value).normalize('NFD').replace(/\p{M}/gu, ''))
const day = (value) => datePattern.test(value) && new Date(value).toJSON()?.slice(0, 10) === value
const dayDifference = (later, earlier) => (Date.parse(later) - Date.parse(earlier)) / 86400000
export const registrationKind = { hpp: 'HPP', dpp: 'DPP', dpc: 'DPČ', executive: 'Výkon funkce' }

function address(profile) {
  const match = /^(.*?)\s*(\d{1,4})(?:\/(\d{1,4}[A-Za-z]?))?$/.exec(text(profile.street))
  if (!match || !profile.city || !cz(profile.country_code)) return null
  const pnu = text(profile.postal_code).replace(/\s/g, '')
  if (!/^\d{5}$/.test(pnu)) return null
  return { str: match[1].trim(), num: match[2], onum: match[3], pnu, cit: profile.city, cnt: 'CZ' }
}

function gender(profile, bno) {
  if (profile.gender === 'male') return 'M'
  if (profile.gender === 'female') return 'Ž'
  if (profile.gender || !day(profile.birth_date) || !/^\d{9,10}$/.test(bno)) return ''
  const [, month, date] = profile.birth_date.split('-').map(Number)
  if (Number(bno.slice(4, 6)) !== date) return ''
  const bnoMonth = Number(bno.slice(2, 4))
  if (bnoMonth === month || bnoMonth === month + 20) return 'M'
  return bnoMonth === month + 50 || bnoMonth === month + 70 ? 'Ž' : ''
}

export function estimateNkpz(contract, contracts) {
  const term = { indefinite: '1', fixed: '2' }
  const ordinary = { hpp: '111', dpp: '122', dpc: '121' }
  if (contract.employment_kind !== 'executive') {
    const suffix = term[contract.contract_term]
    return suffix && ordinary[contract.employment_kind] ? ordinary[contract.employment_kind] + suffix : ''
  }
  const hpp = contracts.filter(row => row.employment_kind === 'hpp' && row.employee_id === contract.employee_id &&
    row.current_version && row.record_state === 'locked' && row.signed_on &&
    row.valid_from <= contract.valid_from && (!row.valid_to || row.valid_to >= contract.valid_from))
  if (!hpp.length) return '2210'
  return hpp.length === 1 ? estimateNkpz(hpp[0], []) : ''
}

export function readCsszExport(source) {
  const root = readFilingXml(source).documentElement
  if (root.localName !== 'ExportZamestnancu') throw new Error('Zvolte XML export ze služby Seznam zaměstnanců ČSSZ.')
  const records = Array.from(root.children).flatMap(node =>
    node.localName === 'Zamestnanci' ? Array.from(node.children) : [node])
  return records.filter(row => row.localName === 'Zamestnanec').map(row => {
    const fields = Object.fromEntries(Array.from(row.children).map(child => [child.localName, child.textContent.trim()]))
    return { payer: fields.VariabilniSymbol, nationalId: nationalId(fields.RodneCislo), date: fields.PojistnyVztahOd,
      end: fields.PojistnyVztahDo || '', activity: fields.KodDruhuCinnosti,
      id: fields.IdZamestnani, oic: fields.OIC }
  })
}

export function officialMatch(rows, { profile, contract, input, action }) {
  const matches = rows.filter(row => row.payer === input.payer && row.nationalId === nationalId(profile.national_id) &&
    row.activity === input.activity && idPattern.test(row.id || '') && oicPattern.test(row.oic || '') &&
    (action === 'end' ? row.id === contract.jmhz_employment_id : row.date === input.eventDate))
  if (matches.length !== 1) throw new Error(matches.length
    ? 'Export obsahuje více shodných vztahů. Zkontrolujte kód činnosti a datum.'
    : 'V exportu chybí jednoznačná shoda osoby, zaměstnavatele, druhu činnosti a vztahu.')
  if (action === 'end' && matches[0].end !== contract.valid_to) throw new Error('Export zatím nepotvrzuje datum skončení tohoto vztahu.')
  return matches[0]
}

export function registrationXml({ action, employee, contract, profile, input, today, knownOic, previousVersions = false }) {
  const start = action === 'start'
  const actualDate = start ? input.eventDate : contract.valid_to
  const kind = contract.employment_kind
  const occupationCode = contract.cz_isco_code || input.czIsco
  const bno = nationalId(profile.national_id)
  const missing = []
  const check = (condition, label) => { if (!condition) missing.push(label) }
  const addressFields = address(profile)
  const sex = gender(profile, bno)
  const dated = day(actualDate) && day(today)
  check(action === 'start' || action === 'end', 'zvolte typ podání')
  check(input.company, 'doplňte název zaměstnavatele')
  check(payerPattern.test(input.payer), 'doplňte desetimístný variabilní symbol ČSSZ')
  check(/^\d{3}$/.test(input.office), 'doplňte třímístný kód pracoviště ČSSZ')
  check(activityPatterns[kind]?.test(input.activity), 'zvolte kód činnosti podle registru ČSSZ')
  check(contract.current_version && contract.record_state === 'locked', 'uzamkněte aktuální verzi vztahu')
  check(dated, start ? 'potvrďte den nástupu' : 'doplňte datum skončení vztahu na mzdové kartě')
  if (start) {
    check(!contract.jmhz_employment_id && !previousVersions, 'tento vztah už má ID nebo je dodatkem ke staršímu vztahu')
    check(contract.status !== 'ended', 'nástup k ukončenému úvazku zpracujte individuálně v ePortálu')
    check(day(contract.valid_from) && contract.valid_from >= boundary && dated && actualDate >= boundary,
      'tvorba přihlášky podporuje nástupy od 1. 1. 2027')
    check(dated && dayDifference(actualDate, today) <= 8 && today >= '2026-12-24',
      'XML lze vytvořit nejdříve 8 dnů před nástupem a od 24. 12. 2026')
    check(profile.data_verified_at, 'ověřte osobní údaje na mzdové kartě')
    check(cz(profile.citizenship_code) && cz(profile.tax_residency_code) && cz(profile.country_code),
      'cizí státní občanství, daňovou rezidenci nebo adresu vyřiďte v ePortálu')
    check(/^\d{9,10}$/.test(bno) && day(profile.birth_date) && profile.place_of_birth &&
      profile.birth_surname && cz(profile.country_of_birth_code) && sex, 'zkontrolujte rodné číslo a údaje o narození')
    check(addressFields, 'zkontrolujte trvalou adresu včetně čísla popisného a PSČ')
    check(/^\d{3}$/.test(profile.health_insurer_code || ''), 'doplňte kód zdravotní pojišťovny')
    check(employee.name && employee.surname, 'doplňte jméno a příjmení')
    check(contract.job_title && /^\d{5}$/.test(occupationCode || ''), 'doplňte pozici a kód CZ-ISCO')
    check(/^\d{4}$/.test(input.nkpz), 'doplňte kód postavení v zaměstnání (NKPZ)')
    check(/^[1-4]$/.test(input.workmode) && flag.test(input.continuous), 'doplňte pracovní režim a nepřetržitý provoz')
    check(flag.test(input.lead), 'potvrďte, zda jde o vedoucího zaměstnance')
    check(input.workplace && input.municipality && /^\d{6}$/.test(input.municipalityCode),
      'doplňte místo výkonu práce, obec a kód obce')
    check(kind === 'dpp' || kind === 'dpc' || /^[A-TVZ]$/.test(input.education), 'doplňte nejvyšší vzdělání (KKOV)')
    check(profile.pension_recipient === false, 'případ s důchodem nebo neověřeným důchodovým stavem zpracujte v ePortálu')
    check(!knownOic || oicPattern.test(knownOic), 'zkontrolujte existující osobní číslo OIČ')
    check(input.reviewed === 'yes', 'potvrďte datum nástupu, kód činnosti a české právní předpisy')
  } else {
    check(dated && actualDate >= '2026-07-01' && actualDate <= today, 'odhlášku lze vytvořit po skutečném skončení vztahu od 1. 7. 2026')
    check(idPattern.test(contract.jmhz_employment_id || '') && oicPattern.test(knownOic || ''),
      'načtěte ID zaměstnání a OIČ z exportu ČSSZ')
    check(['death', 'exempt', 'insured'].includes(input.endType), 'doplňte podklady k ukončení')
    check(input.reviewed === 'yes', 'potvrďte skutečné skončení vztahu a evidovaný kód činnosti')
    if (input.endType === 'insured') {
      check(/^[1-9]\d{0,9}$/.test(input.averageNet), 'doplňte průměrný čistý výdělek v celých Kč')
      check(kind === 'executive' || /^[1-9]\d{0,2}$/.test(input.terminationCode), 'doplňte kód důvodu skončení')
      check(day(input.insuranceFrom) && day(input.insuranceTo) && input.insuranceFrom <= input.insuranceTo &&
        input.insuranceTo <= actualDate, 'doplňte období účasti na důchodovém pojištění')
      check(input.simpleEnd === 'yes', 'potvrďte souvislé období pojištění bez odstupného a obdobných plnění')
    }
  }
  if (missing.length) return { missing }

  const company = element('comp', { vs: input.payer, nam: input.company })
  const kindKey = actualDate < boundary ? 'reg2026' : 'reg'
  const children = []
  if (start) {
    children.push(element('client', { bno, ikmpsv: knownOic }, [
      element('name', { fir: employee.name, sur: employee.surname }),
      element('birth', { dat: profile.birth_date, nam: profile.birth_surname, cit: profile.place_of_birth, stat: 'CZ' }),
      element('stat', { mal: sex, cnt: 'CZ' }),
      element('adr', addressFields),
      element('taxidrezid', { stat: 'CZ' }),
    ]), company, element('job', { fro: actualDate, contractfro: contract.valid_from, rel: input.activity, relDetail: 1,
      sme: kind !== 'dpp' && contract.small_scale_employment ? 'A' : 'N', relat: input.nkpz,
      workmode: input.workmode, cont: input.continuous, contractplace: input.workplace, cit: input.municipality, municode: input.municipalityCode }, [
      element('prof', { clas: occupationCode }),
      element('position', { name: contract.job_title, lead: input.lead }),
    ]), element('pens', { early: 'N', reducedAge: 'N' }), element('insh', { cnr: profile.health_insurer_code }))
    if (input.education) children.push(element('fact', { highedu: input.education }))
    children.push(element('forinreg', { juris: 'N' }))
  } else {
    children.push(element('client', { ikmpsv: knownOic }), company, element('job', { oid: contract.jmhz_employment_id, to: actualDate,
      rel: input.activity, relDetail: 1, endbydeath: input.endType === 'death' ? 'A' : 'N' }))
    if (input.endType === 'exempt') children.push(element('unemplcomp', { rsn: 2 }))
    if (input.endType === 'insured') children.push(element('unemplcomp', {
      typeempl: kind === 'executive' ? null : 1, rsnterempl: kind === 'executive' ? null : input.terminationCode,
      belong: 'N', avgmonear: input.averageNet,
    }, [element('pensionperiod', { fro: input.insuranceFrom, to: input.insuranceTo })]))
  }
  const declaration = '<?xml version="1.0" encoding="UTF-8"?>'
  const row = element('employee', { sqnr: 1, dep: input.office, act: start ? 1 : 2, dat: today }, children)
  const xml = declaration + '\n' + element('REGZEC', { xmlns: filingSchemas[kindKey].namespace }, [element('employees', {}, [row])])
  return { xml, name: `REGZEC_A${start ? '1' : '2'}_${actualDate}_${input.activity}.xml`, missing }
}
