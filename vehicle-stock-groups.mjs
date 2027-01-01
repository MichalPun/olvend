function normalizeText(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

export function vehicleStockProductGroup(product) {
  const category = normalizeText(product.product_category || '')
  const usage = normalizeText(product.usage_type || '')
  const name = normalizeText(product.name || '')
  const key = [category, usage, name].join(' ')
  if (['food ready', 'baget', 'chlazen', 'sendvic'].some((match) => key.includes(match))) return { key: 'fresh', label: 'Bagety a čerstvé', order: 1 }
  if (['beverage', 'napoj', 'drink', 'voda', 'water', 'limon', 'cola', 'pepsi', 'juice'].some((match) => key.includes(match))) return { key: 'drinks', label: 'Nápoje a vody', order: 2 }
  if (usage.includes('consumable') || ['kelimek', 'vick', 'michatko', 'sacek'].some((match) => name.includes(match))) return { key: 'supplies', label: 'Spotřební materiál', order: 4 }
  if (usage.includes('ingredient') || category.includes('ingredient') || ['kava', 'coffee', 'creamer', 'mleko susene', 'caj instant'].some((match) => name.includes(match))) return { key: 'ingredients', label: 'Suroviny', order: 3 }
  if (['snack ready', 'snack', 'cukrov', 'tycink', 'oplat', 'bonbon', 'mentos', 'donut', 'susenk'].some((match) => key.includes(match))) return { key: 'sweets', label: 'Cukrovinky a snacky', order: 5 }
  return { key: 'other', label: 'Ostatní', order: 6 }
}
