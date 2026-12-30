export const contractSignatureRoles = [
  ['employer_chair', 'Za OLMIKA · předseda sboru jednatelů'],
  ['employer_director', 'Za OLMIKA · jednatel'],
  ['employee', 'Zaměstnanec'],
]

export function drawContractSignatureLines(page, pageIndex, left, right, baseline, font, color, names, nameFont = font, nameColor = color) {
  const width = (right - left - 36) / contractSignatureRoles.length
  const placements = {}
  for (const [index, [role, label]] of contractSignatureRoles.entries()) {
    const x = left + index * (width + 18)
    page.drawLine({ start: { x, y: baseline }, end: { x: x + width, y: baseline }, thickness: 0.7, color })
    page.drawText(label, { x: x + (width - font.widthOfTextAtSize(label, 9)) / 2, y: baseline - 26, size: 9, font, color })
    placements[role] = { pageIndex, x, y: baseline + 2, width, height: 39 }
    if (names?.[role]) {
      drawName(page, names[role], x, baseline - 13, width, nameFont, nameColor)
    } else {
      placements[role].nameBaseline = baseline - 13
    }
  }
  return placements
}

export function drawSignatureAtRole(pdf, placements, role, image, { signerName, font, color } = {}) {
  const bounds = Object.hasOwn(placements ?? {}, role) ? placements[role] : null
  if (!bounds) return
  const { pageIndex, x, y, width, height, nameBaseline } = bounds
  if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= pdf.getPageCount() ||
      ![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0) {
    throw new Error('Pozice podpisu v PDF není platná.')
  }
  const page = pdf.getPage(pageIndex)
  if (x + width > page.getWidth() || y + height > page.getHeight()) {
    throw new Error('Pozice podpisu je mimo stránku PDF.')
  }
  const ink = image.scaleToFit(width, height)
  page.drawImage(image, { x: x + (width - ink.width) / 2, y: y + (height - ink.height) / 2, ...ink })

  if (signerName && font && Number.isFinite(nameBaseline)) {
    drawName(page, signerName, x, nameBaseline, width, font, color)
  }
}

function drawName(page, name, x, y, width, font, color) {
  const size = Math.min(10, (width - 4) * 10 / font.widthOfTextAtSize(name, 10))
  page.drawText(name, { x: x + (width - font.widthOfTextAtSize(name, size)) / 2, y, size, font, color })
}
