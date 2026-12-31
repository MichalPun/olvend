const countedStatuses = new Set([
  'ready_for_payment', 'in_payment_batch', 'settled', 'handoff_ready', 'exported'
])

const stockCategories = new Set(['goods_resale', 'ingredients', 'consumables'])

const budgetKeys = {
  fuel: '1_5_nafta_do_vozidel_myti_a_dz',
  vehicle_service: '1_6_opravy_vozidel',
  vehicle_rent: '1_4_splatky_vozidel',
  telecom: '1_7_mobil_gps_internet',
  accounting: '1_8_programy_a_licence',
  energy: '1_9_nespecifikovane_vydaje',
  office: '1_9_nespecifikovane_vydaje',
  waste: '1_9_nespecifikovane_vydaje',
  marketing: '1_9_nespecifikovane_vydaje',
  warehouse_rent: '1_3_najemne'
}

function invoiceBudgetKey(row, plannedKeys) {
  if (row.category_key === 'software') {
    return plannedKeys.has('1_8_programy_a_licence_rezerva')
      ? '1_8_programy_a_licence_rezerva'
      : '1_8_programy_a_licence'
  }
  if (row.category_key === 'rent') {
    const machineRent = /\bag\s+foods\b/i.test(row.supplier_name || '')
      || /pronájem\s+(?:prodejních\s+)?automat/i.test(row.operational_summary || '')
    return machineRent ? '2_3_splatky_automatu' : '1_3_najemne'
  }
  if (row.category_key === 'bank_fees' && /edenred|up česká republika/i.test(row.supplier_name || '')) {
    return '2_1_pronajem_terminalu_telemetrie'
  }
  return Object.hasOwn(budgetKeys, row.category_key) ? budgetKeys[row.category_key] : null
}

export function reviewBudgetInvoices(rows, startDate, throughDate, plannedKeys) {
  const groups = new Map()
  const seen = new Set()
  let count = 0
  let reviewCount = 0

  for (const row of rows) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    if (row.duplicate_of_invoice_id || row.status === 'cancelled' || row.status === 'rejected') continue
    if (!['invoice', 'credit_note'].includes(row.document_type) || stockCategories.has(row.category_key)) continue
    const date = row.document_period_to || row.taxable_date || row.issue_date || row.received_date
    if (!date || date < startDate || date > throughDate) continue

    const key = invoiceBudgetKey(row, plannedKeys)
    const exchangeRate = row.currency === 'CZK' ? 1 : Number(row.exchange_rate)
    const netAmount = Number(row.net_amount)
    const spansMonths = row.document_period_from && row.document_period_to
      && row.document_period_from.slice(0, 7) !== row.document_period_to.slice(0, 7)
    if (!key || !countedStatuses.has(row.status) || spansMonths || !row.currency
        || !Number.isFinite(exchangeRate) || exchangeRate <= 0
        || (row.currency !== 'CZK' && exchangeRate === 1)
        || row.net_amount == null || !Number.isFinite(netAmount)) {
      reviewCount += 1
      continue
    }

    const amount = exchangeRate * (row.document_type === 'credit_note' ? -Math.abs(netAmount) : netAmount)
    const group = groups.get(key) || { key, amount: 0, count: 0 }
    group.amount += amount
    group.count += 1
    groups.set(key, group)
    count += 1
  }

  return { groups: Array.from(groups.values()), count, reviewCount }
}
