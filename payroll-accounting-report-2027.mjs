import { aggregatePayroll2027 } from './payroll-settlement-2027.mjs'

const money = new Intl.NumberFormat('cs-CZ', { minimumFractionDigits:2,maximumFractionDigits:2 })
const monthLabel = new Intl.DateTimeFormat('cs-CZ', { month:'long',year:'numeric',timeZone:'UTC' })
const types = {hpp:'HPP',dpp:'DPP',dpc:'DPČ',executive:'Výkon funkce'}
const sum = (rows, read) => rows.reduce((total,row)=>total+read(row),0)
const minutes = value => money.format(value/60) + ' h'
const currency = value => money.format(value/100)

export function accountingPayrollSummary2027(month, employees) {
  if (!/^2027-(0[1-9]|1[0-2])$/.test(month) || !employees.length
    || employees.some(row=>!row.employeeId || row.settlement?.month !== month)
    || new Set(employees.map(row=>row.employeeId)).size !== employees.length) throw new Error('Vyúčtování vyžaduje uzavřené výplaty jednoho měsíce.')
  const settlements = employees.map(row=>row.settlement)
  const {socialEmployerCzk,socialEmployeeCzk,healthTotalCzk,ordinaryTaxCzk,separateTaxCzk,netCents} = aggregatePayroll2027(employees)
  const healthEmployeeCzk = sum(settlements,row=>row.healthEmployeeCzk)
  const grossCents = sum(settlements,row=>row.grossCents)
  const sickPayCents=sum(settlements,row=>row.sickPayCents ?? 0)
  const exemptIncomeCents=sum(settlements,row=>row.exemptIncomeCents ?? 0)
  const mealAllowanceCents=sum(settlements,row=>row.mealAllowance?.amountCents ?? 0)
  const taxableMealCents=sum(settlements,row=>row.mealAllowance?.taxableCents ?? 0)
  const mealShifts=sum(settlements,row=>row.mealAllowance?.shifts.length ?? 0)
  const healthEmployerCzk = healthTotalCzk - healthEmployeeCzk
  const insurerGroups = new Map()
  for (const {insurerCode,settlement} of employees) {
    if (!settlement.details.some(row=>row.healthInsured)) continue
    const code = insurerCode || 'Neznámá'
    const group = insurerGroups.get(code) || {code,count:0,baseCents:0,employeeCzk:0,employerCzk:0}
    group.count++
    group.baseCents += settlement.healthBaseCents
    group.employeeCzk += settlement.healthEmployeeCzk
    group.employerCzk += settlement.healthEmployerCzk
    insurerGroups.set(code,group)
  }
  return {
    month, employees, grossCents, netCents, payableCents:sum(settlements,row=>row.payableCents),
    bankCents:sum(employees.filter(row=>row.paymentMethod==='bank'),row=>row.settlement.payableCents),
    cashCents:sum(employees.filter(row=>row.paymentMethod==='cash'),row=>row.settlement.payableCents),
    withoutMethodCents:sum(employees.filter(row=>!['bank','cash'].includes(row.paymentMethod)),row=>row.settlement.payableCents),
    workedMinutes:sum(settlements,row=>sum(row.details,contract=>contract.paidWorkMinutes)),
    socialBaseCents:sum(settlements,row=>row.socialBaseCents),socialEmployerCzk,socialEmployeeCzk,
    healthBaseCents:sum(settlements,row=>row.healthBaseCents),healthEmployerCzk,healthEmployeeCzk,
    ordinaryTaxCzk,separateTaxCzk,sickPayCents,exemptIncomeCents,mealAllowanceCents,taxableMealCents,mealShifts, deductionsCents:sum(settlements,row=>sum(row.otherDeductions || [],item=>item.amountCents)),
    costsCents:grossCents + sickPayCents + exemptIncomeCents + 100*(socialEmployerCzk+healthEmployerCzk),
    insurers:[...insurerGroups.values()].sort((a,b)=>a.code.localeCompare(b.code,'cs')),
  }
}

