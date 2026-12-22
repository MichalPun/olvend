const statusLabel = { open: 'Doplňte slevy a období', returned: 'Vráceno k doplnění', submitted: 'Čeká na kontrolu', reviewed: 'Zkontrolováno mzdovou účtárnou' }

export function bindMobileTaxChoices(client, root = document) {
  const button = root.getElementById('payrollTaxChoicesAlert')
  const dialog = root.getElementById('payrollTaxChoicesDialog')
  const form = root.getElementById('payrollTaxChoicesForm')
  const inputs = form.elements
  const options = dialog.querySelector('[data-tax-options]')
  const status = dialog.querySelector('[role=status]')
  const submit = form.querySelector('button[type=submit]')
  let current = null

  function render() {
    button.hidden = !current
    if (!current) return
    button.querySelector('strong').textContent = `Daňové prohlášení ${current.tax_year}`
    button.querySelector('small').textContent = statusLabel[current.status]
    dialog.querySelector('h2').textContent = `Daňové prohlášení ${current.tax_year}`
  }

  function updateOptions() {
    const apply = inputs.choice.value === 'olmika'
    options.hidden = !apply
    options.disabled = !apply
  }

  async function load() {
    const { data, error } = await client.rpc('payroll_get_my_tax_choices')
    if (error) return false
    current = data || null
    render()
    return true
  }

  button.addEventListener('click', () => {
    if (!current) return
    form.reset()
    inputs.choice.value = current.choice || ''
    inputs.from_month.value = current.from_month || ''
    inputs.taxpayer_credit.checked = current.taxpayer_credit
    inputs.disability_level.value = current.disability_level ?? 0
    inputs.ztp_p_credit.checked = current.ztp_p_credit
    inputs.student_credit.checked = current.student_credit
    inputs.claims_children.checked = current.claims_children
    form.querySelector('[data-tax-choices]').disabled = !['open', 'returned'].includes(current.status)
    submit.hidden = form.querySelector('[data-tax-choices]').disabled
    status.textContent = current.review_note || statusLabel[current.status]
    updateOptions()
    dialog.showModal()
  })
  dialog.querySelector('[data-tax-close]').addEventListener('click', () => dialog.close())
  inputs.choice.addEventListener('change', updateOptions)
  form.addEventListener('submit', async event => {
    event.preventDefault()
    if (!current || !['open', 'returned'].includes(current.status)) return
    submit.disabled = true
    status.textContent = 'Ukládám odpověď…'
    try {
      const { error } = await client.rpc('payroll_submit_my_tax_choices', {
        p_declaration_id: current.declaration_id,
        p_choice: inputs.choice.value,
        p_from_month: inputs.from_month.value ? Number(inputs.from_month.value) : null,
        p_taxpayer_credit: inputs.taxpayer_credit.checked,
        p_disability_level: Number(inputs.disability_level.value),
        p_ztp_p_credit: inputs.ztp_p_credit.checked,
        p_student_credit: inputs.student_credit.checked,
        p_claims_children: inputs.claims_children.checked,
      })
      if (error) throw error
      current = { ...current, status: 'submitted' }
      render()
      form.querySelector('[data-tax-choices]').disabled = true
      submit.hidden = true
      status.textContent = 'Odpověď je uložená a čeká na kontrolu.'
      await load()
    } catch (error) {
      status.textContent = error.message || 'Odpověď se nepodařilo uložit. Zkuste to znovu.'
    } finally { submit.disabled = false }
  })
  return load
}
