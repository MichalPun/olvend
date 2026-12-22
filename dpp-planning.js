const monthLimit = 25 * 60
const monthWarning = 20 * 60
const yearLimit = 300 * 60
const yearWarning = 270 * 60
const monthFormat = new Intl.DateTimeFormat('cs-CZ', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char])

function duration(minutes) {
  return Math.floor(minutes / 60) + ' h ' + String(minutes % 60).padStart(2, '0') + ' min'
}

function limitText(value, limit, warning, target = 'limitu') {
  if (value > limit) return 'Překročeno o ' + duration(value - limit)
  if (value === limit) return 'Dosaženo'
  if (value >= warning) return 'Zbývá ' + duration(limit - value) + ' do ' + target
  return ''
}

export function mountDppPlanning(supabase, panel, dateInput, { watchDate = true } = {}) {
  const overview = panel.querySelector('[data-dpp-overview]')
  const editors = panel.querySelector('[data-dpp-editors]')
  const status = panel.querySelector('[data-dpp-status]')
  let data
  let loadedDate
  let revision = 0
  let drafts = []
  let pending = false

  function renderOverview() {
    const month = monthFormat.format(new Date(loadedDate + 'T12:00:00Z'))
    overview.innerHTML = data.people.map(person => {
      const planned = Number(person.planned_minutes)
      const actual = Number(person.actual_minutes)
      const draft = drafts.find(route => String(route.employeeId) === person.employee_id)
      const saved = draft?.routeId && data.routes.find(route => String(route.id) === String(draft.routeId)
        && route.employee_id === person.employee_id && route.counts_for_dpp)
      const prospective = draft ? planned - Number(saved?.planned_minutes || 0) + Math.max(0, Math.round(draft.minutes)) : 0
      const monthAlert = limitText(planned, monthLimit, monthWarning, 'cíle')
      const yearAlert = limitText(actual, yearLimit, yearWarning)
      return '<div class="dpp-card"><strong>' + escape(person.name) + '</strong>'
        + '<div>Plán DPP · ' + escape(month) + ' <b>' + duration(planned) + ' / 25 h</b></div>'
        + (monthAlert ? '<div class="dpp-warning">' + monthAlert + '</div>' : '')
        + (draft ? '<div>Pokud bude návrh na DPP <b>' + duration(prospective) + '</b>'
          + (prospective >= monthWarning ? ' · <span class="dpp-warning">' + limitText(prospective, monthLimit, monthWarning, 'cíle') + '</span>' : '')
          + '</div>' : '')
        + '<div>Skutečná práce na DPP · ' + loadedDate.slice(0, 4) + ' <b>' + duration(actual) + ' / 300 h</b></div>'
        + (yearAlert ? '<div class="dpp-warning">' + yearAlert + '</div>' : '')
        + (person.unmarked ? '<div class="dpp-warning">Trasy bez označení v měsíci: ' + person.unmarked + '</div>' : '')
        + (person.missing_plan ? '<div class="dpp-warning">Trasy DPP bez časového plánu: ' + person.missing_plan + '</div>' : '')
        + (person.unconfirmed_days ? '<div class="dpp-warning">Dny s dokončenou trasou DPP bez záznamu práce v roce: ' + person.unconfirmed_days + '</div>' : '')
        + '</div>'
    }).join('')
  }

  function renderEditors() {
    const names = new Map(data.people.map(person => [person.employee_id, person.name]))
    const routes = [...data.routes].sort((a, b) => Number(b.planning_date === loadedDate) - Number(a.planning_date === loadedDate))
    editors.innerHTML = '<div class="dpp-forms"><h3>Označení uložených tras pro měsíční součet</h3><p>Označení slouží pro přehled hodin. Nemění posádku ani přiřazení ve mzdách.</p>'
      + (routes.length ? routes.map(route => '<form data-route="' + escape(route.id) + '" class="dpp-row">'
        + '<span>' + escape(route.planning_date.split('-').reverse().join('. ')) + ' · <b>' + escape(names.get(route.employee_id))
        + '</b> · ' + escape(route.title || 'Trasa #' + route.id)
        + (route.planned_minutes ? ' · ' + duration(route.planned_minutes) : ' · chybí časový plán') + '</span>'
        + '<select required name="dpp" aria-label="Započítání trasy do plánu DPP"><option value="" disabled'
        + (route.counts_for_dpp == null ? ' selected' : '') + '>Vyberte</option><option value="yes"'
        + (route.counts_for_dpp === true ? ' selected' : '') + '>Započítat do DPP</option><option value="no"'
        + (route.counts_for_dpp === false ? ' selected' : '') + '>Mimo DPP</option></select>'
        + '<button type="submit">Uložit</button></form>').join('') : '<p>Ve vybraném měsíci nejsou uložené trasy ke kontrole.</p>')
      + '<h3>Skutečná práce za vybraný den</h3>'
      + '<p>Zadejte denní součet za každou dohodu podle evidence pracovní doby, bez přestávek, dovolené a dalších náhrad. Hodnota 0 odebere dříve zadaný součet.</p>'
      + (data.people.some(person => person.agreements.length) ? data.people.flatMap(person => person.agreements.map(agreement =>
        '<form data-contract="' + escape(agreement.id) + '" class="dpp-row dpp-actual"><b>' + escape(person.name) + ' · '
        + escape(agreement.job_title || 'DPP') + '</b><label>Minuty <input name="minutes" type="number" step="1" min="0" max="1440" required value="'
        + escape(agreement.minutes) + '"></label><label>Podklad <input name="evidence" required minlength="3" maxlength="300" value="'
        + escape(agreement.note) + '" placeholder="Např. schválená docházka"></label><button type="submit">Uložit</button></form>'
      )).join('') : '<p>Pro tento den není k dispozici podepsaná DPP nebo jde o budoucí datum.</p>')
      + '</div>'
  }

  async function refresh() {
    const date = dateInput.value
    if (!date) {
      panel.hidden = true
      return
    }
    const token = ++revision
    if (loadedDate !== date) {
      overview.innerHTML = ''
      editors.innerHTML = ''
      if (!panel.hidden) status.textContent = 'Načítám přehled pro vybraný den…'
    }
    const { data: result, error } = await supabase.rpc('payroll_dpp_planning_overview', { p_date: date })
    if (token !== revision || date !== dateInput.value) return
    if (error) {
      data = null
      overview.innerHTML = ''
      editors.innerHTML = ''
      status.textContent = 'Přehled DPP se nepodařilo načíst. Obnovte stránku.'
      panel.hidden = false
      return
    }
    data = result
    loadedDate = date
    panel.hidden = !result.people.length
    if (panel.hidden) return
    status.textContent = ''
    renderOverview()
    renderEditors()
  }

  panel.addEventListener('submit', async event => {
    event.preventDefault()
    const form = event.target
    if (pending || !data || loadedDate !== dateInput.value) return
    const values = new FormData(form)
    const route = data.routes.find(item => String(item.id) === form.dataset.route)
    const button = form.querySelector('button')
    pending = true
    button.disabled = true
    status.textContent = 'Ukládám…'
    try {
      const { error } = route
        ? await supabase.rpc('payroll_set_dpp_route_mark', {
            p_route: route.id, p_employee: route.employee_id, p_date: route.planning_date, p_dpp: values.get('dpp') === 'yes'
          })
        : await supabase.rpc('payroll_record_dpp_actual', {
            p_contract: form.dataset.contract, p_date: loadedDate, p_minutes: Number(values.get('minutes')), p_evidence: values.get('evidence')
          })
      if (error) throw error
      await refresh()
      if (status.textContent === '') status.textContent = 'Uloženo.'
    } catch (error) {
      status.textContent = error.message || 'Uložení se nezdařilo.'
    } finally {
      pending = false
      button.disabled = false
    }
  })

  if (watchDate) dateInput.addEventListener('change', () => {
    drafts = []
    void refresh()
  })
  return {
    refresh,
    showDrafts(routes) {
      drafts = routes
      if (data?.people.length && loadedDate === dateInput.value) renderOverview()
    }
  }
}
