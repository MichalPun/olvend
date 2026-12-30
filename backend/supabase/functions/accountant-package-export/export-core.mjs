export const roundMoney = (value) => Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100

const xmlEscape = (value) => String(value ?? '')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;')

const dateOnly = (value, fallback = '') => String(value || fallback || '').slice(0, 10)
const number = (value) => roundMoney(value).toFixed(2)
const clean = (value) => String(value ?? '').trim().replace(/\s+/g, ' ')

export function safeFileName(value, fallback = 'soubor') {
  const normalized = String(value || fallback).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  return normalized.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120) || fallback
}

function inferVatRate(line) {
  const explicit = Number(line?.vat_rate)
  if (Number.isFinite(explicit) && explicit >= 0) return explicit
  const net = Math.abs(Number(line?.net_amount || 0))
  const vat = Math.abs(Number(line?.vat_amount || 0))
  if (!net || !vat) return 0
  const ratio = vat / net * 100
  if (Math.abs(ratio - 12) < 1) return 12
  if (Math.abs(ratio - 21) < 1) return 21
  return roundMoney(ratio)
}

export function isPdfAttachment(attachment) {
  return String(attachment?.mime_type || '').toLowerCase() === 'application/pdf'
    || /\.pdf$/i.test(attachment?.file_name || '')
}

export function attachmentRank(attachment) {
  const name = String(attachment?.file_name || '').toLowerCase()
  if (/email[_-](head|foot)|signature|logo|banner/.test(name)) return 0
  if (isPdfAttachment(attachment)) {
    if (/(^|[-_ ])invoice([-. _]|$)|faktura/.test(name) && !/receipt|potvrzen/.test(name)) return 500
    return /receipt|potvrzen/.test(name) ? 250 : 400
  }
  if (/\.isdoc$|\.xml$/.test(name)) return 300
  return /receipt|potvrzen/.test(name) ? 50 : 100
}

function periodText(document) {
  const from = dateOnly(document.document_period_from)
  const to = dateOnly(document.document_period_to)
  if (!from && !to) return ''
  if (from && to && from === to) return `Období ${from}`
  return `Období ${from || '?'} až ${to || '?'}`
}

export function normalizedLinesForMoney(document, lines = []) {
  const currency = String(document.currency || 'CZK').toUpperCase()
  const collapseForeignSoftware = currency !== 'CZK' && document.category_key === 'software'
  const sourceLines = collapseForeignSoftware ? [] : lines
  const normalized = sourceLines.length ? sourceLines.map((line, index) => ({
    ...line,
    line_number: Number(line.line_number || index + 1),
    description: clean(line.description || document.operational_summary || document.category || 'Přijatá faktura'),
    quantity: Number(line.quantity || 1) || 1,
    unit_code: clean(line.unit_code || 'ks') || 'ks',
    net_amount: roundMoney(line.net_amount),
    vat_amount: roundMoney(line.vat_amount),
    total_amount: roundMoney(line.total_amount || Number(line.net_amount || 0) + Number(line.vat_amount || 0)),
    vat_rate: inferVatRate(line),
    unit_price_net: Number.isFinite(Number(line.unit_price_net)) ? Number(line.unit_price_net) : roundMoney(Number(line.net_amount || 0) / (Number(line.quantity || 1) || 1)),
  })) : [{
    line_number: 1,
    description: clean(document.operational_summary || document.category || `Přijatá faktura ${document.document_number || ''}`),
    quantity: 1,
    unit_code: 'ks',
    net_amount: roundMoney(document.net_amount),
    vat_amount: roundMoney(document.vat_amount),
    total_amount: roundMoney(document.total_amount),
    vat_rate: inferVatRate(document),
    unit_price_net: roundMoney(document.net_amount),
  }]

  const lineTotal = roundMoney(normalized.reduce((sum, line) => sum + Number(line.net_amount || 0) + Number(line.vat_amount || 0), 0))
  const payableTotal = roundMoney(document.total_amount)
  const roundingDifference = roundMoney(payableTotal - lineTotal)
  if (Math.abs(roundingDifference) >= 0.005) normalized.push({
    line_number: normalized.length + 1,
    description: 'Zaokrouhlení / dorovnání na částku k úhradě',
    quantity: 1,
    unit_code: 'ks',
    net_amount: roundingDifference,
    vat_amount: 0,
    total_amount: roundingDifference,
    vat_rate: 0,
    unit_price_net: roundingDifference,
    reconciliation: true,
  })
  return normalized
}

