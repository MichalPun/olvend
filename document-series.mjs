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
  const separator = type && Number(year) >= firstAnnualDocumentSeriesYear ? '' : '-'
  return `${config.prefix}${String(year).slice(-2)}${separator}`
}

export function issuedDocumentSeriesPadding(config, year) {
  return Number(year) >= firstAnnualDocumentSeriesYear ? 4 : Number(config.padding || 4)
}
