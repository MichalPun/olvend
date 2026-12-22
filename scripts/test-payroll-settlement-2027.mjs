import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import * as pdf from '../vendor/pdf/pdf-lib-1.17.1.mjs'
import fontkit from '../vendor/pdf/fontkit-1.1.1.mjs'
import { fillZpmvPdf } from '../payroll-zpmv-pdf-2027.mjs'
import { aggregatePayroll2027, limits2027, plannedMinutesForRoute, settlePayroll2027, vacationInHours } from '../payroll-settlement-2027.mjs'
import { createJmhzCalculationData2027, createVzpPpz2027, createHealthPpz2027, createHealthHoz2027, healthPaymentDueDate2027, healthPaymentOverview2027 } from '../payroll-filings-2027.mjs'
import { planTaxCorrection } from '../payroll-jmhz-2027.mjs'
import { januaryDryRun, samplePayer, sampleHealthEvents } from '../payroll-dry-run-2027.mjs'

test('mzda operátora vychází z celkového plánu; údaje o skutečné jízdě se nepoužijí', () => {
  const plan = { route_payload: { route_time_budget: { estimated_total_minutes: 381.4, maximum_minutes: 480 } },
    actual_drive_minutes: 200, payable_minutes: 338, estimated_drive_minutes: 180, estimated_service_minutes: 120 }
  assert.equal(plannedMinutesForRoute(plan), 381)
  assert.equal(plannedMinutesForRoute({ estimated_drive_minutes: 71, estimated_service_seconds: 828 }), 85)
  assert.equal(plannedMinutesForRoute({ actual_drive_minutes: 200 }), null)
})

test('dovolená DPP vznikne až po 28 dnech a 80 hodinách; zůstatky zůstávají po úvazcích', () => {
  const values = { kind: 'dpp', entitlementWeeks: 4, eligibleMinutes: 4_800, continuousDays: 28, carryMinutes: 0, usedMinutes: 120 }
  assert.equal(vacationInHours(values).entitledHours, 7)
  assert.equal(vacationInHours(values).balanceMinutes, 300)
  assert.equal(vacationInHours({ ...values, eligibleMinutes: 4_799 }).entitledHours, 0)
  assert.equal(vacationInHours({ ...values, continuousDays: 27 }).entitledHours, 0)
})

test('lednový souběh HPP, plánovaná DPP a jednatel má ověřený hrubý i čistý výsledek', () => {
  const { settlement } = januaryDryRun()[0]
  assert.equal(settlement.details[0].baseCents, 2_952_381)
  assert.equal(settlement.details[0].vacationPayCents, 152_000)
  assert.equal(settlement.details[0].roundingCents, 19)
  assert.equal(settlement.grossCents, 4_654_300)
  assert.equal(settlement.socialEmployeeCzk, 2_205)
  assert.equal(settlement.healthEmployeeCzk, 1_532)
  assert.equal(settlement.tax.totalAdvanceCzk, 4_420)
  assert.equal(settlement.netCents, 3_838_600)
})

test('souběžná DPP blízko limitu a nesouvisející odměna jednatele nezakládají společné sociální pojištění', () => {
  const [sample] = januaryDryRun()
  const options = { month: '2027-01', healthMinimumCents: limits2027.healthMinimumCents,
    socialBaseYearToDateCents: 0, tax: { declarationSigned: true } }
  const result = settlePayroll2027({ ...options, contracts: sample.settlement.details })
  assert.equal(result.details[1].socialInsured, false)
  assert.equal(result.details[2].healthInsured, true)
  const above = settlePayroll2027({ ...options, contracts: sample.settlement.details.map((row) =>
    row.kind === 'dpp' ? { ...row, bonusCents: 100, additionalEarnings: [{ label: 'Prémie', amountCents: 100 }] } : row) })
  assert.equal(above.details[1].socialInsured, true)
  assert.equal(above.details[1].healthInsured, true)
})