export async function renderAccountingPayrollPdf2027({ PDFDocument,rgb,fontkit,regularFont,boldFont }, data, {sample=false}={}) {
  const pdf = await PDFDocument.create()
  pdf.registerFontkit(fontkit)
  pdf.setTitle(`Vyúčtování mezd | ${data.month}`)
  const normal = await pdf.embedFont(regularFont,{subset:true})
  const bold = await pdf.embedFont(boldFont,{subset:true})
  const navy = rgb(.13,.23,.35)
  const light = rgb(.94,.96,.98)
  const muted = rgb(.29,.35,.43)
  const width = 842
  const height = 595
  const start = 35
  const end = width-start
  const period = monthLabel.format(new Date(data.month+'-01T12:00:00Z'))
  let page
  let y
  function text(value,x,fromTop,{font=normal,size=10,color=navy,right=false,max=0}={}) {
    let output = String(value ?? '—').replace(/\s+/g,' ').trim()
    if (max && font.widthOfTextAtSize(output,size)>max) {
      while (output && font.widthOfTextAtSize(output+'…',size)>max) output=output.slice(0,-1)
      output+='…'
    }
    const offset = right ? font.widthOfTextAtSize(output,size) : 0
    page.drawText(output,{x:x-offset,y:height-fromTop,font,size,color})
  }
  function line(fromTop) {
    page.drawLine({start:{x:start,y:height-fromTop},end:{x:end,y:height-fromTop},thickness:.6,color:rgb(.80,.85,.90)})
  }
  function newPage(title) {
    page = pdf.addPage([width,height])
    text(sample?'OLMIKA s.r.o. · MODELOVÁ DATA':'OLMIKA s.r.o. · IČ 04579968',start,34,{font:bold,size:11})
    text(title,start,62,{font:bold,size:23})
    text(period,end,61,{font:bold,size:14,right:true})
    line(74)
    y=93
  }
  function amount(label,value) {
    text(label,start+9,y)
    text(currency(value),end-9,y,{right:true})
    y+=18
  }
  function band(label) {
    page.drawRectangle({x:start,y:height-y-6,width:end-start,height:20,color:light})
    text(label,start+9,y,{font:bold})
    y+=20
  }
  newPage('Vyúčtování mezd')
  band(`Souhrn za zaměstnavatele · ${data.employees.length} osob · ${minutes(data.workedMinutes)} práce`)
  amount('Hrubé mzdy a odměny',data.grossCents)
  amount('Zálohová daň po slevách',data.ordinaryTaxCzk*100)
  amount('Srážková daň',data.separateTaxCzk*100)
  amount('Další evidované srážky',data.deductionsCents)
  amount('Čisté mzdy po dani a pojistném',data.netCents)
  amount('Náhrady za nemoc hrazené zaměstnavatelem',data.sickPayCents)
  amount('Nezdanitelné peněžní příjmy celkem',data.exemptIncomeCents)
  amount(`Z toho stravenkový paušál osvobozený · ${data.mealShifts} směn po 130 Kč`,data.mealAllowanceCents-data.taxableMealCents)
  if (data.taxableMealCents) amount('Zdaněná část stravenkového paušálu již v hrubé mzdě',data.taxableMealCents)
  amount('Vyúčtování · celkem k výplatě',data.payableCents)
  text(`Na účet ${currency(data.bankCents)} Kč   ·   Hotově ${currency(data.cashCents)} Kč${data.withoutMethodCents ? `   ·   Bez údaje o způsobu ${currency(data.withoutMethodCents)} Kč` : ''}`,start+9,y,{color:muted,size:9})
  y+=17
  y+=6
  band('Pojistné a mzdové náklady')
  amount('Vyměřovací základ sociálního pojištění',data.socialBaseCents)
  amount('Sociální pojištění · zaměstnanci / zaměstnavatel',100*(data.socialEmployeeCzk+data.socialEmployerCzk))
  text(`${money.format(data.socialEmployeeCzk)} / ${money.format(data.socialEmployerCzk)} Kč`,390,y-18)
  amount('Vyměřovací základ zdravotního pojištění',data.healthBaseCents)
  amount('Zdravotní pojištění · zaměstnanci / zaměstnavatel',100*(data.healthEmployeeCzk+data.healthEmployerCzk))
  text(`${money.format(data.healthEmployeeCzk)} / ${money.format(data.healthEmployerCzk)} Kč`,390,y-18)
  amount('Mzdové náklady včetně odvodů zaměstnavatele',data.costsCents)
  y+=6
  band('Zdravotní pojištění podle pojišťovny')
  for (const group of data.insurers) {
    if (y>520) newPage('Zdravotní pojištění · pokračování')
    text(`${group.code} · ${group.count} osob · vyměřovací základ ${currency(group.baseCents)} Kč`,start+9,y)
    text(`zaměstnanci ${money.format(group.employeeCzk)} · zaměstnavatel ${money.format(group.employerCzk)} Kč`,end-9,y,{right:true})
    y+=18
  }
  if (y>517) newPage('Rozsah mzdového výstupu')
  text('Souhrn vychází z uzavřených mzdových výpočtů za vybrané období.',start,y+14,{color:muted,size:9})

  const cols = [370,470,545,665,end-9]
  const detailHeader = () => {
    band('Úvazky a výplaty po zaměstnancích')
    text('Pracovní vztah',start+9,y,{font:bold})
    for (const [index,label] of ['Práce','Základní mzda','Dovolená','Další složky','Hrubá mzda'].entries()) {
      text(label,cols[index],y,{font:bold,right:true})
    }
    y+=18
  }
  newPage('Rozpis po zaměstnancích')
  detailHeader()
  for (const employee of data.employees) {
    const row = employee.settlement
    if (y + 80 + row.details.length*16 > 546) {newPage('Rozpis · pokračování');detailHeader()}
    line(y-10)
    text(employee.employeeName,start+9,y,{font:bold,size:12,max:560})
    y+=18
    for (const detail of row.details) {
      if (y>522) {newPage('Rozpis · pokračování');detailHeader();text(employee.employeeName,start+9,y,{font:bold});y+=17}
      text(`${types[detail.kind] || detail.kind} · ${detail.title || ''}`,start+9,y,{max:240})
      const values = [detail.kind==='executive'?'—':minutes(detail.paidWorkMinutes),currency(detail.baseCents),
        detail.kind==='executive'?'—':minutes(detail.vacationMinutes),currency(detail.bonusCents+detail.holidayPayCents+detail.vacationPayCents+detail.roundingCents),
        currency(detail.grossCents)]
      for (const [i,value] of values.entries()) text(value,cols[i],y,{right:true})
      y+=16
    }
    text(`Soc. poj. ${money.format(row.socialEmployeeCzk)} Kč  ·  Zdr. poj. ${money.format(row.healthEmployeeCzk)} Kč  ·  Daň ${money.format(row.tax.totalAdvanceCzk)} Kč`,start+9,y,{size:9})
    text(`Čistá mzda ${currency(row.netCents)} Kč`,end-9,y,{font:bold,right:true})
    y+=16
    text(`Náhrada za nemoc ${currency(row.sickPayCents ?? 0)} Kč  ·  Nezdanitelné příjmy ${currency(row.exemptIncomeCents ?? 0)} Kč  ·  z toho paušál ${currency(row.mealAllowance?.exemptCents ?? 0)} Kč`,start+9,y,{size:9})
    text(`Vyúčtování ${currency(row.payableCents)} Kč`,end-9,y,{font:bold,right:true})
    y+=22
  }
  for (const [index,current] of pdf.getPages().entries()) {
    page=current
    line(555)
    text(sample?'Ukázkový výstup k ověření struktury':'Mzdová uzávěrka · OLVEND · Interní účetní podklad',start,573,{size:9,color:muted})
    text(`${index+1} / ${pdf.getPageCount()}`,end,573,{size:9,right:true,color:muted})
  }
  return pdf.save()
}

export async function downloadAccountingPayrollPdf2027(month, employees, sample=false) {
  const [pdf,{default:fontkit},regularFont,boldFont] = await Promise.all([
    import('./vendor/pdf/pdf-lib-1.17.1.mjs'), import('./vendor/pdf/fontkit-1.1.1.mjs'),
    ...['Aptos-Narrow.ttf','Aptos-Narrow-Bold.ttf'].map(async name=>{
      const response=await fetch('./assets/fonts/'+name)
      if (!response.ok) throw new Error('Nepodařilo se načíst písmo výstupu.')
      return new Uint8Array(await response.arrayBuffer())
    }),
  ])
  const bytes = await renderAccountingPayrollPdf2027({...pdf,fontkit,regularFont,boldFont},accountingPayrollSummary2027(month,employees),{sample})
  const url = URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}))
  const link = document.createElement('a')
  link.href = url
  link.download = `Vyuctovani_mezd_${month}${sample?'_UKAZKA':''}.pdf`
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),30_000)
}
