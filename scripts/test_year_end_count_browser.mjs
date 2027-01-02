import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium, expect } = process.env.PLAYWRIGHT_MODULE
  ? require(process.env.PLAYWRIGHT_MODULE) : require('playwright/test')
const root = fileURLToPath(new URL('../', import.meta.url))
const origin = 'https://inventory-count.test'

const fixture = `
let attempts = 0
let saved = {
  location_id: 17, scope: 'vehicle', title: 'Testovací vozidlo', editable: true, completed: false,
  captured_at: '2027-01-01T00:00:00Z', counted_for: null, odometer: null, note: '', quantities: {},
  updated_at: '2027-01-01T00:00:00Z',
  comparison_adjustments: [
    { source_label: 'Vratka', quantity: 2, unit: 'ks' },
    { source_label: 'Prosincový výdej', quantity: -1, unit: 'ks' },
  ],
  items: [
    { id: 1, name: 'Voda', sku: '001', base_unit: 'ks', book_quantity: 5, snapshot_quantity: 3, adjustment_quantity: 2, product_category: 'drinks' },
    { id: 2, name: 'Tyčinka', sku: '002', base_unit: 'ks', book_quantity: 8, snapshot_quantity: 9, adjustment_quantity: -1, product_category: 'sweets' },
    ...Array.from({ length: 50 }, (_, index) => ({
      id: index + 10, name: 'Nápoj DrWitt Isotonic Vitamin minerální voda citrus PET 550 ml ' + (index + 1),
      sku: String(index + 100), base_unit: 'ks', book_quantity: 5, product_category: 'drinks',
    })),
  ],
}
export const supabase = {
  auth: { getSession: async () => ({ data: { session: null } }) },
  from() {
    const builder = {
      select(){return this}, order(){return this},
      async range(){return { data: [{ id: 3, name: 'Nalezená káva', base_unit: 'ks' }] }},
    };
    return builder;
  },
  async rpc(name, args) {
    if (name === 'stock_year_end_2026') {
      return { data: args?.p_location_id ? saved : {
        can_admin: false, captured_at: saved.captured_at, machine_count: null,
        sheets: [{ id: 17, title: saved.title, book_items: saved.items.length, completed: saved.completed }],
        review_machines: [],
      } };
    }
    if (args.p_expected_updated_at !== saved.updated_at) return { error: { message: 'Změněná verze soupisu.' } };
    attempts += 1;
    if (attempts === 1) return { error: { message: 'Připojení se přerušilo. Zkus to znovu.' } };
    const items = Object.hasOwn(args.p_quantities, '3') && !saved.items.some(item => item.id === 3)
      ? [...saved.items, { id:3, name:'Nalezená káva', base_unit:'ks', book_quantity:null }] : saved.items;
    saved = {
      ...saved, items, quantities: args.p_quantities, counted_for: args.p_counted_for, odometer: args.p_odometer,
      editable: !args.p_completed, completed: args.p_completed, note: args.p_note,
      updated_at: new Date(Date.UTC(2027, 0, 1, 0, 0, attempts)).toISOString(),
    };
    return { data: saved };
  },
};
`

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE || undefined })
try {
  const page = await browser.newPage({
    viewport: { width: 360, height: 720 }, isMobile: true, hasTouch: true, serviceWorkers: 'block',
  })
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname === '/supabase.js') return route.fulfill({ contentType: 'text/javascript', body: fixture })
    const filename = path.join(root, url.pathname)
    const body = await fs.readFile(filename).catch(() => null)
    if (!body) return route.fulfill({ status:404 })
    return route.fulfill({ contentType: { '.mjs':'text/javascript', '.js':'text/javascript', '.html':'text/html', '.css':'text/css' }[path.extname(filename)], body })
  })
  await page.goto(origin + '/inventory-year-end.html?from=mobile')
  await page.getByRole('button', { name: 'Otevřít soupis · Testovací vozidlo' }).click()
  const form = page.locator('#count-form')
  const editor = form.locator('#count-editor')
  const quantity = editor.getByRole('spinbutton')
  const confirm = editor.getByRole('button', { name: 'Potvrdit počet' })
  const zero = editor.getByRole('button', { name: 'Nemám' })
  const product = editor.getByRole('heading', { level: 3 })
  await expect(form.getByText('Spočítáno 0 z 52')).toBeVisible()
  await expect(product).toHaveText('Voda')
  if (process.env.INVENTORY_SCREENSHOT) await page.screenshot({ path: process.env.INVENTORY_SCREENSHOT })
  for (const width of [320, 360, 390, 844]) {
    const height = width === 844 ? 390 : 720
    await page.setViewportSize({ width, height })
    const geometry = await editor.evaluate(node => {
      const bounds = node.getBoundingClientRect()
      const action = node.querySelector('#confirm-count').getBoundingClientRect()
      return {
        noScroll: document.documentElement.scrollWidth <= window.innerWidth,
        editorFits: bounds.left >= 0 && bounds.right <= window.innerWidth,
        buttonFits: action.right <= window.innerWidth && action.height >= 44,
        visibleWithoutScroll: action.bottom <= window.innerHeight,
      }
    })
    expect(geometry, `count geometry at ${width}px`).toMatchObject({
      noScroll: true, editorFits: true, buttonFits: true,
      ...(width !== 844 ? { visibleWithoutScroll: true } : {}),
    })
  }
  await page.setViewportSize({ width: 360, height: 720 })
  await expect(editor.getByRole('spinbutton')).toHaveCount(1)
  await expect(form.getByText('Evidence 5 ks')).toBeHidden()
  await editor.getByRole('button', { name: 'Zvýšit počet' }).click()
  await expect(quantity).toHaveValue('1')
  await quantity.fill('5')
  await confirm.click()
  await expect(form.getByText('Připojení se přerušilo. Zkus to znovu.')).toBeVisible()
  await expect(product).toHaveText('Voda')
  await expect(quantity).toHaveValue('5')
  await expect(form.getByText('Spočítáno 0 z 52')).toBeVisible()
  await quantity.press('Enter')
  await expect(form.getByText('Spočítáno 1 z 52')).toBeVisible()
  await expect(product).toContainText('550 ml 1')
  await page.getByRole('button', { name: 'Zpět na soupisy' }).click()
  await page.getByRole('button', { name: 'Otevřít soupis · Testovací vozidlo' }).click()
  await expect(form.getByText('Spočítáno 1 z 52')).toBeVisible()
  await form.getByRole('button', { name: 'Hotové 1' }).click()
  await expect(quantity).toHaveValue('5')
  await form.getByRole('button', { name: 'Zbývá 51' }).click()

  await form.getByRole('searchbox').fill('citrus 149')
  await expect(product).toHaveText(/ml 50$/)
  await zero.click()
  await expect(form.getByText('Spočítáno 2 z 52')).toBeVisible()
  await expect(form.getByRole('searchbox')).toHaveValue('')
  await form.getByRole('combobox', { name: 'Kategorie položek' }).selectOption('sweets')
  await expect(product).toHaveText('Tyčinka')
  await zero.click()
  await expect(form.getByText('Spočítáno 3 z 52')).toBeVisible()
  await expect(product).toHaveText(/ml 1$/)
  await form.getByRole('button', { name: 'Přidat nalezenou položku' }).click()
  await form.getByLabel('Skladová položka').selectOption('3')
  await form.getByRole('button', { name: 'Přidat', exact:true }).click()
  await expect(product).toHaveText('Nalezená káva')
  await quantity.fill('2')
  await confirm.click()
  await expect(form.getByText('Spočítáno 4 z 53')).toBeVisible()
  for (let counted = 5; counted <= 53; counted += 1) {
    await zero.click()
    await expect(form.getByText(`Spočítáno ${counted} z 53`)).toBeVisible()
  }

  await form.getByRole('button', { name: 'Zkontrolovat inventuru' }).click()
  await expect(form.getByRole('heading', { name: 'Kontrola inventury' })).toBeVisible()
  await expect(form.getByText('Vratka · +2 ks')).toBeVisible()
  await expect(form.getByText('Prosincový výdej · -1 ks')).toBeVisible()
  await expect(form.getByText('Upravená evidence 8 ks · Napočteno 0 ks')).toBeVisible()
  await expect(form.getByText('Půlnoční stav 9 ks · Korekce -1 ks')).toBeVisible()
  await expect(form.locator('#count-differences').getByText('Voda', { exact: true })).toHaveCount(0)
  await expect(form.getByText('Mimo evidenci · Napočteno 2 ks')).toBeVisible()
  await form.getByRole('button', { name: 'Dokončit inventuru' }).click()
  await expect(form.getByLabel('Skutečný den a čas počítání')).toBeFocused()
  await form.getByRole('button', { name: 'Použít aktuální čas' }).click()
  await form.getByRole('button', { name: 'Dokončit inventuru' }).click()
  await expect(form.getByLabel('Tachometr (km)')).toBeFocused()
  await form.getByLabel('Tachometr (km)').fill('123456')
  await form.getByRole('button', { name: 'Dokončit inventuru' }).click()
  await expect(form.getByText('Soupis je označený jako spočítaný.')).toBeVisible()
  await expect(page.getByText('Inventura je dokončená.', { exact: true })).toBeVisible()
  console.log('Guided stock count confirms one item at a time, resumes saved work and shows differences before completion.')
} finally {
  await browser.close()
}
