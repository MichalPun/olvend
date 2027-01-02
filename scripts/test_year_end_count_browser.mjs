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
let saved = {
  location_id: 17, scope: 'vehicle', title: 'Testovací vozidlo', editable: true, completed: false,
  captured_at: '2027-01-01T00:00:00Z', counted_for: null, odometer: null, note: '', quantities: {},
  updated_at: '2027-01-01T00:00:00Z',
  items: [
    { id: 1, name: 'Voda', sku: '001', base_unit: 'ks', book_quantity: 5, product_category: 'drinks' },
    { id: 2, name: 'Tyčinka', sku: '002', base_unit: 'ks', book_quantity: 8, product_category: 'sweets' },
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
        sheets: [{ id: 17, title: saved.title, book_items: 2, completed: saved.completed }],
        review_machines: [],
      } };
    }
    const items = Object.hasOwn(args.p_quantities, '3') && !saved.items.some(item => item.id === 3)
      ? [...saved.items, { id:3, name:'Nalezená káva', base_unit:'ks', book_quantity:null }] : saved.items;
    saved = {
      ...saved, items, quantities: args.p_quantities, counted_for: args.p_counted_for, odometer: args.p_odometer,
      editable: !args.p_completed, completed: args.p_completed,
    };
    return { data: saved };
  },
};
`

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE || undefined })
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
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
  await expect(form.getByText('Spočítáno 0 z 2 položek')).toBeVisible()
  await form.getByRole('spinbutton', { name: /Napočteno Voda/ }).fill('5')
  await form.getByRole('button', { name: 'Dokončit inventuru' }).click()
  await expect(form.getByText('Doplň počet u zbývajících položek.', { exact:false })).toBeVisible()
  await form.getByRole('button', { name: 'Zapsat nulu · Tyčinka' }).click()
  await expect(form.getByRole('spinbutton', { name: /Napočteno Tyčinka/ })).toHaveValue('0')
  await expect(form.getByText('Spočítáno 2 z 2 položek')).toBeVisible()
  await form.getByRole('button', { name: 'Přidat nalezenou položku' }).click()
  await form.getByLabel('Skladová položka').selectOption('3')
  await form.getByRole('button', { name: 'Přidat', exact:true }).click()
  await form.getByRole('spinbutton', { name: /Napočteno Nalezená káva/ }).fill('2')
  await form.getByRole('button', { name: 'Uložit rozpracované' }).click()
  await expect(form.getByText('Rozpracovaný soupis je uložený.')).toBeVisible()
  await expect(form.getByText('Spočítáno 3 z 3 položek')).toBeVisible()
  await form.getByRole('button', { name: 'Použít aktuální čas' }).click()
  await form.getByLabel('Tachometr (km)').fill('123456')
  await form.getByRole('button', { name: 'Dokončit inventuru' }).click()
  await expect(form.getByText('Soupis je označený jako spočítaný.')).toBeVisible()
  await expect(page.getByText('Inventura tohoto vozidla je dokončená.')).toBeVisible()
  console.log('Year-end stock count opens non-empty sheets and lets the operator count, save and complete.')
} finally {
  await browser.close()
}