function vatSummary(document, lines) {
  const exchangeRate = Number(document.exchange_rate || 1) || 1
  const summary = { base0: 0, baseReduced: 0, vatReduced: 0, baseStandard: 0, vatStandard: 0 }
  lines.forEach((line) => {
    const base = roundMoney(Number(line.net_amount || 0) * exchangeRate)
    const vat = roundMoney(Number(line.vat_amount || 0) * exchangeRate)
    const rate = Number(line.vat_rate || 0)
    if (rate <= 0) summary.base0 = roundMoney(summary.base0 + base)
    else if (rate <= 15) {
      summary.baseReduced = roundMoney(summary.baseReduced + base)
      summary.vatReduced = roundMoney(summary.vatReduced + vat)
    } else {
      summary.baseStandard = roundMoney(summary.baseStandard + base)
      summary.vatStandard = roundMoney(summary.vatStandard + vat)
    }
  })
  return summary
}

function summaryXml(summary) {
  return `<SouhrnDPH><Zaklad0>${number(summary.base0)}</Zaklad0><Zaklad5>${number(summary.baseReduced)}</Zaklad5><Zaklad22>${number(summary.baseStandard)}</Zaklad22><DPH5>${number(summary.vatReduced)}</DPH5><DPH22>${number(summary.vatStandard)}</DPH22></SouhrnDPH>`
}

function supplierXml(document) {
  return `<DodOdb><ObchNazev>${xmlEscape(document.supplier_name)}</ObchNazev><FaktNazev>${xmlEscape(document.supplier_name)}</FaktNazev><ICO>${xmlEscape(document.supplier_company_id || '')}</ICO><DIC>${xmlEscape(document.supplier_tax_id || '')}</DIC><PlatceDPH>${document.supplier_tax_id ? '1' : '0'}</PlatceDPH><FyzOsoba>0</FyzOsoba></DodOdb>`
}

function companyXml(company = {}) {
  const name = company.company_name || company.system_name || 'OLMIKA s.r.o.'
  const address = company.billing_address || company.address || ''
  return `<MojeFirma><Nazev>${xmlEscape(name)}</Nazev><Adresa><Ulice>${xmlEscape(address)}</Ulice><Stat>Česká republika</Stat><KodStatu>CZ</KodStatu></Adresa><ObchNazev>${xmlEscape(name)}</ObchNazev><FaktNazev>${xmlEscape(name)}</FaktNazev><ICO>${xmlEscape(company.ico || '04579968')}</ICO><DIC>${xmlEscape(company.dic || 'CZ04579968')}</DIC><EMail>${xmlEscape(company.main_email || '')}</EMail><Tel><Cislo>${xmlEscape(company.main_phone || '')}</Cislo></Tel><Ucet>${xmlEscape(company.bank_account || '')}</Ucet><FyzOsoba>0</FyzOsoba><MenaSymb>Kč</MenaSymb><MenaKod>CZK</MenaKod></MojeFirma>`
}

function moneyBankAccountAbbreviation(company = {}) {
  return clean(company.money_bank_account_abbreviation || company.money_account_abbreviation || 'BÚRB') || 'BÚRB'
}

function lineXml(line, foreignCurrency) {
  const quantity = Number(line.quantity || 1) || 1
  const net = roundMoney(line.net_amount)
  const vat = roundMoney(line.vat_amount)
  const unitNet = roundMoney(Number(line.unit_price_net || net / quantity))
  const unitVat = roundMoney(vat / quantity)
  return `<Polozka><Popis>${xmlEscape(line.description)}</Popis><PocetMJ>${quantity}</PocetMJ><SazbaDPH>${Number(line.vat_rate || 0)}</SazbaDPH><Cena>${number(unitNet)}</Cena><SouhrnDPH><Zaklad_MJ>${number(unitNet)}</Zaklad_MJ><DPH_MJ>${number(unitVat)}</DPH_MJ><Zaklad>${number(net)}</Zaklad><DPH>${number(vat)}</DPH></SouhrnDPH><CenaTyp>0</CenaTyp><Sleva>0</Sleva><Poradi>${Number(line.line_number || 1)}</Poradi><Valuty>${foreignCurrency ? '1' : '0'}</Valuty><NesklPolozka><MJ>${xmlEscape(line.unit_code || 'ks')}</MJ><Zaloha>0</Zaloha><TypZarDoby>N</TypZarDoby><ZarDoba>0</ZarDoba><Protizapis>0</Protizapis><Hmotnost>0</Hmotnost></NesklPolozka><CenaPoSleve>1</CenaPoSleve></Polozka>`
}

