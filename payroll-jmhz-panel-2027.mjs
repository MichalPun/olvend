import { applyClosedWagesToMonthlyXml, linkMonthlyCorrection, planTaxCorrection, validateFilingXml } from './payroll-jmhz-2027.mjs?v=payroll-registration'

import { beginPayrollIsds } from './payroll-isds.mjs'

const option = (value, label) => `<option value="${value}">${label}</option>`
const choice = (name, label, values) => `<label class="workbench-field">${label}<select name="${name}" required>${option('', 'Vyberte')}${values.map(([value, title]) => option(value, title)).join('')}</select></label>`
const yesNo = [['yes', 'Ano'], ['no', 'Ne']]
const xmlInput = (name, label) => `<label class="workbench-field">${label}<input type="file" name="${name}" accept=".xml,text/xml,application/xml" required></label>`

async function readFile(input) {
  const file = input.files[0]
  if (!file || file.size > 12_000_000) throw new Error('Zvolte XML do 12 MB.')
  const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  const encoding = source.match(/^<\?xml[^?]*encoding\s*=\s*['"]([^'"]+)/i)?.[1]
  if (encoding && encoding.toLowerCase() !== 'utf-8') throw new Error('Uložte XML v kódování UTF-8.')
  return source
}

function save(result) {
  const url = URL.createObjectURL(new Blob([result.xml], { type: 'application/xml;charset=UTF-8' }))
  const link = document.createElement('a')
  link.download = result.name
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

function wireExport(form, prepare) {
  const message = form.querySelector('output')
  const download = form.querySelector('[data-file-download]')
  const databox = form.querySelector('[data-isds]')
  let prepared
  let revision = 0
  download.onclick = () => { if (prepared) save(prepared) }
  databox.onclick = async () => {
    if (!prepared) return
    const started = revision
    databox.disabled = true
    try { await beginPayrollIsds(prepared) } catch (error) {
      if (started === revision) message.textContent = error.message
    } finally { databox.disabled = false }
  }
  const invalidate = () => {
    revision++
    prepared = null
    download.hidden = databox.hidden = true
    message.textContent = ''
  }
  form.addEventListener('change', invalidate)
  form.addEventListener('invalidate-export', invalidate)
  form.onsubmit = async (event) => {
    event.preventDefault()
    invalidate()
    const started = revision
    const button = form.querySelector('[type=submit]')
    button.disabled = true
    message.textContent = 'Ověřuji soubor proti schématu ČSSZ…'
    try {
      const result = await prepare(form.elements)
      if (started === revision) {
        prepared = result
        message.textContent = result.summary
        download.hidden = databox.hidden = false
      }
    } catch (error) {
      if (started === revision) message.textContent = error.message
    } finally {
      button.disabled = false
    }
  }
}

const payer = '<label class="workbench-field">Variabilní symbol ČSSZ<input name="payer" type="text" inputmode="numeric" pattern="[0-9]{10}" maxlength="10" required></label>'
const actions = '<div class="workbench-actions"><button type="submit" class="switch">Ověřit XML</button><button type="button" class="switch" hidden data-file-download>Stáhnout ověřené XML</button><button type="button" class="switch primary" hidden data-isds>Připravit v datové schránce</button></div><output role="status" aria-live="polite"></output>'
const portal = '<a href="https://eportal.cssz.cz/" target="_blank" rel="noopener">Otevřít ePortál ČSSZ</a>'

export function renderJmhzPanel(host, { month, calculation }) {
  host.innerHTML = `
    <section class="worksheet-section"><h3>Řádné měsíční hlášení · ${month}</h3>
      <p class="muted">Vložte úplný XML podklad se zaměstnavatelem a povinnými údaji. Je-li uzávěrka hotová, lze přenést zúčtované mzdy podle ID zaměstnání. Ostatní údaje zkontrolujte podle katalogu kontrol 1.5.0.5 na ePortálu.</p>
      <form class="workbench-form" data-monthly>
        <div class="workbench-row">${payer}${xmlInput('source', 'Úplný XML podklad JMHZ')}</div>
        <label><input type="checkbox" name="wages" ${calculation ? '' : 'disabled'}> Doplnit zúčtované mzdy z vydaných výplat podle ID zaměstnání</label>
        ${actions}
      </form>
    </section>
    <section class="worksheet-section"><h3>Přihlášky a odhlášky zaměstnanců</h3>
      <p><a class="switch" href="./payroll-registration.html">Otevřít registrace ČSSZ</a></p>
      <p class="muted">Už vyplněné XML ověřte zde.</p>
      <form class="workbench-form" data-registration>
        <div class="workbench-row">${payer}${xmlInput('source', 'XML podklad REGZEC')}</div>${actions}
      </form>
    </section>
    <section class="worksheet-section"><h3>Oprava údajů pro Finanční správu</h3>
      <form class="workbench-form" data-tax-plan>
        <div class="workbench-row">
          <label class="workbench-field">Měsíc chyby<input name="errorPeriod" type="month" value="${month}" min="2026-01" max="2027-12" required></label>
          ${choice('cause', 'Druh chyby', [['tax','Daň, záloha nebo bonus'],['income-higher','Příjem měl být vyšší'],['income-lower','Příjem měl být nižší'],['returned','Vrácený původně správně zdaněný příjem']])}
          ${choice('effect', 'Dopad na zaměstnance', [['over','Vyšší daň nebo nižší bonus'],['under','Nižší daň nebo vyšší bonus'],['none','Bez dopadu na daň nebo bonus']])}
          ${choice('taxAssessed', 'Je už daň vyměřena?', yesNo)}
          ${choice('fault', 'Kdo zavinil nižší daň nebo vyšší bonus?', [['employee','Zaměstnanec'],['employer','Zaměstnavatel nebo nejasné zavinění']])}
          ${choice('employeeAgreement', 'Dohoda o nápravě se zaměstnancem?', yesNo)}
        </div>
        <label><input type="checkbox" name="refundSettled"> Rozdíl ve prospěch zaměstnance byl uhrazen</label>
        <label><input type="checkbox" name="reportedJanuaryAffected"> Oprava mění už vykázané lednové potvrzení</label>
        <label><input type="checkbox" name="reportedAnnualAffected"> Oprava mění už vykázané roční zúčtování</label>
        <label class="workbench-field">Měsíc vykázaného ročního zúčtování<input name="annualPeriod" type="month"></label>
        <div class="workbench-actions"><button type="submit" class="switch">Určit období oprav</button></div>
        <output role="status" aria-live="polite"></output>
      </form>
      <form class="workbench-form" data-correction hidden>
        <div class="workbench-row">${payer}
          <label class="workbench-field">Období opravného podání<select name="month" required></select></label>
          ${xmlInput('original', 'Původní přijaté řádné XML')}
          ${xmlInput('source', 'Připravené opravné XML s opravenými údaji')}
        </div>${actions}
      </form>
      <p class="muted">Validace XSD a vazby v XML probíhá v prohlížeči. Přijetí a další věcné kontroly potvrzuje ČSSZ po podání. ${portal}</p>
    </section>`
  const monthly = host.querySelector('[data-monthly]')
  const registration = host.querySelector('[data-registration]')
  const correction = host.querySelector('[data-correction]')
  const taxPlan = host.querySelector('[data-tax-plan]')

  wireExport(monthly, async (fields) => {
    let source = await readFile(fields.source)
    const payer = fields.payer.value
    const initial = await validateFilingXml(source, { month, payer })
    if (initial.type !== 'R') throw new Error('Pro opravy použijte průvodce níže.')
    let count = 0
    if (fields.wages.checked && calculation) {
      const filled = applyClosedWagesToMonthlyXml(source, calculation)
      source = filled.xml
      count = filled.count
      await validateFilingXml(source, { month, payer })
    }
    return { xml: source, name: `JMHZ_${month}.xml`,
      summary: `XSD ${initial.version} vyhovuje.${count ? ` Doplněné zúčtované mzdy: ${count}. Zkontrolujte navazující částky ve formulářích.` : ''}` }
  })
  wireExport(registration, async (fields) => {
    const source = await readFile(fields.source)
    const status = await validateFilingXml(source, { payer: fields.payer.value, registration: true })
    return { xml: source, name: status.kind === 'reg' ? 'REGZEC_2027.xml' : 'REGZEC_2026.xml', summary: `XSD ${status.version} vyhovuje. Počet registračních vět: ${status.count}.` }
  })
  wireExport(correction, async (fields) => {
    const [before, after] = await Promise.all([readFile(fields.original), readFile(fields.source)])
    const options = { month: fields.month.value, payer: fields.payer.value }
    await validateFilingXml(before, options)
    await validateFilingXml(after, options)
    const source = linkMonthlyCorrection(before, after, options.month)
    const result = await validateFilingXml(source, options)
    return { xml: source, name: `JMHZ_${options.month}_opravne.xml`,
      summary: `Opravné XML je navázané na řádné podání a vyhovuje XSD ${result.version}.` }
  })
  function updatePlanFields() {
    const fields = taxPlan.elements
    const returned = fields.cause.value === 'returned'
    const historicalUnderpayment = fields.taxAssessed.value === 'yes' && fields.effect.value === 'under'
    for (const name of ['effect', 'taxAssessed', 'fault', 'employeeAgreement']) {
      const enabled = !returned && (name === 'fault' ? historicalUnderpayment
        : name === 'employeeAgreement' ? historicalUnderpayment && fields.fault.value === 'employee' : true)
      fields[name].disabled = !enabled
      fields[name].parentElement.hidden = !enabled
    }
    fields.annualPeriod.disabled = !fields.reportedAnnualAffected.checked
  }
  taxPlan.addEventListener('change', () => {
    updatePlanFields()
    correction.hidden = true
    correction.dispatchEvent(new Event('invalidate-export'))
    taxPlan.querySelector('output').textContent = ''
  })
  updatePlanFields()
  taxPlan.onsubmit = (event) => {
    event.preventDefault()
    const fields = taxPlan.elements
    const message = taxPlan.querySelector('output')
    correction.hidden = true
    correction.dispatchEvent(new Event('invalidate-export'))
    try {
      const values = Object.fromEntries([...new FormData(taxPlan)])
      const plan = planTaxCorrection({ ...values, refundSettled: fields.refundSettled.checked,
        reportedJanuaryAffected: fields.reportedJanuaryAffected.checked, reportedAnnualAffected: fields.reportedAnnualAffected.checked })
      const periods = plan.periods.filter((period) => !period.startsWith('2028-'))
      message.textContent = [plan.message, plan.periods.length ? plan.periods.join(', ') : '',
        periods.length < plan.periods.length ? 'Pro období 2028 použijte schéma platné pro daný rok v ePortálu.' : ''].filter(Boolean).join(' ')
      if (periods.length) {
        correction.elements.month.replaceChildren(...periods.map((period) => new Option(period, period)))
        correction.hidden = false
      }
    } catch (error) {
      message.textContent = error.message
    }
  }
}
