// ZDP § 6 odst. 4 a 18, § 35ba a § 38h ve znění pro rok 2027.
// Limity a průměrná mzda: ČSSZ, Přehled údajů pro sociální zabezpečení v roce 2027.
const policy = Object.freeze({
  dppThresholdCents: 1_250_000,
  otherThresholdCents: 500_000,
  progressiveThresholdCzk: 3 * 51_663,
  taxpayerCreditCzk: 2_570,
})

const kinds = new Set(['hpp', 'dpp', 'dpc', 'executive', 'other'])

function assertAmount(amount) {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new RangeError('Zadejte nezápornou částku v haléřích.')
}

/**
 * Měsíční záloha jednoho českého daňového rezidenta u jednoho plátce.
 * Příjmy již musí být očištěné o osvobozená plnění. Ověření nároku na další
 * slevy, zvýhodnění na děti, opravy a roční zúčtování patří do samostatných kroků.
 */
export function calculateMonthlyTaxAdvance2027({
  month,
  earnings,
  declarationSigned,
  taxpayerCredit = false,
}) {
  if (!/^2027-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError('Pro toto období není k dispozici sada daňových pravidel.')
  if (typeof declarationSigned !== 'boolean') throw new TypeError('Ověřte stav prohlášení poplatníka.')
  if (typeof taxpayerCredit !== 'boolean' || (taxpayerCredit && !declarationSigned)) {
    throw new TypeError('Sleva na poplatníka vyžaduje platné prohlášení.')
  }
  if (!Array.isArray(earnings) || !earnings.length) throw new TypeError('Chybí příjmy k zúčtování.')

  let dppCents = 0
  let otherCents = 0
  for (const { kind, taxableCents } of earnings) {
    if (!kinds.has(kind)) throw new TypeError('Neznámý druh pracovního vztahu.')
    assertAmount(taxableCents)
    if (kind === 'dpp') dppCents += taxableCents
    else otherCents += taxableCents
  }
  assertAmount(dppCents + otherCents)

  const separateDppCents = !declarationSigned && dppCents < policy.dppThresholdCents ? dppCents : 0
  const separateOtherCents = !declarationSigned && otherCents < policy.otherThresholdCents ? otherCents : 0
  const regularCents = dppCents - separateDppCents + otherCents - separateOtherCents
  const regularBaseCzk = regularCents <= 10_000 ? Math.ceil(regularCents / 100) : Math.ceil(regularCents / 10_000) * 100
  const lowerBandCzk = Math.min(regularBaseCzk, policy.progressiveThresholdCzk)
  const higherBandCzk = regularBaseCzk - lowerBandCzk
  const regularAdvanceBeforeCreditCzk = Math.ceil((15 * lowerBandCzk + 23 * higherBandCzk) / 100)
  const taxpayerCreditCzk = taxpayerCredit ? policy.taxpayerCreditCzk : 0
  const regularAdvanceCzk = Math.max(0, regularAdvanceBeforeCreditCzk - taxpayerCreditCzk)
  // Jde o dva možné samostatné základy podle § 6 odst. 4 písm. a) a b).
  const separateDppBaseCzk = Math.ceil(separateDppCents / 100)
  const separateOtherBaseCzk = Math.ceil(separateOtherCents / 100)
  const separateDppAdvanceCzk = Math.ceil(separateDppBaseCzk * 15 / 100)
  const separateOtherAdvanceCzk = Math.ceil(separateOtherBaseCzk * 15 / 100)

  return {
    regularBaseCzk,
    regularAdvanceBeforeCreditCzk,
    taxpayerCreditCzk,
    regularAdvanceCzk,
    separateDppBaseCzk,
    separateOtherBaseCzk,
    separateDppAdvanceCzk,
    separateOtherAdvanceCzk,
    totalAdvanceCzk: regularAdvanceCzk + separateDppAdvanceCzk + separateOtherAdvanceCzk,
  }
}

/** Nejnovější verze vstupující do období, vždy po skupině smlouvy. */
export function contractsForPayrollMonth(contracts, month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError('Zvolte platné mzdové období.')
  const from = `${month}-01`
  const [year, monthNumber] = month.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  const to = `${month}-${lastDay}`
  const grouped = new Map()
  for (const contract of contracts) {
    if (contract.valid_from && contract.valid_from > to) continue
    // Ukončeným návrhem se právní účinnost dřívější verze nemění.
    if (contract.record_state === 'draft' && contract.valid_to && contract.valid_to < from) continue
    const key = contract.version_group_id || contract.id
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key).push(contract)
  }
  const selection = []
  for (const versions of grouped.values()) {
    versions.sort((a, b) => (b.valid_from || '').localeCompare(a.valid_from || '') || Number(b.version_no || 0) - Number(a.version_no || 0))
    const newest = versions[0]
    if (newest.valid_to && newest.valid_to < from) continue
    const previous = versions[1]
    const changesInMonth = Boolean(previous && newest.valid_from > from && (!previous.valid_to || previous.valid_to >= from))
    selection.push({ ...newest, changesInMonth })
  }
  return selection
}
