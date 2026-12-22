import { healthEventCodes, healthPpzTotals2027 } from './payroll-filings-2027.mjs'

const dataNamespace = 'http://www.xfa.org/schema/xfa-data/1.0/'
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c])
const printDate = (date) => date.split('-').reverse().join('.')
const fields = (values) => Object.entries(values).map(([key, value]) => `<${key}>${esc(value)}</${key}>`).join('')
const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  new Date(value + 'T00:00:00Z').toJSON()?.slice(0, 10) === value
const validText = (value, limit, required = false) => typeof value === 'string' &&
  (!required || Boolean(value.trim())) && Array.from(value).length <= limit &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/u.test(value)

async function fillPrintPpz(pdf, template, fontkit, font, payer, result, period, date, isCorrection) {
  const doc = await pdf.PDFDocument.create()
  doc.registerFontkit(fontkit)
  const face = await doc.embedFont(font, { subset: true })
  const source = await pdf.PDFDocument.load(template, { updateMetadata: false })
  const sheets = await doc.embedPages(source.getPages())
  for (const sheet of sheets) {
    const page = doc.addPage([595, 420])
    page.drawPage(sheet, { y: 420, rotate: pdf.degrees(-90) })
  }
  const page = doc.getPage(0)
  // Coordinates use the published print form at 115 dpi. Each character has its own OCR box.
  const scale = 72 / 115
  const span = (start, count, step = 20.35) => Array.from({ length: count }, (_, n) => start + n * step)
  function write(value, cells, row, alignEnd = false) {
    const items = Array.from(String(value ?? '').toLocaleUpperCase('cs-CZ'))
    if (items.length > cells.length) throw new RangeError('Některý údaj je příliš dlouhý pro tiskopis ZP MV ČR. Zkontrolujte jej v oficiálním portálu.')
    const offset = alignEnd ? cells.length - items.length : 0
    items.forEach((character, index) => {
      const size = 10
      page.drawText(character, { x: cells[index + offset] * scale - face.widthOfTextAtSize(character, size) / 2,
        y: 420 - row * scale - 3.5, size, font: face })
    })
  }
  const [house, orientation = '', ...extra] = payer.houseNumber.split('/')
  if (extra.length) throw new RangeError('Ověřte číslo popisné a orientační.')
  write('X', [isCorrection ? 532 : 461], 179)
  write(payer.name, span(46, 43), 280)
  write(payer.street, span(46, 23), 326)
  write(house, span(524, 4), 326)
  write(orientation, span(624, 3), 326)
  write(payer.number.slice(0, 8), span(699, 8), 326)
  write(payer.number.slice(8), span(883, 2), 326)
  write(payer.postalCode, [46, 66, 87, 117, 138], 371)
  write(payer.city, span(176, 27), 371)
  write(payer.phone, span(742, 9), 371)
  const [month, year] = period.split('/')
  write(month, [239, 259], 438)
  write(year, span(300, 4), 438)
  write(result.count, [243, 264, 284, 314, 336, 356], 484, true)
  const [base, cents] = (result.baseCents / 100).toFixed(2).split('.')
  const moneyCells = [589, 609, 630, 660, 681, 701, 732, 752, 773]
  write(base, moneyCells, 438, true)
  write(cents, [803, 823], 438)
  write(result.contributions, moneyCells, 484, true)
  const [day, dateMonth, dateYear] = date.split('.')
  write(day, [324, 345], 616)
  write(dateMonth, [375, 396], 616)
  write(dateYear, span(426, 4), 616)
  doc.setTitle('ZP MV ČR · Přehled o platbě pojistného zaměstnavatele')
  return doc.save()
}

