export const firstAnnualDocumentSeriesYear = 2027

const pragueYear = new Intl.DateTimeFormat('cs-CZ', {
  year: 'numeric',
  timeZone: 'Europe/Prague'
})

export function documentSeriesStart(config, year) {
  return Number(year) >= firstAnnualDocumentSeriesYear ? 1 : Number(config.nextNumber || 1)
}

export function documentSeriesYearInPrague(date = new Date()) {
  return Number(pragueYear.format(date))
}

export function issuedDocumentSeriesPrefix(config, type, year) {
  const separator = type === 'invoice' && Number(year) >= firstAnnualDocumentSeriesYear ? '' : '-'
  return `${config.prefix}${String(year).slice(-2)}${separator}`
}
