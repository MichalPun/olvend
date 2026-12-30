import { createClient } from './vendor/supabase/supabase-js-2.118.0.bundle.mjs'
import { installPrivateFileLinks } from './secure-files.js'
import { processOfflineQueueInOrder } from './offline-queue.js?v=20261021-stock-visit-integrity-v1'

export const supabaseUrl = 'https://rerjlkrhiytgscjerqgs.supabase.co'
export const supabaseAnonKey = 'sb_publishable_A8OxCcapdNXAzQLjLsW5iA_XtGvBZ0S'

const OFFLINE_QUEUE_KEY = 'olvendOfflineRequestQueueV1'

function readOfflineQueue() {
  try { return JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) || '[]') }
  catch (_) { return [] }
}

function writeOfflineQueue(queue) {
  localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue))
  window.dispatchEvent(new CustomEvent('olvend-offline-queue', { detail: { pending: queue.length } }))
}

function canQueueRequest(url, init) {
  const method = String(init?.method || 'GET').toUpperCase()
  if (method === 'PATCH' || method === 'DELETE') return true
  if (method !== 'POST') return false
  const prefer = new Headers(init?.headers || {}).get('prefer') || ''
  return new URL(String(url), window.location.href).searchParams.has('on_conflict') && !prefer.includes('return=representation')
}

async function offlineAwareFetch(input, init = {}) {
  const request = input instanceof Request ? input : null
  const url = request?.url || String(input)
  const requestInit = {
    method: init.method || request?.method || 'GET',
    headers: init.headers || request?.headers,
    body: init.body
  }
  const queueable = canQueueRequest(url, requestInit)
  const method = String(requestInit.method || 'GET').toUpperCase()
  const maxAttempts = !queueable && (method === 'GET' || method === 'HEAD') && !init.signal ? 2 : 1
  let lastError = null

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const controller = new AbortController()
    const timeoutMs = queueable ? 3000 : (attempt === 0 ? 18000 : 25000)
    const timer = window.setTimeout(() => controller.abort(), timeoutMs)
    try {
      return await fetch(input, { ...init, signal: init.signal || controller.signal })
    } catch (error) {
      lastError = error
      const wasAborted = error?.name === 'AbortError' || /abort/i.test(String(error?.message || error || ''))
      if (attempt + 1 < maxAttempts && wasAborted) {
        await new Promise((resolve) => window.setTimeout(resolve, 400))
        continue
      }
      break
    } finally {
      window.clearTimeout(timer)
    }
  }

  if (queueable) {
    const queue = readOfflineQueue()
    queue.push({
      id: crypto.randomUUID(),
      url,
      method: requestInit.method,
      headers: Object.fromEntries(new Headers(requestInit.headers || {}).entries()),
      body: requestInit.body || null,
      queuedAt: new Date().toISOString()
    })
    writeOfflineQueue(queue)
    return new Response('', {
      status: String(requestInit.method).toUpperCase() === 'DELETE' ? 204 : 201,
      headers: { 'content-type': 'application/json', 'x-olvend-offline': 'queued' }
    })
  }
  throw lastError
}

export async function syncOfflineRequests() {
  if (!navigator.onLine) return { pending: readOfflineQueue().length, synced: 0 }
  const queue = readOfflineQueue()
  let accessToken = null
  try {
    const { data } = await supabase.auth.getSession()
    accessToken = data?.session?.access_token || null
  } catch (_) {}
  const result = await processOfflineQueueInOrder(queue, async (item) => {
    const headers = new Headers(item.headers || {})
    if (accessToken) headers.set('authorization', `Bearer ${accessToken}`)
    headers.delete('content-length')
    const response = await fetch(item.url, { method: item.method, headers, body: item.body })
    return response.ok
  })
  writeOfflineQueue(result.remaining)
  return { pending: result.remaining.length, synced: result.synced }
}

export function getOfflineRequestCount() { return readOfflineQueue().length }

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  global: { fetch: offlineAwareFetch }
})