function invoiceXml(document, lines, company) {
  const currency = String(document.currency || 'CZK').toUpperCase()
  const foreign = currency !== 'CZK'
  const exchangeRate = Number(document.exchange_rate || 1) || 1
  const issueDate = dateOnly(document.issue_date, document.taxable_date)
  const taxableDate = dateOnly(document.taxable_date, issueDate)
  const dueDate = dateOnly(document.due_date, issueDate)
  const receivedDate = dateOnly(document.source_received_at, issueDate)
  const paid = document.payment_status === 'paid'
  const credit = document.document_type === 'credit_note' || Number(document.total_amount) < 0
  const summary = vatSummary(document, lines)
  const totalBase = roundMoney(Number(document.total_amount || 0) * exchangeRate)
  const currencyBlock = foreign ? `<Valuty><Mena><Kod>${xmlEscape(currency)}</Kod><Mnozstvi>1</Mnozstvi><Kurs>${number(exchangeRate)}</Kurs></Mena>${summaryXml(vatSummary({ ...document, exchange_rate: 1 }, lines))}<Celkem>${number(document.total_amount)}</Celkem></Valuty>` : ''
  const period = periodText(document)
  const description = clean(`${document.category || 'Přijatá faktura'}: ${document.operational_summary || document.document_number || ''}${period ? ` | ${period}` : ''}`).slice(0, 240)
  const note = clean(`${period}${period ? ' | ' : ''}Evidenční číslo OLVEND: ${document.internal_number}`)
  const kind = document.document_type === 'advance_invoice' ? 'L' : 'N'
  return `<FaktPrij><Doklad>${xmlEscape(document.internal_number)}</Doklad><Popis>${xmlEscape(description)}</Popis><Vystaveno>${xmlEscape(issueDate)}</Vystaveno><DatUcPr>${xmlEscape(taxableDate)}</DatUcPr><PlnenoDPH>${xmlEscape(taxableDate)}</PlnenoDPH><Splatno>${xmlEscape(dueDate)}</Splatno><Doruceno>${xmlEscape(receivedDate)}</Doruceno><DatSkPoh>${xmlEscape(taxableDate)}</DatSkPoh>${document.constant_symbol ? `<KonstSym>${xmlEscape(document.constant_symbol)}</KonstSym>` : ''}<VarSymbol>${xmlEscape(document.variable_symbol || document.document_number || '')}</VarSymbol>${document.specific_symbol ? `<SpecSymbol>${xmlEscape(document.specific_symbol)}</SpecSymbol>` : ''}<Ucet>${xmlEscape(moneyBankAccountAbbreviation(company))}</Ucet><PrijatDokl>${xmlEscape(document.document_number || '')}</PrijatDokl><Druh>${kind}</Druh><Dobropis>${credit ? '1' : '0'}</Dobropis><Uhrada>převodem</Uhrada><ZpVypDPH>1</ZpVypDPH><SazbaDPH1>12</SazbaDPH1><SazbaDPH2>21</SazbaDPH2><Proplatit>${number(paid ? 0 : totalBase)}</Proplatit><Vyuctovano>0</Vyuctovano>${summaryXml(summary)}<Celkem>${number(totalBase)}</Celkem>${currencyBlock}<Vystavil>OLVEND</Vystavil><PriUhrZbyv>${number(paid ? 0 : totalBase)}</PriUhrZbyv><Poznamka>${xmlEscape(note)}</Poznamka><ValutyProp>${foreign ? number(document.total_amount) : '0'}</ValutyProp><SumZaloha>0</SumZaloha><SumZalohaC>0</SumZalohaC>${supplierXml(document)}<DopravTuz>0</DopravTuz><DopravZahr>0</DopravZahr><Sleva>0</Sleva><SeznamPolozek>${lines.map((line) => lineXml(line, foreign)).join('')}</SeznamPolozek>${companyXml(company)}</FaktPrij>`
}