test('položky mzdy se zúčtují jednotlivě a ověřené srážky mění částku k výplatě', () => {
  const [sample] = januaryDryRun()
  const rows = sample.settlement.details.map((row) => row.kind !== 'hpp' ? row : {
    ...row, bonusCents: undefined,
    additionalEarnings: [{ label: 'Provozní prémie', amountCents: 15_000 }, { label: 'Příplatek za přesčas', amountCents: 5_000 }],
  })
  const input = {
    month: '2027-01', contracts: rows, healthMinimumCents: limits2027.healthMinimumCents,
    socialBaseYearToDateCents: 0, tax: { declarationSigned: true },
    otherDeductions: [{ label: 'Srážka podle dohody', amountCents: 10_000 }],
  }
  assert.throws(() => settlePayroll2027(input), /Potvrďte kontrolu/)
  const result = settlePayroll2027({ ...input, deductionsReviewed: true })
  assert.deepEqual(result.details[0].additionalEarnings, rows[0].additionalEarnings)
  assert.equal(result.grossCents, sample.settlement.grossCents + 20_000)
  assert.deepEqual(result.otherDeductions, input.otherDeductions)
  assert.equal(result.payableCents, result.netCents - 10_000)
  assert.throws(() => settlePayroll2027({ ...input, deductionsReviewed: true,
    otherDeductions: [{ label: '', amountCents: 10_000 }] }), /název/)
  assert.throws(() => settlePayroll2027({ ...input, deductionsReviewed: true,
    otherDeductions: [{ label: 'Srážka podle dohody', amountCents: 9_000_000 }] }), /převyšují/)
  assert.throws(() => settlePayroll2027({ ...input, contracts: [
    { ...rows[0], bonusCents: 20_000, additionalEarnings: [] }, ...rows.slice(1),
  ] }), /Rozepište/)
})

test('PPZ započte osobu jednou a součet pojistného odpovídá výsledkům výplat', () => {
  const people = januaryDryRun()
  const xml = createVzpPpz2027({
    month: '2027-01', settlements: people,
    payer: { number: '1234567800', name: 'Test & test s.r.o.', street: 'Ukázková', houseNumber: '12', city: 'Brno', postalCode: '60200' },
  })
  assert.match(xml, /<pocetZamestnancu>3<\/pocetZamestnancu>/)
  assert.match(xml, new RegExp(`<soucetPojistneho>${aggregatePayroll2027(people).healthTotalCzk}</soucetPojistneho>`))
  assert.match(xml, /Test &amp; test/)
  assert.equal(createJmhzCalculationData2027({ month: '2027-01', settlements: people }).employees[0].contracts.length, 3)
})


test('ČPZP používá vlastní schéma, adresuje pojišťovnu 205 a rozlišuje opravný přehled', () => {
  const settlements = januaryDryRun().map((row) => ({ ...row, insurerCode: '205' }))
  const input = { month: '2027-01', insurerCode: '205', payer: samplePayer, settlements, type: 'opravny' }
  const ppz = createHealthPpz2027(input)
  assert.match(ppz, /xmlns="http:\/\/xmlns.vzp.cz\/PrehledPlatbyZamestnavatele\/v1"/)
  assert.match(ppz, /<kodZdravotniPojistovny>205<\/kodZdravotniPojistovny>/)
  assert.match(ppz, /<typPrehledu>opravny<\/typPrehledu>/)
  assert.throws(() => createHealthPpz2027({ ...input, insurerCode: '111' }), /stejnou pojišťovnu/)
  assert.throws(() => createHealthPpz2027({ ...input, insurerCode: '211' }), /oficiální formulář/)
  assert.throws(() => createHealthPpz2027({ ...input, type: 'neplatny' }), /řádný nebo opravný/)
})

test('HOZ validuje skutečné datum a XML názvy podle pojišťovny', () => {
  const input = { insurerCode: '205', payer: samplePayer, events: sampleHealthEvents }
  assert.match(createHealthHoz2027(input), /<zmenaZamestance>\s*<kodzmeny>P<\/kodzmeny>/)
  assert.match(createHealthHoz2027({ ...input, insurerCode: '111' }), /<zmenaZamestnance>\s*<kodZmeny>P<\/kodZmeny>/)
  assert.throws(() => createHealthHoz2027({ ...input, events: [{ ...sampleHealthEvents[0], date: '2027-02-29' }] }), /datum změny/)
  assert.throws(() => createHealthHoz2027({ ...input, events: [...input.events, ...input.events] }), /duplicitní/)
})