// UI guard complements database authorization; it is not the security boundary.
const publicPages = new Set(['', 'index.html', 'accountant-login.html', 'zebra-login.html', 'machine-qr.html', 'route-skip-approval.html', 'route-add-approval.html', 'employee-start.html'])
const restrictedPortalPages = new Set(['accountant-portal.html'])
const internalFinancePages = new Set(['finance.html', 'received-invoices.html', 'finance-settings.html'])
const pageName = window.location.pathname.split('/').pop()
export let hiringProfileId = null
const localPreview = ['127.0.0.1', 'localhost'].includes(window.location.hostname) && new URL(window.location.href).searchParams.get('preview') === '1'
if (!publicPages.has(pageName) && !localPreview) {
  const { data: sessionData } = await supabase.auth.getSession()
  if (!sessionData?.session) {
    const payrollProfileLink = pageName === 'mobile.html' &&
      new URL(window.location.href).searchParams.get('section') === 'mzdova-karta'
    const pageQuery = new URL(window.location.href).searchParams
    const hiringEmployee = pageName === 'payroll-cards.html' ? pageQuery.get('employee') || '' : ''
    const payrollNext = pageQuery.get('onboarding') === '1' ? 'pracovni-podminky'
      : pageQuery.get('review') === 'documents' ? 'kontrola-dokumentu' : ''
    const hiringReviewLink = payrollNext && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(hiringEmployee)
    const loginPage = restrictedPortalPages.has(pageName) ? 'accountant-login.html'
      : payrollProfileLink ? 'index.html?next=mzdova-karta'
      : hiringReviewLink ? 'index.html?' + new URLSearchParams({ next: payrollNext, employee: hiringEmployee }).toString() : 'index.html'
    window.location.replace(loginPage)
    throw new Error('Pro pokračování se přihlaste.')
  }
  if (pageName === 'mobile.html' && sessionData.session.user?.app_metadata?.olvend_hiring_id) {
    const { data } = await supabase.rpc('employee_hiring_profile_id')
    hiringProfileId = typeof data === 'string' ? data : null
  }
  // An existing local session may open cached PWA data without a network.
  // As soon as the device is online, the employee status is checked server-side again.
  if (!hiringProfileId && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
    const restrictedPortal = restrictedPortalPages.has(pageName)
    const internalFinance = internalFinancePages.has(pageName)
    const accessCheck = restrictedPortal
      ? await supabase.functions.invoke('accountant-package-export', { body: { action: 'scope' } })
      : internalFinance
        ? await supabase.rpc('finance_portal_scope_v1')
        : await supabase.rpc('security_active_employee')
    const accessScope = restrictedPortal ? accessCheck.data?.scope : accessCheck.data
    const active = restrictedPortal ? accessScope === 'accountant' || accessScope === 'internal' : internalFinance ? accessScope === 'internal' : accessScope === true
    if (accessCheck.error || !active) {
      if ((restrictedPortal || internalFinance) && !accessCheck.error) {
        if (restrictedPortal) await supabase.auth.signOut({ scope: 'local' })
        window.location.replace(restrictedPortal ? 'accountant-login.html' : accessScope === 'accountant' ? 'accountant-portal.html' : 'dashboard.html')
        throw new Error(restrictedPortal ? 'Přístup k portálu účetní není aktivní.' : 'Přístup k financím vyžaduje manažerské oprávnění.')
      }
      if (!accessCheck.error || accessCheck.error.code === '42501') await supabase.auth.signOut({ scope: 'local' })
      window.location.replace('index.html')
      throw new Error(restrictedPortal ? 'Přístup k portálu účetní není aktivní.' : internalFinance ? 'Přístup k financím vyžaduje manažerské oprávnění.' : 'Přístup vyžaduje aktivní zaměstnanecký účet.')
    }
  }
}
if (!hiringProfileId && pageName !== 'employee-start.html') {
  installPrivateFileLinks(supabase, supabaseUrl)
  window.setTimeout(() => syncOfflineRequests(), 0)
}