export function moneyReceivedBatchXml(documents = [], linesByInvoice = new Map(), company = {}, exportDate = new Date().toISOString().slice(0, 10)) {
  const years = Array.from(new Set(documents.map((document) => dateOnly(document.taxable_date, document.issue_date).slice(0, 4)).filter(Boolean)))
  if (years.length !== 1) throw new Error('Jeden Money XML soubor musí obsahovat doklady z jednoho účetního roku.')
  const year = years[0]
  const invoices = documents.map((document) => invoiceXml(document, normalizedLinesForMoney(document, linesByInvoice.get(String(document.id)) || []), company)).join('')
  return `\ufeff<?xml version="1.0" encoding="UTF-8"?>\r\n<MoneyData ICAgendy="${xmlEscape(company.ico || '04579968')}" KodAgendy="" HospRokOd="${year}-01-01" HospRokDo="${year}-12-31" description="přijaté faktury z OLVENDU" ExpZkratka="_FP" ExpDate="${exportDate}" ExpTime="00:00:00" VyberZaznamu="0"><SeznamFaktPrij>${invoices}</SeznamFaktPrij><SeznamFaktPrij_DPP/></MoneyData>`
}

export function evidenceRows(documents = [], stampResults = new Map()) {
  return documents.map((document) => {
    const stamp = stampResults.get(String(document.id)) || {}
    return {
      'Evidenční číslo OLVEND / Money': document.internal_number,
      'Číslo dokladu dodavatele': document.document_number,
      'Dodavatel': document.supplier_name,
      'IČO': document.supplier_company_id || '',
      'DIČ': document.supplier_tax_id || '',
      'Datum vystavení': dateOnly(document.issue_date),
      'DUZP': dateOnly(document.taxable_date, document.issue_date),
      'Splatnost': dateOnly(document.due_date),
      'Variabilní symbol': document.variable_symbol || '',
      'Kategorie OLVEND': document.category || '',
      'Provozní shrnutí': document.operational_summary || '',
      'Středisko / vazba': document.cost_center || '',
      'Měna': document.currency || 'CZK',
      'Kurz CZK': Number(document.exchange_rate || 1),
      'Bez DPH': Number(document.net_amount || 0),
      'DPH': Number(document.vat_amount || 0),
      'Celkem': Number(document.total_amount || 0),
      'Úhrada': document.payment_status === 'paid' ? 'Uhrazeno' : document.payment_status === 'partially_paid' ? 'Částečně uhrazeno' : 'Neuhrazeno',
      'Soubor v balíčku': stamp.fileName || '',
      'Razítko evidence': stamp.stamped ? 'ANO' : 'NE',
      'Poznámka exportu': stamp.error || '',
    }
  })
}

export function packageReadme(packageNumber, documentCount, moneyFiles = []) {
  return `OLVEND – ÚČETNÍ BALÍČEK ${packageNumber}\r\n\r\nObsah:\r\n- 00_PREHLED.xlsx – kontrolní přehled ${documentCount} přijatých faktur\r\n- 01_MONEY/ – nativní Money S3 XML pro agendu Faktury přijaté; každý účetní rok je v samostatném souboru\r\n- 02_FAKTURY_ORAZITKOVANE/ – faktury s evidenčním číslem OLVEND / Money\r\n\r\nMoney XML soubory: ${moneyFiles.join(', ') || 'žádné'}\r\n\r\nOLVEND nevyplňuje MD/D, předkontace ani členění DPH. Tyto údaje doplní účetní v Money podle svých pravidel.\r\nZálohová faktura je v Money XML označena druhem L. Rozdíl mezi součtem položek a konečnou částkou k úhradě je vložen jako samostatné dorovnání, aby importovaná částka přesně odpovídala originálu.\r\nPřed ostrým importem doporučujeme v Money použít test importu a zkontrolovat číselnou řadu přijatých faktur.\r\n`
}
