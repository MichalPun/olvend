import { readFilingXml } from './payroll-jmhz-2027.mjs?v=regzec-automation'
import { idPattern, nationalId, oicPattern } from './backend/mail-service/regzec-xml.mjs'
export { estimateNkpz, registrationKind, registrationXml } from './backend/mail-service/regzec-xml.mjs'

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
