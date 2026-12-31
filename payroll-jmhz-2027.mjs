const packageBase = new URL('./assets/payroll/jmhz-2027/', import.meta.url)
export const registrationSchemaBase = new URL('./backend/mail-service/regzec-schemas/', import.meta.url)
const sharedMonthlySchemas = [
  'PVPOJ.xsd', 'baseTypes2.xsd', 'form.xsd', 'formBezPriznaku.xsd', 'formCinnostKS.xsd',
  'formCommonTypes.xsd', 'formJinyPrijem.xsd', 'formMezinarodniPronajemSily.xsd',
  'formOdlozenyPrijem.xsd', 'formOzpTpp.xsd', 'formPestoun.xsd', 'formVezen.xsd', 'souhrn.xsd',
]
export const filingSchemas = Object.freeze({
  mh: { version: '1.5.0.4', main: 'jmhzPodani.xsd', dependencies: [...sharedMonthlySchemas, 'simpleTypes.xsd'],
    namespace: 'http://schemas.cssz.cz/JMHZ/podani/2027', root: 'jmhz', forms: 'formularZamestnani' },
  mh2026: { version: '1.4.3.6', main: 'jmhzPodani.xsd', dependencies: sharedMonthlySchemas,
    namespace: 'http://schemas.cssz.cz/JMHZ/podani/1.0', root: 'jmhz', forms: 'formularOsoby' },
  reg: { version: '1.5.0.0', main: 'REGZEC27_1_5.xsd', dependencies: ['baseTypes2.xsd'],
    namespace: 'http://schemas.cssz.cz/REGZEC/2027', root: 'REGZEC' },
  reg2026: { version: '1.4.0.4', main: 'REGZEC25.xsd', dependencies: ['baseTypes2.xsd'],
    namespace: 'http://schemas.cssz.cz/REGZEC/2025', root: 'REGZEC' },
})
const monthPattern = /^(2026|2027|2028)-(0[1-9]|1[0-2])$/
const schemaLoads = new Map()

export function readFilingXml(source) {
  if (typeof source !== 'string' || source.length > 12_000_000 ||
    /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(source) || source.includes('\0')) {
    throw new Error('Zadejte XML v UTF-8 bez deklarace DTD nebo entit, nejvýše 12 MB.')
  }
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  if (!doc.documentElement || doc.getElementsByTagNameNS('*', 'parsererror').length) {
    throw new Error('Soubor nelze načíst jako XML.')
  }
  return doc
}

function schemaFor(doc) {
  const match = Object.keys(filingSchemas).find((key) => {
    const s = filingSchemas[key]
    return doc.documentElement.namespaceURI === s.namespace && doc.documentElement.localName === s.root
  })
  if (!match) throw new Error('Soubor používá jiný formát než podporované JMHZ nebo REGZEC.')
  return match
}

const descendant = (node, name) => node.getElementsByTagNameNS('*', name)[0]
const textOf = (node) => node?.textContent?.trim() || ''
const formsOf = (doc, kind) => Array.from(doc.getElementsByTagNameNS('*', filingSchemas[kind].forms))

function monthlyMetadata(doc) {
  const kind = schemaFor(doc)
  if (kind === 'reg' || kind === 'reg2026') throw new Error('Vyberte soubor měsíčního hlášení.')
  const header = descendant(doc, 'hlavicka')
  if (!header || header.namespaceURI !== filingSchemas[kind].namespace) throw new Error('Chybí hlavička měsíčního hlášení.')
  const month = textOf(descendant(header, 'rok')) + '-' + textOf(descendant(header, 'mesic')).padStart(2, '0')
  if (!monthPattern.test(month) || (kind === 'mh' ? !month.startsWith('2027-') : !month.startsWith('2026-'))) {
    throw new Error('Rozhodné období neodpovídá verzi schématu.')
  }
  return { kind, header, month, type: textOf(descendant(header, 'typPodani')),
    submissionId: textOf(descendant(header, 'idPodani')), payer: textOf(descendant(header, 'variabilniSymbol')) }
}

async function loadFilingSchema(kind) {
  if (!schemaLoads.has(kind)) {
    const { main, dependencies } = filingSchemas[kind]
    const base = filingSchemas[kind].root === 'REGZEC' ? registrationSchemaBase : packageBase
    const loaded = Promise.all([main, ...dependencies].map(async (fileName) => {
      const response = await fetch(new URL(`${kind}/${fileName}`, base))
      if (!response.ok) throw new Error(`Schéma ${fileName} se nepodařilo načíst.`)
      return { fileName, contents: await response.text() }
    }))
    schemaLoads.set(kind, loaded)
    loaded.catch(() => schemaLoads.delete(kind))
  }
  return schemaLoads.get(kind)
}

