import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { PDFDocument, rgb } from 'https://esm.sh/pdf-lib@1.17.1'
import fontkit from 'https://esm.sh/@pdf-lib/fontkit@1.1.1'
import { renderPayrollPdf } from '../_shared/payroll/payroll-payslip-pdf.mjs'
import { settlePayroll2027, limits2027 } from '../_shared/payroll/payroll-settlement-2027.mjs'
import { contractsForPayrollMonth } from '../_shared/payroll/payroll-2027.mjs'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: cors })
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
const assetBase = Deno.env.get('APP_PUBLIC_URL') || 'https://olvend.onrender.com'
const dueMonth = (today: Date) => new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric', month: '2-digit', timeZone: 'Europe/Prague',
}).format(today)
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const monthPattern = /^2027-(0[1-9]|1[0-2])$/
const compareAllocations = (list: any[]) => JSON.stringify(list.map((row) =>
  [row.source_type, row.source_id, row.work_date, row.employee_id, row.contract_id, row.assigned_minutes, row.assigned_at]))

async function actorFor(request: Request) {
  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || ''
  if (!token) return null
  const { data: { user }, error } = await db.auth.getUser(token)
  if (error || !user) return null
  const { data: employee } = await db.from('employees')
    .select('id,role,permissions,active').eq('auth_user_id', user.id).maybeSingle()
  return employee?.active !== false &&
    (String(employee?.role).toLowerCase() === 'admin' || employee?.permissions?.payroll === true) ? employee : null
}

function dataFor(response: any) {
  if (response.error) throw new Error('Načtení podkladů pro mzdy selhalo.')
  return response.data
}

