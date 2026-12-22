const whole = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 0 })
const fractional = new Intl.NumberFormat('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const space = (value) => value.replace(/[\u00a0\u202f]/g, ' ')
const number = (value) => space((Number.isInteger(value) ? whole : fractional).format(value))
const money = (value) => `${number(value)} Kč`
const hours = (minutes) => minutes % 60 === 0
  ? `${minutes / 60} h`
  : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`
const kindNames = { hpp: 'HPP', dpp: 'DPP', dpc: 'DPČ', executive: 'Výkon funkce' }

const pageSize = [595.28, 841.89]
const left = 43
const width = pageSize[0] - 2 * left
const right = left + width
const footerTop = 55
const continuationNameBaseline = 728

export async function renderPayrollPdf(
  { PDFDocument, rgb, fontkit, regularFont, boldFont, logoPng },
  { employeeName, settlement, reference, generatedAt, sample },
) {
  const document = await PDFDocument.create()
  document.registerFontkit(fontkit)
  const regular = await document.embedFont(regularFont, { subset: true })
  const bold = await document.embedFont(boldFont, { subset: true })
  const logo = logoPng ? await document.embedPng(logoPng) : null
  document.setTitle(`Výplatnice ${settlement.month} - ${employeeName}`)
  document.setAuthor('OLMIKA s.r.o.')
  document.setCreationDate(new Date(generatedAt))
  document.setModificationDate(new Date(generatedAt))

  const color = (hex) => rgb(...hex.match(/../g).map((part) => parseInt(part, 16) / 255))
  const palette = {
    ink: color('17212D'),
    secondary: color('475467'),
    rule: color('DFE4EA'),
    // Odstíny sekce Moje › K podpisu a dokumenty v OLVEND Mobil.
    deepBlue: color('214A73'),
    heroShade: color('152B43'),
    heroMuted: color('D7E0E9'),
    heroRule: color('456585'),
    blueTint: color('EAF4FF'),
    net: color('8FC8FF'),
    insurance: color('D7E0E9'),
    taxSegment: color('FBBABD'),
    otherSegment: color('F8D69B'),
    tax: color('A33742'),
    redTint: color('F8ECEC'),
    white: color('FFFFFF'),
  }
  const monthLabel = new Intl.DateTimeFormat('cs-CZ', {
    month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(`${settlement.month}-01T12:00:00Z`))
  const otherDeductions = settlement.otherDeductions ?? []
  const otherCents = otherDeductions.reduce((sum, item) => sum + item.amountCents, 0)
  const payableCents = settlement.payableCents ?? settlement.netCents
  let page
  let y

  function drawText(value, x, at, { size = 11, font = regular, fill = palette.ink, align = 'left', maxWidth } = {}) {
    const text = String(value)
    if (maxWidth && font.widthOfTextAtSize(text, size) > maxWidth) {
      size *= maxWidth / font.widthOfTextAtSize(text, size)
    }
    const measured = font.widthOfTextAtSize(text, size)
    const offset = align === 'right' ? measured : align === 'center' ? measured / 2 : 0
    page.drawText(text, { x: x - offset, y: at, font, size, color: fill })
    return measured
  }

  function wrap(value, font, size, available) {
    const words = String(value).trim().split(/\s+/).flatMap((word) => {
      if (font.widthOfTextAtSize(word, size) <= available) return [word]
      const parts = ['']
      for (const char of word) {
        const last = parts.length - 1
        if (font.widthOfTextAtSize(parts[last] + char, size) > available) parts.push(char)
        else parts[last] += char
      }
      return parts
    })
    const lines = ['']
    for (const word of words) {
      const last = lines.length - 1
      const candidate = lines[last] ? `${lines[last]} ${word}` : word
      if (font.widthOfTextAtSize(candidate, size) > available) lines.push(word)
      else lines[last] = candidate
    }
    return lines
  }

  function rectangle(x, bottom, w, h, fill) {
    page.drawRectangle({ x, y: bottom, width: w, height: h, color: fill })
  }

  function rounded(x, bottom, w, h, radius, fill) {
    rectangle(x + radius, bottom, w - 2 * radius, h, fill)
    rectangle(x, bottom + radius, w, h - 2 * radius, fill)
    for (const cx of [x + radius, x + w - radius]) {
      for (const cy of [bottom + radius, bottom + h - radius]) {
        page.drawCircle({ x: cx, y: cy, size: radius, color: fill })
      }
    }
  }

  function rule(x, at, w) {
    page.drawLine({ start: { x, y: at }, end: { x: x + w, y: at }, thickness: 0.6, color: palette.rule })
  }

  function tag(label, x, baseline, { fill = palette.blueTint, ink = palette.deepBlue, align = 'left' } = {}) {
    const size = 9.5
    const w = bold.widthOfTextAtSize(label, size) + 15
    const start = align === 'right' ? x - w : x
    rounded(start, baseline - 4.5, w, 17, 5, fill)
    drawText(label, start + 7.5, baseline, { size, font: bold, fill: ink })
    return w
  }

  function startPage(first) {
    page = document.addPage(pageSize)
    if (logo) {
      const w = 119
      const h = w * logo.height / logo.width
      page.drawImage(logo, { x: left - 3, y: 792, width: w, height: h })
    } else {
      drawText('OLMIKA', left, 804, { size: 19, font: bold })
    }
    drawText('OLMIKA s.r.o.  ·  IČO 04579968', right, 806, { align: 'right', size: 10, fill: palette.secondary })
    rule(left, 782, width)
    drawText(first ? 'Výplatnice' : 'Výplatnice · pokračování', left, first ? 743 : 750, { size: first ? 35 : 26, font: bold })
    drawText(monthLabel, right, first ? 748 : 754, { size: 17, font: bold, align: 'right', fill: palette.deepBlue })
    const sampleWidth = sample
      ? tag('Zkušební výpočet', right, first ? 720 : continuationNameBaseline, { fill: palette.redTint, ink: palette.tax, align: 'right' })
      : 0
    const lines = wrap(employeeName, bold, 15, width - sampleWidth - 16)
    const start = first ? 720 : continuationNameBaseline
    lines.forEach((value, index) => drawText(value, left, start - index * 17, { size: 15, font: bold }))
    y = start - (lines.length - 1) * 17 - 21
  }

  function ensureSpace(height) {
    if (y - height < footerTop) startPage(false)
  }

  function ring(cx, cy, segments, ratioLabel) {
    const radius = 30
    page.drawCircle({ x: cx, y: cy, size: radius, borderColor: palette.heroRule, borderWidth: 6 })
    const active = segments.filter(({ cents }) => cents > 0)
    const total = active.reduce((sum, segment) => sum + segment.cents, 0)
    if (!total) return
    if (active.length === 1) {
      page.drawCircle({ x: cx, y: cy, size: radius, borderColor: active[0].fill, borderWidth: 6 })
    } else {
      let start = -Math.PI / 2
      for (const { cents, fill } of active) {
        const span = 2 * Math.PI * cents / total
        const gap = Math.min(0.065, span / 5)
        const a = start + gap
        const b = start + span - gap
        const path = `M ${(Math.cos(a) * radius).toFixed(3)} ${(Math.sin(a) * radius).toFixed(3)} A ${radius} ${radius} 0 ${b - a > Math.PI ? 1 : 0} 1 ${(Math.cos(b) * radius).toFixed(3)} ${(Math.sin(b) * radius).toFixed(3)}`
        page.drawSvgPath(path, { x: cx, y: cy, borderColor: fill, borderWidth: 6 })
        start += span
      }
    }
    drawText(`${Math.round(100 * segments[0].cents / total)} %`, cx, cy + 1, { size: 16, font: bold, fill: palette.white, align: 'center' })
    drawText(ratioLabel, cx, cy - 11, { size: 8, fill: palette.heroMuted, align: 'center' })
  }

  function summary() {
    const top = y
    const panelHeight = 154
    const x = left + 18
    const net = number(payableCents / 100)
    const tax = settlement.tax.totalAdvanceCzk
    const insurance = settlement.socialEmployeeCzk + settlement.healthEmployeeCzk
    rounded(left, top - panelHeight, width, panelHeight, 13, palette.heroShade)
    rounded(left, top - 104, width, 104, 13, palette.deepBlue)
    rectangle(left, top - 104, width, 13, palette.deepBlue)
    if (settlement.grossCents > 0) page.drawCircle({ x: x + 3, y: top - 24, size: 3, color: palette.net })
    const includesExtra = Boolean(settlement.sickPayCents || settlement.exemptIncomeCents)
    drawText(otherCents || includesExtra ? 'K výplatě' : 'Čistá výplata', settlement.grossCents > 0 ? x + 12 : x, top - 28,
      { size: 13, font: bold, fill: palette.heroMuted })
    const measured = drawText(net, x, top - 78, { size: 49, font: bold, fill: palette.white, maxWidth: width - 179 })
    drawText('Kč', x + measured + 8, top - 75, { size: 23, font: bold, fill: palette.heroMuted })
    if (settlement.grossCents > 0) {
      ring(right - 58, top - 55, [
        { cents: payableCents, fill: palette.net },
        { cents: insurance * 100, fill: palette.insurance },
        { cents: tax * 100, fill: palette.taxSegment },
        { cents: otherCents, fill: palette.otherSegment },
      ],includesExtra ? 'z příjmů' : 'z hrubé mzdy')
    }
    const metrics = [
      ['Hrubá mzda', settlement.grossCents / 100, null],
      ['Pojistné zaměstnance', insurance, palette.insurance],
      ['Daň po slevách', tax, palette.taxSegment],
    ]
    if (otherCents) metrics.push(['Další srážky', otherCents / 100, palette.otherSegment])
    const metricWidth = (width - 36) / metrics.length
    metrics.forEach(([label, amount, dot], index) => {
      const offset = x + index * metricWidth
      if (dot) page.drawCircle({ x: offset + 2.5, y: top - 117, size: 2.5, color: dot })
      const start = dot ? offset + 10 : offset
      drawText(label, start, top - 120, { size: 10, fill: palette.heroMuted, maxWidth: metricWidth - 14 })
      drawText(money(amount), start, top - 141, { size: 15, font: bold, fill: palette.white, maxWidth: metricWidth - 20 })
    })
    y = top - panelHeight - 24
  }

  function heading(label, x, baseline) {
    drawText(label, x, baseline, { font: bold, size: 16 })
  }

  function amountLayout(label, value, w, size = 11.5) {
    const reserved = Math.min(w * 0.48, bold.widthOfTextAtSize(value, size) + 9)
    const lines = wrap(label, regular, size, w - reserved)
    return { reserved, lines, height: 19 + (lines.length - 1) * 13 }
  }

  function amountRows(rows, x, baseline, w, { size = 11.5, continueAt } = {}) {
    let cursor = baseline
    for (const [label, value, muted = false] of rows) {
      const { reserved, lines, height } = amountLayout(label, value, w, size)
      if (continueAt && cursor - height < footerTop) cursor = continueAt()
      lines.forEach((line, index) => drawText(line, x, cursor - index * 13, { size, fill: muted ? palette.secondary : palette.ink }))
      drawText(value, x + w, cursor, { size, align: 'right', font: muted ? regular : bold, maxWidth: reserved - 7 })
      cursor -= height
    }
    return cursor
  }

  function incomeItems(contract) {
    const baseNames = { hpp: 'Základní mzda', dpp: 'Základní odměna z dohody', dpc: 'Základní odměna z dohody',
      executive: 'Odměna za výkon funkce' }
    const items = [[baseNames[contract.kind] || 'Základní složka', money(contract.baseCents / 100)]]
    if (contract.vacationPayCents) items.push([`Náhrada za dovolenou · ${hours(contract.vacationMinutes)}`, money(contract.vacationPayCents / 100)])
    if (contract.holidayPayCents) items.push(['Náhrada za svátek', money(contract.holidayPayCents / 100)])
    const additional = contract.additionalEarnings ?? []
    if (additional.reduce((total, item) => total + item.amountCents, 0) !== (contract.bonusCents ?? 0)) {
      throw new Error('Doplňte názvy a částky dalších složek mzdy a výplatu znovu připravte.')
    }
    for (const { label, amountCents } of additional) items.push([label, money(amountCents / 100)])
    if (contract.roundingCents) items.push(['Zaokrouhlení mzdy', money(contract.roundingCents / 100), true])
    return items
  }

  function income() {
    ensureSpace(75)
    heading('Složky hrubé mzdy', left, y)
    y -= 15
    for (const contract of settlement.details) {
      const kind = kindNames[contract.kind] || 'Pracovní vztah'
      const labelX = left + 72
      const reserved = 123
      const titleLines = wrap(contract.title || kind, bold, 13, width - 72 - reserved)
      const items = incomeItems(contract)
      const timeRow = contract.kind !== 'executive'
      const headerHeight = 34 + (titleLines.length - 1) * 15 + (timeRow ? 17 : 0)
      const itemsHeight = items.reduce((total, [label, value]) => total + amountLayout(label, value, right - labelX).height, 0)
      const continuationHeight = continuationNameBaseline - 21 - 15 - footerTop
      const blockHeight = headerHeight + (headerHeight + itemsHeight <= continuationHeight ? itemsHeight : 38)
      if (y - blockHeight < footerTop) {
        startPage(false)
        heading('Složky hrubé mzdy', left, y)
        y -= 15
      }
      rule(left, y + 3, width)
      tag(kind, left, y - 14)
      titleLines.forEach((line, index) => drawText(line, labelX, y - 14 - index * 15, { size: 13, font: bold }))
      drawText(money(contract.grossCents / 100), right, y - 14, { size: 14.5, font: bold, align: 'right', maxWidth: reserved - 7 })
      y -= 30 + (titleLines.length - 1) * 15
      if (timeRow) {
        const label = contract.source === 'route' ? 'Započteno z plánu tras' : 'Započtená pracovní doba'
        drawText(`${label}  ·  ${hours(contract.paidWorkMinutes)}`, labelX, y, { size: 10.5, fill: palette.secondary })
        y -= 17
      }
      y = amountRows(items, labelX, y, right - labelX, { continueAt: () => {
        startPage(false)
        const label = `${kind} · ${contract.title || kind} · pokračování`
        wrap(label, bold, 13, width).forEach((line) => {
          drawText(line, left, y, { size: 13, font: bold })
          y -= 15
        })
        return y - 6
      } }) - 5
    }
    rule(left, y + 3, width)
    y -= 21
  }

  function details() {
    const tax = settlement.tax
    const deductions = [
      ['Sociální pojištění', money(settlement.socialEmployeeCzk)],
      ['Zdravotní pojištění', money(settlement.healthEmployeeCzk)],
      ['Záloha na daň', money(tax.totalAdvanceCzk)],
    ]
    if (settlement.healthMinimumAdjustmentCzk) {
      deductions.splice(2, 0, ['Doplatek do minima v pojistném', money(settlement.healthMinimumAdjustmentCzk), true])
    }
    if (tax.separateDppAdvanceCzk || tax.separateOtherAdvanceCzk) {
      if (tax.regularAdvanceCzk) deductions.push(['Z toho běžná záloha', money(tax.regularAdvanceCzk), true])
      if (tax.separateDppAdvanceCzk) deductions.push(['Z toho záloha ze samostatného základu DPP', money(tax.separateDppAdvanceCzk), true])
      if (tax.separateOtherAdvanceCzk) deductions.push(['Záloha z ostatního samostatného základu', money(tax.separateOtherAdvanceCzk), true])
    }
    if (tax.taxpayerCreditCzk) deductions.push(['Uplatněná sleva na poplatníka', money(tax.taxpayerCreditCzk), true])
    if (otherCents || settlement.sickPayCents || settlement.exemptIncomeCents) {
      deductions.push(['Čistá mzda po dani a pojistném', money(settlement.netCents / 100), true])
      for (const { label, amountCents } of otherDeductions) deductions.push([label, money(amountCents / 100)])
    }
    if (settlement.sickPayCents) deductions.push(['Plus náhrada za nemoc',money(settlement.sickPayCents/100)])
    if (settlement.mealAllowance?.exemptCents) deductions.push([`Plus stravenkový paušál · ${settlement.mealAllowance.shifts.length} směn`,
      money(settlement.mealAllowance.exemptCents/100)])
    for (const {label,amountCents} of settlement.exemptIncome || []) deductions.push([label,money(amountCents/100)])
    const deductionTitle = 'Daň, pojistné a vyúčtování'

    const vacation = settlement.details.filter((contract) => contract.vacation).map((contract) => {
      const value = contract.vacation
      const label = contract.title ? `${kindNames[contract.kind]} · ${contract.title}` : kindNames[contract.kind]
      return {
        label,
        balance: `${hours(Math.abs(value.balanceMinutes))} ${value.balanceMinutes < 0 ? 'předem' : 'zbývá'}`,
        use: `Nárok ${value.entitledHours} h  ·  převod ${hours(value.carryMinutes)}  ·  čerpáno ${hours(value.usedMinutes)}`,
      }
    })
    const columnsGap = 31
    const columnWidth = (width - columnsGap) / 2
    const vacationTop = 20
    const vacationHeight = (entry, boxWidth) => {
      const titles = wrap(entry.label, bold, 11.5, boxWidth * 0.62)
      const usage = wrap(entry.use, regular, 10.5, boxWidth)
      return 14 * titles.length + 13 * usage.length + 10
    }
    function vacationRows(x, start, w, paginate) {
      let cursor = start
      for (const entry of vacation) {
        if (paginate && cursor - vacationHeight(entry, w) < footerTop) {
          startPage(false)
          heading('Dovolená', x, y)
          cursor = y - vacationTop
        }
        const titleLines = wrap(entry.label, bold, 11.5, w * 0.62)
        titleLines.forEach((line, index) => drawText(line, x, cursor - 14 * index, { size: 11.5, font: bold }))
        drawText(entry.balance, x + w, cursor, { size: 11.5, align: 'right', font: bold, fill: palette.deepBlue, maxWidth: w * 0.35 })
        const usage = wrap(entry.use, regular, 10.5, w)
        usage.forEach((line, index) => drawText(line, x, cursor - 14 * titleLines.length - 13 * index, { size: 10.5, fill: palette.secondary }))
        cursor -= vacationHeight(entry, w)
      }
      return cursor
    }
    const deductionHeight = deductions.reduce((total, [label, value]) => total + amountLayout(label, value, columnWidth).height, 22)
    const shortVacationHeight = vacation.reduce((total, entry) => total + vacationHeight(entry, columnWidth), vacationTop)
    if (vacation.length && y - Math.max(deductionHeight, shortVacationHeight) >= footerTop) {
      heading(deductionTitle, left, y)
      amountRows(deductions, left, y - 21, columnWidth)
      heading('Dovolená', left + columnWidth + columnsGap, y)
      vacationRows(left + columnWidth + columnsGap, y - vacationTop, columnWidth, false)
      return
    }
    ensureSpace(45)
    heading(deductionTitle, left, y)
    y = amountRows(deductions, left, y - 21, width, { continueAt: () => {
      startPage(false)
      heading(deductionTitle, left, y)
      return y - 21
    } }) - 13
    if (vacation.length) {
      ensureSpace(vacationTop + vacationHeight(vacation[0], width))
      heading('Dovolená', left, y)
      vacationRows(left, y - vacationTop, width, true)
    }
  }

  startPage(true)
  summary()
  income()
  details()
  const pages = document.getPages()
  for (const [index, footerPage] of pages.entries()) {
    page = footerPage
    rule(left, 42, width)
    drawText(reference, left, 28, { size: 9, fill: palette.secondary, maxWidth: width - 60 })
    drawText(`${index + 1} / ${pages.length}`, right, 28, { size: 9, align: 'right', fill: palette.secondary })
  }
  return document.save()
}
