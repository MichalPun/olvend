const months = ['ledna', 'února', 'března', 'dubna', 'května', 'června',
  'července', 'srpna', 'září', 'října', 'listopadu', 'prosince']

function drawField(page, font, value, x, y, width, size = 8.5, centered = false) {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim()
  if (!text) return
  const textWidth = font.widthOfTextAtSize(text, size)
  const fontSize = Math.min(size, size * width / textWidth)
  if (fontSize < 5.5) throw new Error('Údaj je příliš dlouhý pro políčko oficiálního tiskopisu.')
  const inset = centered ? (width - font.widthOfTextAtSize(text, fontSize)) / 2 : 0
  page.drawText(text, { x: x + inset, y, size: fontSize, font })
}

function periodLabel({ valid_from_month, valid_to_month, tax_year }) {
  const from = valid_from_month || 1
  const to = valid_to_month || 12
  if (from > to) throw new Error('Konec období nesmí předcházet začátku.')
  if (from === 1 && to === 12) return String(tax_year)
  if (to === 12) return `od ${months[from - 1]} ${tax_year}`
  const month = value => String(value).padStart(2, '0')
  return from === to ? `${month(from)}/${tax_year}` : `${month(from)}–${month(to)}/${tax_year}`
}

function identification(nationalId, birthDate) {
  return nationalId || String(birthDate || '').split('-').reverse().join('.')
}

function nameParts(value) {
  const [first, ...last] = String(value ?? '').trim().split(/\s+/u)
  return [first, last.join(' ')]
}

export function fillTaxDeclaration(doc, { regular, bold }, { company, employee, profile, declaration, children, identity }) {
  const [first, second] = doc.getPages()
  const field = (page, value, x, y, width) => drawField(page, regular, value, x, y, width)
  const centered = (page, value, x, y, width, size = 8.5) => drawField(page, bold, value, x, y, width, size, true)
  const additional = declaration.declaration_type === 'additional'
  const creditMark = additional
    ? `XD ${declaration.valid_from_month || 1}–${declaration.valid_to_month || 12}`
    : 'X'

  centered(first, periodLabel(declaration), 435, 763, 102, 10)
  if (additional) centered(first, 'XD', 193, 737, 38)
  field(first, company.name, 119, 703, 423)
  field(first, company.registeredAddress, 75, 685, 467)
  field(first, employee.surname, 76, 645.5, 147)
  field(first, employee.name, 268, 645.5, 101)
  field(first, identification(profile.national_id, profile.birth_date), 436, 645.5, 106)
  field(first, [profile.street, profile.city].filter(Boolean).join(', '), 133, 628.5, 264)
  field(first, profile.postal_code, 432, 628.5, 110)
  if (profile.tax_residency_code && profile.tax_residency_code.toUpperCase() !== 'CZ') {
    field(first, [identity?.label, identity?.number].filter(Boolean).join(' '), 240, 569, 119)
    field(first, identity?.country, 484, 569, 58)
    field(first, profile.foreign_tax_id, 258, 552, 73)
    field(first, profile.tax_residency_code, 484, 552, 58)
    field(first, profile.tax_residence_address, 130, 535, 412)
  }

  const credits = [
    [declaration.taxpayer_credit, 447.5],
    [[1, 2].includes(Number(declaration.disability_credit_level)), 418],
    [Number(declaration.disability_credit_level) === 3, 367],
    [declaration.ztp_p_credit, 327],
    [declaration.student_credit, 297],
  ]
  for (const [claimed, y] of credits) {
    if (claimed) centered(first, creditMark, 33, y, 42, 9.5)
  }

  if (!children.some(child => child.claimed)) return
  const childRows = [168.5, 155.7, 142.9, 130.2, 117.5]
  if (children.length > childRows.length) {
    throw new Error('Vzor 28 má pět řádků pro děti. Pro větší počet připravte tiskopis včetně doplněného seznamu ručně.')
  }
  if (additional) centered(first, 'XD', 263, 243, 38)
  children.forEach((child, index) => {
    const [firstName, surname] = nameParts(child.full_name)
    const y = childRows[index]
    field(first, firstName, 33, y, 92)
    field(first, surname, 133, y, 115)
    field(first, identification(child.national_id, child.birth_date), 257, y, 63)
    centered(first, child.claimed ? `${child.claim_order || 1}.` : 'N', 326, y, 82)
    if (child.claimed && child.ztp_p) centered(first, 'X', 415, y, 35)
    if (child.claimed && child.adult_child) centered(first, 'X', 456, y, 38)
    if (additional && child.claimed) field(first, (child.months || []).join(', '), 502, y, 60)
  })

  const shared = declaration.spouse_shared_household
  if (shared === true || shared === false) centered(second, 'X', shared ? 438 : 487, 754.5, 31)
  if (!shared) return
  const other = declaration.statement_data || {}
  const [firstName, surname] = nameParts(other.spouse_name)
  field(second, firstName, 33, 691, 91)
  field(second, surname, 131, 691, 109)
  field(second, other.spouse_national_id, 247, 691, 70)
  field(second, other.spouse_address, 327, 691, 139)
  const yesNo = value => value == null ? '' : value ? 'ANO' : 'NE'
  centered(second, yesNo(declaration.spouse_claims_child_credit), 472, 691, 42)
  centered(second, yesNo(declaration.spouse_employed), 519, 691, 44)
  if (declaration.spouse_employed) {
    field(second, declaration.spouse_employer_name, 132, 675, 429)
    field(second, declaration.spouse_employer_address, 132, 661, 429)
  }
}

export function showTaxDeclarationSigner(page, { regular, bold }, { name, date, additional }) {
  const y = additional ? 435 : 458
  drawField(page, bold, name, 199, y, 177, 8)
  drawField(page, regular, `Elektronicky · ${date}`, 199, y - 10, 177, 7.5)
}