export async function validateFilingXml(source, { month, payer, registration = false } = {}) {
  const doc = readFilingXml(source)
  const kind = schemaFor(doc)
  if (registration !== (kind === 'reg' || kind === 'reg2026')) throw new Error('Typ souboru neodpovídá zvolené službě.')
  if (payer && !/^\d{10}$/.test(payer)) throw new Error('Zadejte desetimístný variabilní symbol ČSSZ.')
  const [{ validateXML }, [schema, ...preload]] = await Promise.all([
    import('./vendor/xmllint/index-browser.mjs'), loadFilingSchema(kind),
  ])
  const result = await validateXML({ xml: [{ fileName: 'podani.xml', contents: source }], schema, preload })
  if (!result.valid) throw new Error(result.errors.slice(0, 4)
    .map((item) => `Řádek ${item.loc?.lineNumber || '–'}: ${item.message}`).join(' '))
  if (registration) {
    const registerRows = Array.from(doc.getElementsByTagNameNS(filingSchemas[kind].namespace, 'employee'))
    if (!registerRows.length) throw new Error('REGZEC neobsahuje žádnou registrační větu.')
    const sequence = registerRows.map((row) => Number(row.getAttribute('sqnr')))
    if (new Set(sequence).size !== sequence.length) throw new Error('REGZEC obsahuje duplicitní pořadová čísla vět.')
    if (payer && registerRows.some((row) => descendant(row, 'comp')?.getAttribute('vs') !== payer)) {
      throw new Error('REGZEC obsahuje jiný variabilní symbol zaměstnavatele.')
    }
    return { kind, version: filingSchemas[kind].version, count: registerRows.length }
  }
  const meta = monthlyMetadata(doc)
  if (month && month !== meta.month) throw new Error('XML patří do jiného období.')
  if (payer && payer !== meta.payer) throw new Error('XML má jiný variabilní symbol zaměstnavatele.')
  const forms = formsOf(doc, kind)
  if (!forms.length && !descendant(doc, 'souhrn') && !descendant(doc, 'PVPOJ')) {
    throw new Error('Hlášení obsahuje pouze hlavičku.')
  }
  const formIds = forms.map((form) => textOf(descendant(form, 'idFormulare')).toLowerCase())
  if (new Set(formIds).size !== formIds.length) throw new Error('XML obsahuje opakovaný identifikátor formuláře.')
  return { kind, version: filingSchemas[kind].version, month: meta.month, type: meta.type, count: forms.length }
}

// Údaje z uzávěrky se doplňují pouze tam, kde ID ČSSZ označuje právě jeden formulář.
export function applyClosedWagesToMonthlyXml(source, calculation) {
  const doc = readFilingXml(source)
  const meta = monthlyMetadata(doc)
  if (meta.kind !== 'mh' || meta.type !== 'R' || meta.month !== calculation.month) {
    throw new Error('Použijte řádný XML podklad stejného období roku 2027.')
  }
  const wages = new Map()
  for (const employee of calculation.employees) {
    for (const contract of employee.contracts) {
      if (!['hpp', 'dpp', 'dpc'].includes(contract.kind)) continue
      if (!/^\d{1,22}$/.test(contract.employmentId || '') || wages.has(contract.employmentId)) {
        throw new Error('Uzávěrka má chybějící nebo duplicitní ID zaměstnání ČSSZ.')
      }
      if (!Number.isSafeInteger(contract.grossCents) || contract.grossCents % 100 !== 0) {
        throw new Error('Zúčtovaná mzda musí být v celých korunách.')
      }
      wages.set(contract.employmentId, contract.grossCents / 100)
    }
  }
  const matched = new Set()
  for (const form of formsOf(doc, meta.kind)) {
    const id = textOf(descendant(form, 'idPpv'))
    if (!wages.has(id)) continue
    const field = descendant(form, 'mzdaZuctovana')
    if (!field || matched.has(id)) throw new Error('Uzávěrce neodpovídá právě jeden formulář se zúčtovanou mzdou.')
    field.textContent = String(wages.get(id))
    matched.add(id)
  }
  if (matched.size !== wages.size) throw new Error('XML neobsahuje všechna ID zaměstnání z uzávěrky.')
  return { xml: new XMLSerializer().serializeToString(doc), count: matched.size }
}

