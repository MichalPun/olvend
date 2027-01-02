import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const url = Deno.env.get('SUPABASE_URL') || ''
const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || ''
const openAiKey = Deno.env.get('OPENAI_API_KEY') || ''
const model = Deno.env.get('OPENAI_ASSISTANT_MODEL') || Deno.env.get('OPENAI_FINANCE_MODEL') || 'gpt-6.2-astra'
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers })
}

function acceptedMessages(input: unknown) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 8) return []
  if (input.at(-1)?.role !== 'user') return []
  if (input.some(item => !['user', 'assistant'].includes(item?.role)
    || typeof item?.content !== 'string' || !item.content.trim() || item.content.length > 1000)) return []

  return input.map(({ role, content }) => ({ role, content }))
}

async function currentFacts(client: ReturnType<typeof createClient>) {
  const sources = await Promise.allSettled([
    client.rpc('stock_year_end_2026'),
    client.from('finance_bank_transaction_overview_v2').select('id', { count: 'exact', head: true })
      .eq('work_queue_scope', 'current').in('workflow_state', ['review', 'partial_review']),
    client.from('finance_document_intake_queue').select('id', { count: 'exact', head: true })
      .is('invoice_id', null).in('status', ['needs_review', 'failed']),
    client.from('finance_ai_questions_v2')
      .select('id,finance_received_invoices!inner(id)', { count: 'exact', head: true })
      .eq('status', 'open').eq('finance_received_invoices.processing_state', 'waiting_answer'),
    client.rpc('get_ai_dispatcher_alerts_v64'),
    client.rpc('get_dashboard_daily_operations_v1'),
    client.rpc('get_dashboard_assistant_monitors_v1'),
  ])
  const data = (index: number) => {
    const source = sources[index]
    return source.status === 'fulfilled' && !source.value.error ? source.value : null
  }
  const inventory = data(0)?.data
  const alerts = data(4)?.data
  const monitors = data(6)?.data
  return {
    rok_uzaverky: 2026,
    pulnocni_zaznam_ulozen: inventory?.can_admin ? !!inventory.captured_at : null,
    nedokoncene_inventury: inventory?.can_admin && Array.isArray(inventory.sheets)
      ? inventory.sheets.filter((sheet: { completed: boolean }) => !sheet.completed).length : null,
    bankovni_pohyby_k_parovani: data(1)?.count ?? null,
    prilohy_ke_kontrole: data(2)?.count ?? null,
    dotazy_k_fakturam: data(3)?.count ?? null,
    kriticke_provozni_odchylky: alerts?.critical_count ?? null,
    ostatni_provozni_odchylky: alerts?.warning_count ?? null,
    denni_provoz: data(5)?.data?.counts ?? null,
    dochazkove_vyjimky: monitors?.attendance?.length ?? null,
    vozidla_nad_limitem_spotreby: monitors?.fuel?.length ?? null,
    vozidla_pokryti_mereni: monitors?.fuel_coverage ?? null,
    prodeje_den: monitors?.sales_day ?? null,
    automaty_s_poklesem: monitors?.sales_drops?.length ?? null,
    prodeje_pokryti: monitors?.sales_coverage ?? null,
  }
}

Deno.serve(async (request: Request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST') return json({ error: 'Metoda není podporovaná.' }, 405)
  const authorization = request.headers.get('authorization') || ''
  const token = authorization.match(/^Bearer\s+(\S+)$/i)?.[1]
  if (!token) return json({ error: 'Přihlášení je povinné.' }, 401)

  try {
    const client = createClient(url, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: { user }, error: authError } = await client.auth.getUser(token)
    if (authError || !user) return json({ error: 'Přihlášení není platné.' }, 401)
    const { data: employee, error: roleError } = await client.from('employees')
      .select('role').eq('auth_user_id', user.id).eq('active', true).maybeSingle()
    if (roleError || employee?.role?.trim().toLowerCase() !== 'admin') {
      return json({ error: 'Asistent je dostupný správci OLVENDU.' }, 403)
    }
    if (!openAiKey) return json({ error: 'Konverzační služba není připojená.' }, 503)

    const body = await request.json().catch(() => null)
    const messages = acceptedMessages(body?.messages)
    if (!messages.length) return json({ error: 'Zprávu se nepodařilo načíst.' }, 400)
    const facts = await currentFacts(client)

    const allowedTopics = ['Provoz', 'Servis', 'Trasy', 'Vozidla', 'Docházka', 'Prodeje', 'Sklad', 'Banka', 'Příjem dokladů', 'Přijaté faktury']
    const topic = allowedTopics.includes(body.topic) ? body.topic : null
    const instructions = [
      'Jsi asistent správce české vendingové firmy OLMIKA v OLVENDU. Odpovídej stručně česky.',
      'Navazuj na konverzaci. Pomáhej rozhodnout, co je třeba řešit, a vysvětli proč. Nabídni jeden konkrétní další krok.',
      'Aktuální čísla ber výhradně z následujících souhrnů OLVENDU. Hodnota null znamená nedostupný údaj. Nevymýšlej čísla, termíny, odkazy ani důvody konkrétních nesrovnalostí.',
      'Neprovádíš operace a nepotvrzuj, že jsi něco uložil, naplánoval, odeslal či změnil. Nepředpokládej, že zápis stavu dokládá fyzickou inventuru.',
      'Při žádosti o podrobnosti mimo dostupné souhrny jasně uveď, že je nevidíš. Při hlídání priorit dej přednost kritické provozní odchylce a věcem blokujícím nejbližší práci.',
      'Při posuzování seznamu nezpracovaných položek rozlišuj dotazy a doklady. Používej obyčejný text bez Markdownu.',
      'U spotřeby sleduj pokrytí měření. Plošně slabší prodeje mohou souviset s omezeným provozem či přenosem údajů. Nevydávej je za potvrzenou poruchu.',
      topic ? `Otevřené téma na nástěnce: ${topic}` : '',
      `Aktuální souhrny z OLVENDU (pouze pro čtení): ${JSON.stringify(facts)}`,
    ].filter(Boolean).join('\n')
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${openAiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ model, store: false, instructions, input: messages, max_output_tokens: 700 }),
    })
    if (!response.ok) return json({ error: 'Konverzační služba je dočasně nedostupná.' }, 503)

    const result = await response.json()
    const reply = (result.output || [])
      .filter((item: { type: string }) => item.type === 'message')
      .flatMap((item: { content?: Array<{ type: string; text?: string }> }) => item.content || [])
      .filter((part: { type: string }) => part.type === 'output_text')
      .map((part: { text?: string }) => part.text || '').join('\n').trim().slice(0, 2500)
    if (!reply) return json({ error: 'Konverzační služba nevrátila odpověď.' }, 503)
    return json({ reply })
  } catch {
    return json({ error: 'Odpověď se teď nepodařilo připravit.' }, 503)
  }
})