async function prepare(employeeId: string, month: string, input: any, actorId: string) {
  if (!UUID.test(employeeId) || !monthPattern.test(month) || month >= dueMonth(new Date())) {
    throw new Error('Výplatu připravte za ukončený měsíc roku 2027.')
  }
  if (input?.reviewed !== true || !Array.isArray(input?.rows)) throw new Error('Nejdřív ověřte měsíční podklady.')
  const numberOfMonth = Number(month.slice(5))
  const endDay = new Date(Date.UTC(2027, numberOfMonth, 0)).getUTCDate()
  const from = month + '-01'
  const to = month + '-' + endDay
  const [profile, rawContracts, allocations, statements, legacy, earlier, routes, vacations] = (await Promise.all([
    db.from('payroll_employee_profiles').select('tax_residency_code,data_verified_at,pension_recipient,health_insurer_code').eq('employee_id', employeeId).single(),
    db.from('payroll_employment_contracts')
      .select('id,employment_kind,job_title,pay_type,base_amount,valid_from,valid_to,version_group_id,version_no,record_state,signed_on,small_scale_employment')
      .eq('employee_id', employeeId).lte('valid_from', to),
    db.from('payroll_day_allocations').select('*').eq('employee_id', employeeId).gte('work_date', from).lte('work_date', to)
      .order('work_date').order('source_type').order('source_id'),
    db.from('payroll_tax_declaration_versions').select('*,payroll_tax_declaration_children(id,claimed)').eq('employee_id', employeeId)
      .eq('tax_year', 2027).eq('status', 'signed'),
    db.from('payroll_tax_declarations').select('signed').eq('employee_id', employeeId).eq('tax_year', 2027).maybeSingle(),
    db.from('payroll_settlements_2027').select('period_month,result').eq('employee_id', employeeId).lt('period_month', from).not('published_at', 'is', null),
    db.from('route_plans').select('id,execution_status,planning_date')
      .eq('planned_employee_id', employeeId).gte('planning_date', from).lte('planning_date', to)
      .in('execution_status', ['assigned', 'in_progress', 'done']),
    db.from('hr_requests').select('id,status,date_from,date_to,request_type')
      .eq('employee_id', employeeId).lte('date_from', to).gte('date_to', from),
  ])).map(dataFor)
  if (!profile.data_verified_at || profile.tax_residency_code !== 'CZ' || profile.pension_recipient || !profile.health_insurer_code) {
    throw new Error('Ověřte pojišťovnu, daňovou rezidenci a případné zvláštní nároky zaměstnance.')
  }
  const contracts = contractsForPayrollMonth(rawContracts, month)
  if (!contracts.length || contracts.length !== input.rows.length || contracts.some((c: any) =>
    c.record_state === 'draft' || !c.signed_on || c.changesInMonth || c.valid_from > from || (c.valid_to && c.valid_to < to))) {
    throw new Error('Výpočet vyžaduje podepsané vztahy se stejnou sazbou za celý měsíc.')
  }
  const effective = statements.filter((entry: any) => entry.signed_at && (entry.valid_from_month ?? 1) <= numberOfMonth &&
    (entry.valid_to_month ?? 12) >= numberOfMonth)
  const signed = effective[0]
  if (effective.length > 1 || (!signed && legacy?.signed) || signed?.other_employer_declaration ||
      signed?.student_credit || signed?.ztp_p_credit || signed?.disability_credit_level ||
      signed?.payroll_tax_declaration_children?.some((child: any) => child.claimed)) {
    throw new Error('Prohlášení nebo další slevy vyžadují zvláštní mzdové zpracování.')
  }
  if (numberOfMonth > 1 && earlier.length !== numberOfMonth - 1) throw new Error('Chybí předchozí uzavřená období pro kontrolu ročních základů.')
  const routeTime = allocations.filter((entry: any) => entry.source_type === 'route')
  if (routes.some((route: any) => route.execution_status !== 'done' ||
      !routeTime.some((entry: any) => entry.source_id === route.id && entry.work_date === route.planning_date)) ||
      routeTime.some((entry: any) => !routes.some((route: any) => route.id === entry.source_id))) {
    throw new Error('Některá trasa ještě nemá uzavřený plán přiřazený k úvazku.')
  }
  const vacationTime = allocations.filter((entry: any) => entry.source_type === 'vacation')
  if (vacations.some((entry: any) => entry.status === 'pending' || (entry.status === 'approved' && entry.request_type !== 'vacation')) ||
      vacations.some((entry: any) => entry.status === 'approved' && entry.request_type === 'vacation' &&
        !vacationTime.some((allocation: any) => allocation.source_id === entry.id)) ||
      vacationTime.some((allocation: any) => !vacations.some((entry: any) => entry.id === allocation.source_id && entry.status === 'approved'))) {
    throw new Error('Nepřítomnosti v tomto měsíci je třeba ověřit nebo přiřadit k úvazku.')
  }

  const prepared = contracts.map((contract: any) => {
    const row = input.rows.find((entry: any) => entry.id === contract.id)
    if (!row) throw new Error('Chybí měsíční údaje k pracovnímu vztahu.')
    const time = allocations.filter((entry: any) => entry.contract_id === contract.id)
    const total = (kind: string) => time.filter((entry: any) => entry.source_type === kind)
      .reduce((sum: number, entry: any) => sum + entry.assigned_minutes, 0)
    if (row.claimedWorkMinutes !== total('route') + total('attendance') || row.claimedVacationMinutes !== total('vacation')) {
      throw new Error('Přiřazená docházka nebo dovolená se změnila. Obnovte výpočet.')
    }
    return {
      ...row,
      id: contract.id,
      title: contract.job_title,
      kind: contract.employment_kind,
      payType: contract.pay_type,
      rateCents: contract.base_amount == null ? null : Math.round(Number(contract.base_amount) * 100),
      socialSmallScale: contract.small_scale_employment,
      paidWorkMinutes: total('route') + total('attendance'),
      vacationMinutes: total('vacation'),
      source: total('route') ? 'route' : 'attendance',
      vacationLedger: row.vacationLedger || null,
    }
  })

  if (![0, limits2027.healthMinimumCents].includes(input.healthMinimumCents)) {
    throw new Error('Při dílčím zdravotním minimu je nutná individuální kontrola.')
  }
  const result = settlePayroll2027({
    month,
    contracts: prepared,
    tax: { declarationSigned: Boolean(signed), taxpayerCredit: signed?.taxpayer_credit === true },
    healthMinimumCents: input.healthMinimumCents,
    otherDeductions: input.otherDeductions,
    deductionsReviewed: input.deductionsReviewed,
    socialBaseYearToDateCents: earlier.reduce((sum: number, row: any) => sum + row.result.socialBaseCents, 0),
  })
  const { data, error } = await db.from('payroll_settlements_2027').insert({
    employee_id: employeeId, period_month: from, inputs: input, result,
    source_snapshot: { contracts, allocations, taxDeclarationId: signed?.id ?? null, insurerCode: profile.health_insurer_code },
    prepared_by: actorId,
  }).select('id,result').single()
  if (error) throw new Error('Výsledek se nepodařilo uložit.')
  return data
}