test('lednové minimum a platební podklad používají 3 362 Kč se splatností 22. února', () => {
  const hpp = { ...januaryDryRun()[0].settlement.details[0], rateCents: 2_000_000, vacationMinutes: 0 }
  const settlement = settlePayroll2027({ month:'2027-01', contracts:[hpp], healthMinimumCents:limits2027.healthMinimumCents,
    socialBaseYearToDateCents:0, tax:{ declarationSigned:true } })
  assert.equal(healthPaymentDueDate2027('2027-01'), '2027-02-22')
  assert.equal(healthPaymentDueDate2027('2027-12'), '2028-01-20')
  const overview = healthPaymentOverview2027({ month:'2027-01', insurerCode:'111', payerNumber:'1234567890',
    settlements:[{ ...januaryDryRun()[0], insurerCode:'111', settlement }] })
  assert.equal(overview.dueDate, '2027-02-22')
  assert.equal(overview.premiumCzk, 3362)
  assert.equal(settlement.healthEmployeeCzk + settlement.healthEmployerCzk, 3362)
})

test('oprava příjmu zahrnuje jen dotčený měsíc a skutečně podané lednové a roční údaje', () => {
  const input = { errorPeriod:'2026-12', cause:'income-higher', effect:'over', taxAssessed:'yes' }
  assert.equal(planTaxCorrection(input).route, 'refund')
  assert.deepEqual(planTaxCorrection({ ...input, refundSettled:true, reportedJanuaryAffected:true,
    reportedAnnualAffected:true, annualPeriod:'2027-03' }).periods, ['2026-12','2027-01','2027-03'])
  assert.deepEqual(planTaxCorrection({ ...input, refundSettled:true }).periods, ['2026-12'])
  assert.equal(planTaxCorrection({ ...input, cause:'tax', effect:'under', fault:'employee', employeeAgreement:'no' }).route, 'notice')
  assert.equal(planTaxCorrection({ errorPeriod:'2026-12', cause:'returned' }).route, 'manual')
})

test('ZP MV ČR vytváří PDF přehledu a v HOZ zachová datový paket oficiálního formuláře', async () => {
  const asset = name => readFile(new URL('../assets/' + name, import.meta.url))
  const [template, hozTemplate, font] = await Promise.all([
    asset('payroll/zpmv-ppz.pdf'), asset('payroll/zpmv-hoz.pdf'), asset('fonts/Aptos-Narrow.ttf'),
  ])
  const options = { month: '2027-01', preparedOn: '2027-02-10', payer: samplePayer }
  const input = {
    ...options, kind: 'ppz', type: 'radny', payer: { ...samplePayer, phone: '+420 222 333 444' }, fontkit, font,
    settlements: januaryDryRun().map((row, index) => ({ ...row, insurerCode: index ? '211' : '111' })).slice(1),
  }
  const report = await pdf.PDFDocument.load(await fillZpmvPdf(pdf, template, input))
  assert.match(report.getTitle(), /ZP MV ČR/)
  assert.equal(report.getPage(0).getWidth(), 595)
  await assert.rejects(() => fillZpmvPdf(pdf, template, { ...input, payer: { ...samplePayer, phone: '12345' } }), /devítimístné/)
  const workers = await pdf.PDFDocument.load(await fillZpmvPdf(pdf, hozTemplate, {
    ...options, kind: 'hoz', events: sampleHealthEvents,
  }))
  const data = workers.catalog.getAcroForm().dict.lookup(pdf.PDFName.of('XFA'), pdf.PDFArray)
  let packets = ''
  for (let i = 0; i < data.size() - 1; i += 2) {
    if (data.get(i).decodeText() === 'datasets') {
      packets = new TextDecoder().decode(pdf.decodePDFRawStream(data.lookup(i + 1, pdf.PDFRawStream)).decode())
    }
  }
  assert.match(packets, /<ObdPoj>01\/2027<\/ObdPoj>/)
  assert.match(packets, /<PojDatZme>01\.01\.2027<\/PojDatZme>/)
})
