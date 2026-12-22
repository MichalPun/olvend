import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { createClient } from '../vendor/supabase/supabase-js-2.118.0.bundle.mjs'
import { agingCount } from '../finance-aging-core.mjs'

const dashboard = { telemetry_revenue: 12500 }
const invoice = { id: 1, internal_number: 'FP1' }
const aging = {
  totals: [{ scope: 'all', overdue_count: 2 }, { scope: 'invoices', overdue_count: 1 }],
  machine_items: [{ reference: 'ZA1', amount: 10615 }]
}

for (const page of ['finance', 'received-invoices']) {
  test(`${page} loads with the production Supabase query builder`, async () => {
    const source = await readFile(new URL(`../${page}.js`, import.meta.url), 'utf8')
    const start = source.indexOf('async function load(')
    const end = source.indexOf(page === 'finance' ? "\n$('refreshBtn')" : '\nasync function updateInvoice', start)
    assert.ok(start >= 0 && end > start)

    for (const failAging of [false, true]) {
      const supabase = createClient('https://finance-test.example', 'test-key', {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: {
          fetch: async (url) => {
            const path = new URL(url).pathname
            if (path.endsWith('/finance_payment_aging_summary')) {
              if (failAging) throw new Error('Zkušební výpadek spojení')
              return Response.json(aging)
            }
            if (path.endsWith('/get_finance_dashboard_v3')) return Response.json(dashboard)
            if (path === '/functions/v1/finance-document-ai') return Response.json({})
            return Response.json([])
          }
        }
      })
      const query = supabase.rpc('finance_payment_aging_summary')
      assert.equal(typeof query.then, 'function')
      assert.equal(typeof query.catch, 'undefined')

      const statuses = []
      const ctx = {
        supabase, agingCount, preview: false,
        $: () => ({ value: '2026-12' }),
        setStatus: (...status) => statuses.push(status),
        renderLive: (data) => { ctx.renderedDashboard = data },
        renderPaymentAging: (data) => { ctx.renderedAging = data },
        fetchAllInvoiceRows: async () => [invoice],
        financeMailboxStatus: async () => ({}),
        renderAll: () => { ctx.renderedInvoices = ctx.rows },
        renderAutomation: () => {},
        missingSchema: () => false,
        rows: [], intakeRows: [], stockLocations: [], stockProducts: [], invoiceAging: null
      }
      await runInNewContext(`${source.slice(start, end)}\nload()`, ctx)

      assert.equal(statuses.at(-1)[1], 'success', statuses.at(-1)[0])
      if (page === 'finance') {
        assert.equal(ctx.renderedDashboard.telemetry_revenue, dashboard.telemetry_revenue)
        assert.deepEqual(ctx.renderedAging, failAging ? null : aging)
      } else {
        assert.equal(ctx.renderedInvoices[0].internal_number, invoice.internal_number)
        assert.deepEqual(ctx.invoiceAging, failAging ? null : aging.totals.filter(row => row.scope === 'invoices'))
      }
    }
  })
}