async function publish(settlementId: string, actorId: string) {
  if (Deno.env.get('PAYROLL_ENABLE_PUBLICATION') !== 'true') {
    throw new Error('Běží zkušební režim. Výplatnice zaměstnancům se zatím nevydávají.')
  }
  if (!UUID.test(settlementId)) throw new Error('Chybí identifikátor schválené výplaty.')
  const item = dataFor(await db.from('payroll_settlements_2027').select('*').eq('id', settlementId).single())
  if (item.payslip_id) return { payslipId: item.payslip_id }
  const employee = dataFor(await db.from('employees').select('name,surname').eq('id', item.employee_id).single())
  const currentSources = dataFor(await db.from('payroll_day_allocations')
    .select('*').eq('employee_id', item.employee_id).gte('work_date', item.period_month)
    .lt('work_date', new Date(Date.UTC(2027, Number(item.period_month.slice(5, 7)), 1)).toISOString().slice(0, 10))
    .order('work_date').order('source_type').order('source_id'))
  if (compareAllocations(currentSources) !== compareAllocations(item.source_snapshot.allocations)) {
    throw new Error('Docházka se po výpočtu změnila. Připravte novou verzi.')
  }
  const pdfAsset = async (path: string) => {
    const response = await fetch(`${assetBase}/assets/${path}`)
    if (!response.ok) throw new Error('Logo nebo písmo pro výplatnici se nepodařilo načíst.')
    return new Uint8Array(await response.arrayBuffer())
  }
  const [regularFont, boldFont, logoPng] = await Promise.all([
    pdfAsset('fonts/Aptos-Narrow.ttf'),
    pdfAsset('fonts/Aptos-Narrow-Bold.ttf'),
    pdfAsset('olmika-logo.png'),
  ])
  const pdf = await renderPayrollPdf({ PDFDocument, rgb, fontkit, regularFont, boldFont, logoPng }, {
    employeeName: [employee.name, employee.surname].filter(Boolean).join(' '),
    settlement: item.result, reference: `OLVEND · ${item.id}`, generatedAt: item.prepared_at, sample: false,
  })
  const path = `${item.employee_id}/${item.period_month}/${item.id}.pdf`
  const filename = `Vyplatnice_${item.result.month}.pdf`
  const { error: uploadError } = await db.storage.from('payroll-payslips').upload(path, pdf, { contentType: 'application/pdf', upsert: false })
  if (uploadError && String((uploadError as any).statusCode) !== '409') {
    throw new Error('PDF se nepodařilo uložit do soukromého úložiště.')
  }
  const { data: payslipId, error } = await db.rpc('payroll_publish_generated_slip', {
    p_settlement: item.id, p_actor: actorId, p_path: path, p_file_name: filename, p_size: pdf.length,
  })
  if (error) throw new Error('Výplatnici se nepodařilo vydat. Zkontrolujte existující výplatnici za toto období.')
  return { payslipId }
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors })
  if (request.method !== 'POST') return json({ error: 'Metoda není podporována.' }, 405)
  const actor = await actorFor(request)
  if (!actor) return json({ error: 'Přístup odepřen.' }, 403)
  try {
    const body = await request.json()
    if (body.action === 'prepare') return json(await prepare(body.employeeId, body.month, body.input, actor.id))
    if (body.action === 'publish' && body.approved === true) return json(await publish(body.settlementId, actor.id))
    return json({ error: 'Zvolte přípravu nebo schválené vydání.' }, 400)
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Výplatu se nepodařilo zpracovat.' }, 422)
  }
})