export async function fillZpmvPdf(pdf, template, form) {
  const { PDFDocument, PDFArray, PDFName, PDFRawStream, decodePDFRawStream } = pdf
  const { kind, payer, month, preparedOn } = form
  if (!/^2027-(0[1-9]|1[0-2])$/.test(month) || !validDate(preparedOn)) throw new TypeError('Ověřte období a datum vyplnění.')
  if (!/^\d{10}$/.test(payer.number) || !validText(payer.name, 80, true) || !validText(payer.street ?? '', 60) ||
      !validText(payer.houseNumber, 60, true) || !validText(payer.city, 60, true) || !/^\d{5}$/.test(payer.postalCode) ||
      (payer.phone && !/^\+?[\d ]{5,25}$/.test(payer.phone))) throw new TypeError('Ověřte číslo plátce, adresu a telefon.')
  const companyFields = { ZamNaz: payer.name, ZamUli: payer.street, ZamCpCo: payer.houseNumber, ZamPSC: payer.postalCode,
    ZamObe: payer.city, ZamIC: payer.number, ZamTel: payer.phone }
  const [year, selectedMonth] = month.split('-')
  const period = `${selectedMonth}/${year}`
  let content
  if (kind === 'ppz') {
    if (!['radny', 'opravny'].includes(form.type)) throw new TypeError('Zvolte řádný nebo opravný přehled.')
    const result = healthPpzTotals2027({ month, insurerCode: '211', settlements: form.settlements })
    const phone = String(payer.phone || '').replace(/ /g, '').replace(/^(?:\+420|00420)(?=\d{9}$)/, '')
    if (phone && !/^\d{9}$/.test(phone)) throw new TypeError('Pro tiskopis ZP MV ČR zadejte devítimístné české telefonní číslo.')
    return fillPrintPpz(pdf, template, form.fontkit, form.font, { ...payer, phone }, result, period, printDate(preparedOn), form.type === 'opravny')
  } else if (kind === 'hoz') {
    const events = form.events || []
    if (!events.length || events.some((row) => !Object.hasOwn(healthEventCodes, row.code) || !validDate(row.date) ||
      row.date.slice(0, 7) !== month || !/^\d{9,10}$/.test(row.insuranceNumber) || !validText(row.firstName, 60, true) ||
      !validText(row.lastName, 60, true) || !validText(row.street ?? '', 60) || !validText(row.houseNumber ?? '', 20) ||
      !validText(row.city ?? '', 60) || (row.postalCode && !/^\d{5}$/.test(row.postalCode)))) {
      throw new TypeError('Ověřte kód a datum změny ve zvoleném měsíci, jméno, číslo pojištěnce přidělené ZP MV ČR a adresu.')
    }
    if (new Set(events.map((row) => `${row.insuranceNumber}:${row.code}:${row.date}`)).size !== events.length) {
      throw new TypeError('Oznámení obsahuje duplicitní pojistnou událost.')
    }
    const pages = Array.from({ length: Math.ceil(events.length / 4) }, (_, index) => {
      const page = events.slice(index * 4, index * 4 + 4)
      while (page.length < 4) page.push({})
      return `<Zamestnavatel>${fields({ ObdPoj: period, ...companyFields })}${page.map((row) => `<ZamZme>${fields({
        PojKod: row.code, PojCis: row.insuranceNumber, PojDatZme: row.date ? printDate(row.date) : '',
        PojPri: row.lastName, PojJme: row.firstName, PojUli: row.street, PojCpCo: row.houseNumber,
        PojPSC: row.postalCode, PojObe: row.city,
      })}</ZamZme>`).join('')}${fields({ PocLis: Math.ceil(events.length / 4), DatVyp: printDate(preparedOn) })}</Zamestnavatel>`
    })
    content = `<HOZ><id>HOZ_2011_v3.2_ZPMV_web.pdf</id>${pages.join('')}</HOZ>`
  } else {
    throw new TypeError('Neznámý formulář ZP MV ČR.')
  }

  const doc = await PDFDocument.load(template, { updateMetadata: false })
  const acroForm = doc.catalog.getAcroForm()
  const xfa = acroForm?.dict.lookupMaybe(PDFName.of('XFA'), PDFArray)
  if (!xfa) throw new Error('ZP MV ČR změnila formát tiskopisu. Ověřte oficiální šablonu.')
  let updated = false
  for (let index = 0; index < xfa.size() - 1; index += 2) {
    const packet = xfa.get(index).decodeText()
    if (packet !== 'datasets') continue
    const stream = xfa.lookup(index + 1, PDFRawStream)
    const original = new TextDecoder().decode(decodePDFRawStream(stream).decode())
    if (!/<xfa:data\s*>/.test(original) || !original.includes('<HOZ')) {
      throw new Error('ZP MV ČR změnila datovou strukturu tiskopisu.')
    }
    const replacement = original.replace(/<xfa:data\s*>[\s\S]*?<\/xfa:data\s*>/, () => `<xfa:data>${content}</xfa:data>`)
    if (replacement === original || !replacement.includes(dataNamespace)) throw new Error('Datovou část tiskopisu se nepodařilo vyplnit.')
    xfa.set(index + 1, doc.context.register(doc.context.flateStream(new TextEncoder().encode(replacement))))
    updated = true
    break
  }
  if (!updated) throw new Error('V oficiálním tiskopisu chybí datová část.')
  return doc.save({ addDefaultPage: false, updateFieldAppearances: false, useObjectStreams: false })
}
