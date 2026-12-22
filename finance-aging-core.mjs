export function agingTotal(rows, field, money) {
  return rows.filter(row => Number(row[field]) > 0)
    .map(row => money(row[field], row.currency)).join(' + ') || money(0, 'CZK')
}

export function agingCount(rows, field) {
  return rows.reduce((total,row) => total + Number(row[field] || 0), 0)
}