export function linkMonthlyCorrection(originalXml, correctionXml, month) {
  const original = readFilingXml(originalXml)
  const draft = readFilingXml(correctionXml)
  const before = monthlyMetadata(original)
  const after = monthlyMetadata(draft)
  if (before.type !== 'R' || after.type !== 'O' || before.kind !== after.kind ||
    before.month !== month || after.month !== month || before.payer !== after.payer) {
    throw new Error('Vyberte původní řádné a připravené opravné XML stejného období a zaměstnavatele.')
  }
  if (['balikPoradi', 'balikyPocet'].some((tag) => Number(textOf(descendant(after.header, tag))) > 1)) {
    throw new Error('Vícebalíkovou opravu zpracujte podle pravidel příjemce v ePortálu ČSSZ.')
  }
  const originalForms = new Map(formsOf(original, before.kind).map((form) =>
    [textOf(descendant(form, 'idFormulare')).toLowerCase(), textOf(descendant(form, 'idPpv'))]))
  const forms = formsOf(draft, after.kind)
  if (forms.some((form) => {
    const id = textOf(descendant(form, 'idFormulare')).toLowerCase()
    return !originalForms.has(id) || originalForms.get(id) !== textOf(descendant(form, 'idPpv')) ||
      textOf(descendant(form, 'typFormulare')) !== 'O'
  })) {
    throw new Error('Opravovaná součást musí mít typ O a stejné ID formuláře a zaměstnání jako poprvé přijatá součást.')
  }
  descendant(after.header, 'idPodani').textContent = before.submissionId
  descendant(after.header, 'datumVyplneni').textContent = new Date().toISOString()
  return new XMLSerializer().serializeToString(draft)
}

export function planTaxCorrection({ errorPeriod, cause, effect, taxAssessed, fault, employeeAgreement,
  refundSettled, reportedJanuaryAffected, reportedAnnualAffected, annualPeriod }) {
  if (!monthPattern.test(errorPeriod)) throw new Error('Zvolte měsíc se zjištěnou chybou.')
  if (cause === 'returned') return { route: 'manual', message: 'Vrácení původně správně zdaněného příjmu vyžaduje samostatnou metodiku Finanční správy.', periods: [] }
  if (!['tax', 'income-higher', 'income-lower'].includes(cause) || !['over', 'under', 'none'].includes(effect) ||
    !['yes', 'no'].includes(taxAssessed) || (cause === 'tax' && effect === 'none')) {
    throw new Error('Doplňte druh chyby, dopad na zaměstnance a stav vyměření daně.')
  }
  if (taxAssessed === 'yes' && effect === 'under' && !['employee', 'employer'].includes(fault)) {
    throw new Error('U již vyměřené nižší daně nebo vyššího bonusu doplňte zavinění.')
  }
  if (taxAssessed === 'yes' && effect === 'under' && fault === 'employee') {
    if (!['yes', 'no'].includes(employeeAgreement)) throw new Error('Potvrďte, zda existuje dohoda o způsobu nápravy.')
    if (employeeAgreement === 'no') return { route: 'notice',
      message: 'Oznámit chybu správci daně a informovat zaměstnance podle § 38i odst. 5 písm. b) a odst. 6 ZDP. Při chybě také v příjmu ověřte samostatnou opravu jeho vykázání.',
      periods: [] }
  }
  if (effect === 'over' && !refundSettled) {
    return { route: 'refund', message: 'Před podáním opravného hlášení doložte vyrovnání rozdílu ve prospěch zaměstnance.', periods: [] }
  }
  const january = `${Number(errorPeriod.slice(0, 4)) + 1}-01`
  if (reportedAnnualAffected && (!monthPattern.test(annualPeriod) || annualPeriod < january)) {
    throw new Error('Doplňte měsíc, v němž bylo dotčené roční zúčtování skutečně vykázáno.')
  }
  const periods = [...new Set([errorPeriod, ...(reportedJanuaryAffected ? [january] : []),
    ...(reportedAnnualAffected ? [annualPeriod] : [])])].sort()
  return { route: 'correct', message: 'Připravte opravná hlášení za zobrazená období s opravenými údaji. U částek zkontrolujte i případný dopad na souhrnnou a pojistnou část.', periods }
}
