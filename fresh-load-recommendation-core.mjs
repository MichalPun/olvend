function normalize(value) {
  return String(value || '').trim().toLocaleLowerCase('cs-CZ')
}

function finiteQuantity(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

function findProduct(products, item) {
  const productId = item?.product_id ?? item?.productId
  if (productId != null) {
    const byId = products.find((product) => String(product.id) === String(productId))
    if (byId) return byId
  }
  const sku = normalize(item?.sku || item?.product_sku)
  if (sku) {
    const bySku = products.find((product) => normalize(product.sku) === sku)
    if (bySku) return bySku
  }
  const name = normalize(item?.product_name || item?.name)
  return name ? products.find((product) => normalize(product.name) === name) || null : null
}

function activeRequirementConfigs(routePayload, routeDate) {
  const payload = routePayload && typeof routePayload === 'object' ? routePayload : {}
  return [payload.fresh_load_recommendation_override, payload.fresh_load_minimums]
    .filter((config) => config && typeof config === 'object')
    .filter((config) => !config.valid_for_date || String(config.valid_for_date) === String(routeDate))
}

export function mergeFreshRouteRequirements({ rows = [], routePayload = {}, products = [], routeDate = '' } = {}) {
  const merged = new Map(
    rows.map((row) => [String(row.product_id), { ...row, quantity: finiteQuantity(row.quantity) }])
  )

  activeRequirementConfigs(routePayload, routeDate).forEach((config) => {
    const items = Array.isArray(config.items) ? config.items : []
    items.forEach((item) => {
      const product = findProduct(products, item)
      if (!product) return
      const requiredQuantity = Math.ceil(Math.max(
        finiteQuantity(item.minimum_quantity),
        finiteQuantity(item.minimumQuantity),
        finiteQuantity(item.quantity),
        finiteQuantity(item.recommended_quantity)
      ))
      if (!requiredQuantity) return

      const key = String(product.id)
      const existing = merged.get(key) || {
        product_id: product.id,
        product_name: product.name,
        sku: product.sku || null,
        unit: product.base_unit || 'ks',
        quantity: 0,
        missingNow: 0,
        forecastSales: 0
      }
      existing.quantity = Math.max(finiteQuantity(existing.quantity), requiredQuantity)
      existing.minimumQuantity = Math.max(finiteQuantity(existing.minimumQuantity), requiredQuantity)
      existing.minimumDestinations = Array.isArray(item.destinations) ? item.destinations : existing.minimumDestinations || []
      existing.recommendationSource = config.source || 'route_requirement'
      merged.set(key, existing)
    })
  })

  return [...merged.values()]
}
