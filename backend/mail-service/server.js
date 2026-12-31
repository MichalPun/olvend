import http from 'node:http'
import crypto from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { simpleParser } from 'mailparser'
import { stampInvoicePdf, stampedInvoiceFileName } from './finance-invoice-stamp.mjs'
import { createMobileTestFlow, readMobileCheckSettings, readMobileTestSettings } from './isds-mobile-test.mjs'
import { createPayrollGateway, readGatewayConfig } from './isds-payroll.mjs'
import { createInboxClient, createInboxFlow, readInboxSettings } from './isds-inbox.mjs'
import { createOutboxFlow, outboxFileExtensions } from './isds-outbox.mjs'
import { createRegzecOutbox } from './isds-regzec.mjs'
import { createRegzecAutomation } from './isds-regzec-automation.mjs'
import { createRegzecAutomationStore } from './isds-regzec-automation-store.mjs'
import { createRegzecProtocolMatcher } from './isds-regzec-protocol.mjs'
import { parseBapaOrderEmail } from './bapa-order-parser.mjs'

const PORT = Number(process.env.PORT || 10000)
const SUPABASE_URL = process.env.SUPABASE_URL || ''
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || ''
const ENCRYPTION_KEY_HEX = process.env.MAIL_CREDENTIAL_ENCRYPTION_KEY || ''
const ALLOWED_ORIGIN = process.env.MAIL_ALLOWED_ORIGIN || 'https://olvend.onrender.com'
const BODY_LIMIT = 28 * 1024 * 1024
const FINANCE_MAILBOX = 'fakturace@olmika.cz'
const FINANCE_SYNC_INTERVAL_MS = 5 * 60 * 1000
const FINANCE_PROCESS_INTERVAL_MS = 2 * 60 * 1000
const FINANCE_SYNC_COOLDOWN_MS = 90 * 1000
const FINANCE_ATTACHMENT_LIMIT = 25 * 1024 * 1024
const messageCache = new Map()
const MESSAGE_CACHE_LIMIT = 12
const deletedMessageTombstones = new Map()
let financeSyncPromise = null
let financeProcessingPromise = null
let lastFinanceSyncTriggerAt = 0

if (!SUPABASE_URL || !SERVICE_KEY || !/^[a-f0-9]{64}$/i.test(ENCRYPTION_KEY_HEX)) {
  console.warn('Mail service is missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY or a 64-character MAIL_CREDENTIAL_ENCRYPTION_KEY.')
}

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
const encryptionKey = /^[a-f0-9]{64}$/i.test(ENCRYPTION_KEY_HEX) ? Buffer.from(ENCRYPTION_KEY_HEX, 'hex') : null

function cors(req) {
  const origin = String(req.headers.origin || '')
  return {
    'Access-Control-Allow-Origin': origin === ALLOWED_ORIGIN || origin.startsWith('http://localhost:') ? origin : ALLOWED_ORIGIN,
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Expose-Headers': 'Content-Disposition, X-OLVEND-Internal-Number',
    'Vary': 'Origin'
  }
}

function send(req, res, status, value) {
  res.writeHead(status, { ...cors(req), 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(value))
}

function sendPdf(req, res, bytes, fileName, internalNumber) {
  res.writeHead(200, {
    ...cors(req),
    'Content-Type': 'application/pdf',
    'Content-Length': bytes.byteLength,
    'Content-Disposition': `attachment; filename="${fileName.replace(/["\r\n]/g, '')}"`,
    'Cache-Control': 'private, no-store',
    'X-OLVEND-Internal-Number': internalNumber
  })
  res.end(Buffer.from(bytes))
}

function body(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0
    req.on('data', chunk => { size += chunk.length; if (size > BODY_LIMIT) return reject(new Error('Payload is too large.')); chunks.push(chunk) })
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}) } catch { reject(new Error('Invalid JSON.')) } })
    req.on('error', reject)
  })
}

function encrypt(secret) {
  if (!encryptionKey) throw new Error('Mail encryption key is not configured.')
  const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv)
  const encrypted = Buffer.concat([cipher.update(String(secret), 'utf8'), cipher.final()])
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), encrypted.toString('base64')].join('.')
}

function decrypt(ciphertext) {
  if (!encryptionKey) throw new Error('Mail encryption key is not configured.')
  const [iv, tag, encrypted] = String(ciphertext).split('.').map(part => Buffer.from(part, 'base64'))
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
}

async function authenticatedUser(req) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!token) throw Object.assign(new Error('Unauthorized.'), { status: 401 })
  const { data: { user }, error } = await admin.auth.getUser(token)
  if (error || !user) throw Object.assign(new Error('Unauthorized.'), { status: 401 })
  return user
}

async function currentEmployee(req) {
  const user = await authenticatedUser(req)
  const { data: employee, error: employeeError } = await admin.from('employees').select('id,name,surname,email,role,active').eq('auth_user_id', user.id).maybeSingle()
  if (employeeError || !employee || employee.active === false) throw Object.assign(new Error('Employee account is not active.'), { status: 403 })
  return employee
}

async function currentFinanceActor(req) {
  const user = await authenticatedUser(req)
  const { data: employee, error: employeeError } = await admin.from('employees').select('id,name,surname,email,role,active').eq('auth_user_id', user.id).maybeSingle()
  if (employeeError) throw employeeError
  if (employee?.active !== false && /(admin|manager|manaž|manaz|vedouc|majitel|finance|accountant|účet|ucet)/i.test(String(employee?.role || ''))) {
    return { kind: 'internal', id: employee.id, authUserId: user.id }
  }
  const { data: portal, error: portalError } = await admin.from('finance_portal_users').select('id,active,access_from,access_until').eq('auth_user_id', user.id).maybeSingle()
  if (portalError) throw portalError
  const today = new Date().toISOString().slice(0, 10)
  if (!portal?.active || (portal.access_from && portal.access_from > today) || (portal.access_until && portal.access_until < today)) {
    throw Object.assign(new Error('K označeným účetním podkladům nemáte přístup.'), { status: 403 })
  }
  return { kind: 'accountant', id: portal.id, authUserId: user.id }
}

async function canDownloadInvoice(actor, invoiceId) {
  if (actor.kind === 'internal') return true
  const { data: items, error: itemError } = await admin.from('finance_accounting_package_items').select('package_id').eq('invoice_id', invoiceId)
  if (itemError) throw itemError
  const packageIds = [...new Set((items || []).map(item => item.package_id))]
  if (!packageIds.length) return false
  const { count, error: packageError } = await admin.from('finance_accounting_packages').select('id', { count: 'exact', head: true }).in('id', packageIds).neq('status', 'draft')
  if (packageError) throw packageError
  return Number(count || 0) > 0
}

async function stampedInvoice(req, res, url) {
  const actor = await currentFinanceActor(req)
  const invoiceId = Number(url.searchParams.get('id'))
  if (!Number.isInteger(invoiceId) || invoiceId < 1) throw Object.assign(new Error('Neplatné ID faktury.'), { status: 400 })
  if (!(await canDownloadInvoice(actor, invoiceId))) throw Object.assign(new Error('Faktura není součástí zpřístupněného účetního balíčku.'), { status: 403 })

  const { data: invoice, error: invoiceError } = await admin.from('finance_received_invoices')
    .select('id,internal_number,document_number').eq('id', invoiceId).maybeSingle()
  if (invoiceError) throw invoiceError
  if (!invoice) throw Object.assign(new Error('Faktura nebyla nalezena.'), { status: 404 })
  const { data: attachment, error: attachmentError } = await admin.from('finance_invoice_attachments')
    .select('storage_bucket,storage_path,file_name,mime_type').eq('invoice_id', invoiceId).eq('kind', 'original').order('id').limit(1).maybeSingle()
  if (attachmentError) throw attachmentError
  if (!attachment) throw Object.assign(new Error('Faktura nemá uložený originál.'), { status: 404 })
  if (String(attachment.mime_type || '').toLowerCase() !== 'application/pdf' && !/\.pdf$/i.test(String(attachment.file_name || ''))) {
    throw Object.assign(new Error('Označenou kopii lze zatím vytvořit jen z PDF originálu.'), { status: 422 })
  }

  const { data: original, error: downloadError } = await admin.storage.from(attachment.storage_bucket).download(attachment.storage_path)
  if (downloadError) throw downloadError
  const sourceBytes = new Uint8Array(await original.arrayBuffer())
  const output = await stampInvoicePdf(sourceBytes, { internalNumber: invoice.internal_number, documentNumber: invoice.document_number })
  return sendPdf(req, res, output, stampedInvoiceFileName(invoice.internal_number, attachment.file_name), invoice.internal_number)
}

function requireFinanceManager(employee) {
  if (!/(admin|manager|manaž|manaz|vedouc|majitel|finance|accountant|účet|ucet)/i.test(String(employee?.role || ''))) {
    throw Object.assign(new Error('Finance mailbox requires manager access.'), { status: 403 })
  }
  return employee
}

function normalizeConfig(input = {}) {
  const email = String(input.email_address || '').trim().toLowerCase()
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('Invalid email address.')
  return {
    email_address: email,
    display_name: String(input.display_name || '').trim(),
    username: String(input.username || email).trim(),
    password: String(input.password || ''),
    imap_host: String(input.imap_host || 'imap.mail.webnode.com').trim(),
    imap_port: Number(input.imap_port || 993),
    imap_secure: input.imap_secure !== false,
    smtp_host: String(input.smtp_host || 'smtp.mail.webnode.com').trim(),
    smtp_port: Number(input.smtp_port || 465),
    smtp_secure: input.smtp_secure !== false
  }
}

async function accountFor(employeeId) {
  const { data, error } = await admin.from('mail_accounts').select('*').eq('employee_id', employeeId).eq('account_purpose', 'personal').eq('active', true).order('created_at').limit(1).maybeSingle()
  if (error) throw error
  if (!data) throw Object.assign(new Error('Mailbox is not connected.'), { status: 404 })
  return data
}

function accountCredentials(account) {
  return { ...account, password: decrypt(account.password_ciphertext) }
}

function cacheMessage(key, value) {
  messageCache.delete(key)
  messageCache.set(key, value)
  while (messageCache.size > MESSAGE_CACHE_LIMIT) messageCache.delete(messageCache.keys().next().value)
}

async function markMessageRead(account, folder, uid) {
  await admin.from('mail_message_index').update({ is_read: true, synced_at: new Date().toISOString() }).eq('account_id', account.id).eq('folder_path', folder).eq('uid', uid)
  const client = await imapClient(account)
  try {
    const lock = await client.getMailboxLock(folder)
    try { await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true }) } finally { lock.release() }
  } finally { await client.logout().catch(() => {}) }
}

async function testIncomingConnection(config) {
  if (!config.password) throw new Error('Mailbox password is required.')
  const imap = new ImapFlow({ host: config.imap_host, port: config.imap_port, secure: config.imap_secure, auth: { user: config.username, pass: config.password }, logger: false, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000 })
  await imap.connect(); await imap.logout()
  return { imap: true, outgoing: 'resend' }
}

const addressList = addresses => (addresses || []).map(item => ({ name: item.name || '', address: item.address || '' }))
const folderName = value => String(value || 'INBOX').replace(/[\r\n]/g, '')

async function imapClient(account) {
  const config = accountCredentials(account)
  const client = new ImapFlow({ host: config.imap_host, port: config.imap_port, secure: config.imap_secure, auth: { user: config.username, pass: config.password }, logger: false, connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000 })
  await client.connect()
  return client
}

async function listMessages(account, folder, limit = 50) {
  const client = await imapClient(account), messages = []
  try {
    const lock = await client.getMailboxLock(folder)
    try {
      const exists = Number(client.mailbox?.exists || 0), start = Math.max(1, exists - Math.min(limit, 100) + 1)
      for await (const item of client.fetch(`${start}:*`, { uid: true, envelope: true, flags: true, size: true, bodyStructure: true })) {
        const from = addressList(item.envelope?.from)[0] || {}
        messages.push({ uid: item.uid, subject: item.envelope?.subject || '(bez předmětu)', sender_name: from.name || from.address || '', sender_address: from.address || '', received_at: item.envelope?.date || null, is_read: item.flags?.has('\\Seen') || false, is_answered: item.flags?.has('\\Answered') || false, is_flagged: item.flags?.has('\\Flagged') || false, has_attachments: JSON.stringify(item.bodyStructure || '').toLowerCase().includes('attachment'), size_bytes: item.size || 0 })
      }
    } finally { lock.release() }
  } finally { await client.logout().catch(() => {}) }
  return messages.reverse()
}

async function syncIndex(account, employeeId) {
  const now = Date.now()
  for (const [key, expiresAt] of deletedMessageTombstones) if (expiresAt <= now) deletedMessageTombstones.delete(key)
  const messages = (await listMessages(account, 'INBOX', 100)).filter(message => !deletedMessageTombstones.has(`${account.id}:INBOX:${message.uid}`))
  const { error: clearError } = await admin.from('mail_message_index').delete().eq('account_id', account.id).eq('folder_path', 'INBOX')
  if (clearError) throw clearError
  if (messages.length) {
    const rows = messages.map(item => ({ account_id: account.id, employee_id: employeeId, folder_path: 'INBOX', ...item, recipients: [], synced_at: new Date().toISOString() }))
    const { error } = await admin.from('mail_message_index').upsert(rows, { onConflict: 'account_id,folder_path,uid' })
    if (error) throw error
  }
  await admin.from('mail_accounts').update({ last_sync_at: new Date().toISOString(), last_error: null, updated_at: new Date().toISOString() }).eq('id', account.id)
  return messages
}

async function financeAccount(allowMissing = false) {
  const { data, error } = await admin.from('mail_accounts').select('*').eq('account_purpose', 'finance_intake').eq('active', true).order('updated_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw error
  if (!data && !allowMissing) throw Object.assign(new Error('Finance mailbox is not connected.'), { status: 404 })
  return data || null
}

function safeFinanceAccount(account) {
  if (!account) return null
  const { password_ciphertext, ...safe } = account
  return safe
}

function financeConfig(input = {}, existing = null) {
  const config = normalizeConfig({ ...input, email_address: FINANCE_MAILBOX, username: input.username || FINANCE_MAILBOX })
  if (config.email_address !== FINANCE_MAILBOX) throw Object.assign(new Error('Invalid finance mailbox.'), { status: 400 })
  if (!config.password && existing) config.password = decrypt(existing.password_ciphertext)
  return config
}

const supportedFinanceAttachment = attachment => {
  const filename = String(attachment?.filename || '').toLowerCase()
  const contentType = String(attachment?.contentType || '').toLowerCase()
  return /\.(pdf|isdoc|isdocx|xml|jpg|jpeg|png|tif|tiff|gpc|csv|xlsx|xls)$/.test(filename)
    || ['application/pdf', 'application/isdoc', 'application/xml', 'text/xml', 'text/plain', 'text/csv',
      'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'image/jpeg', 'image/png', 'image/tiff'].includes(contentType)
}

const safeFileName = value => String(value || 'priloha').normalize('NFKD').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120) || 'priloha'

async function intakeStats() {
  const { data, error } = await admin.from('finance_document_intake_queue').select('status')
  if (error) throw error
  const statuses = {}
  for (const row of data || []) statuses[row.status] = (statuses[row.status] || 0) + 1
  return { total: (data || []).length, statuses }
}

async function storeFinanceAttachment(account, parsed, attachment, attachmentIndex, uid) {
  const content = Buffer.from(attachment.content || '')
  if (!content.length || content.length > FINANCE_ATTACHMENT_LIMIT || !supportedFinanceAttachment(attachment)) return { ignored: 1 }
  const sha256 = crypto.createHash('sha256').update(content).digest('hex')
  const { data: duplicate, error: duplicateError } = await admin.from('finance_document_intake_queue').select('id').eq('sha256', sha256).limit(1).maybeSingle()
  if (duplicateError) throw duplicateError
  if (duplicate) return { duplicate: 1 }

  const receivedAt = parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime()) ? parsed.date : new Date()
  const month = receivedAt.toISOString().slice(0, 7).replace('-', '/')
  const filename = safeFileName(attachment.filename || `priloha-${attachmentIndex + 1}`)
  const storagePath = `intake/${month}/${sha256}-${filename}`
  const { error: uploadError } = await admin.storage.from('finance-private').upload(storagePath, content, { contentType: attachment.contentType || 'application/octet-stream', upsert: false })
  if (uploadError && !/(already exists|duplicate)/i.test(String(uploadError.message || uploadError))) throw uploadError

  const sender = parsed.from?.value?.[0] || {}
  const row = {
    source_kind: 'email', mail_account_uuid: account.id, mail_folder: 'INBOX', mail_uid: uid,
    mail_message_id: parsed.messageId || null, sender_address: sender.address || null,
    subject: parsed.subject || '(bez předmětu)', attachment_index: attachmentIndex,
    file_name: filename, mime_type: attachment.contentType || 'application/octet-stream',
    size_bytes: content.length, sha256, storage_path: storagePath, status: 'queued',
    message_received_at: receivedAt.toISOString()
  }
  const { error: insertError } = await admin.from('finance_document_intake_queue').upsert(row, { onConflict: 'sha256', ignoreDuplicates: true })
  if (insertError) throw insertError
  return { queued: 1 }
}

async function storeBapaOrderEmail(account, parsed, uid) {
  const order = parseBapaOrderEmail(parsed)
  if (!order) return {}
  const sender = parsed.from?.value?.[0] || {}
  const receivedAt = parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime()) ? parsed.date : new Date()
  const payload = {
    ...order,
    source_message_id: parsed.messageId || `imap:${account.id}:INBOX:${uid}`,
    source_mail_uid: uid,
    source_sender: sender.address || null,
    source_subject: parsed.subject || '(bez předmětu)',
    source_received_at: receivedAt.toISOString()
  }
  const { data, error } = await admin.rpc('ingest_bapa_order_email_v39', { p_payload: payload })
  if (error) throw error
  if (data?.status === 'duplicate_conflict') throw new Error(`Objednávka ${order.external_order_number} už existuje s jiným počtem kusů.`)
  return data?.status === 'created' ? { orders_created: 1 } : { orders_duplicate: 1 }
}

async function syncFinanceIntake(account) {
  const client = await imapClient(account)
  const result = { scanned_messages: 0, queued: 0, duplicate: 0, ignored: 0, failed: 0, orders_created: 0, orders_duplicate: 0, orders_failed: 0 }
  let latestUid = Number(account.finance_last_uid || 0)
  const previousUidValidity = String(account.finance_uid_validity || '')
  let uidValidity = previousUidValidity
  try {
    const lock = await client.getMailboxLock('INBOX')
    try {
      uidValidity = String(client.mailbox?.uidValidity || uidValidity || '')
      if (previousUidValidity && uidValidity && previousUidValidity !== uidValidity) latestUid = 0
      const since = new Date(Date.now() - Math.max(1, Number(account.sync_history_days || 90)) * 86400000)
      const found = await client.search({ since }, { uid: true })
      const uids = [...new Set((found || []).map(Number).filter(uid => Number.isFinite(uid) && uid > latestUid))].sort((a, b) => a - b).slice(-150)
      for (const uid of uids) {
        latestUid = Math.max(latestUid, uid)
        const item = await client.fetchOne(uid, { source: true }, { uid: true })
        if (!item?.source) continue
        result.scanned_messages += 1
        try {
          const parsed = await simpleParser(item.source)
          try {
            const storedOrder = await storeBapaOrderEmail(account, parsed, uid)
            for (const [key, value] of Object.entries(storedOrder)) result[key] = (result[key] || 0) + Number(value || 0)
          } catch (error) {
            result.orders_failed += 1
            console.warn(`Finance BAPA order ${uid} failed:`, error.message)
          }
          for (let index = 0; index < parsed.attachments.length; index += 1) {
            try {
              const stored = await storeFinanceAttachment(account, parsed, parsed.attachments[index], index, uid)
              for (const [key, value] of Object.entries(stored)) result[key] = (result[key] || 0) + Number(value || 0)
            } catch (error) {
              result.failed += 1
              console.warn(`Finance attachment ${uid}/${index} failed:`, error.message)
            }
          }
        } catch (error) {
          result.failed += 1
          console.warn(`Finance message ${uid} could not be parsed:`, error.message)
        }
      }
    } finally { lock.release() }
  } finally { await client.logout().catch(() => {}) }

  const syncedAt = new Date().toISOString()
  const { error } = await admin.from('mail_accounts').update({
    finance_last_uid: latestUid || null, finance_uid_validity: uidValidity || null,
    finance_last_result: result, last_sync_at: syncedAt, last_error: null, updated_at: syncedAt
  }).eq('id', account.id)
  if (error) throw error
  return { ...result, synced_at: syncedAt, stats: await intakeStats() }
}

function triggerFinanceSync(source = 'timer') {
  const now = Date.now()
  if (financeSyncPromise) return financeSyncPromise
  if (source === 'health' && now - lastFinanceSyncTriggerAt < FINANCE_SYNC_COOLDOWN_MS) return null
  lastFinanceSyncTriggerAt = now
  financeSyncPromise = (async () => {
    const account = await financeAccount(true)
    let sync = null
    if (account) sync = await syncFinanceIntake(account)
    const extraction = await triggerFinanceProcessing()
    return { ...(sync || {}), extraction }
  })().catch(async error => {
    console.error('Finance mailbox sync failed:', error)
    const account = await financeAccount(true).catch(() => null)
    if (account) await admin.from('mail_accounts').update({ last_error: String(error.message || error), updated_at: new Date().toISOString() }).eq('id', account.id)
    return null
  }).finally(() => { financeSyncPromise = null })
  return financeSyncPromise
}

function triggerFinanceProcessing() {
  if (financeProcessingPromise) return financeProcessingPromise
  financeProcessingPromise = processFinanceDocuments({limit:8})
    .catch(error=>{console.error('Finance attachment extraction failed:',error);return {failed:1,error:String(error?.message||error)}})
    .finally(()=>{financeProcessingPromise=null})
  return financeProcessingPromise
}

async function invokeFinanceDocumentAi(queueId) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 3 * 60 * 1000)
  try {
    const response = await fetch(`${SUPABASE_URL}/functions/v1/finance-document-ai`, {
      method:'POST',
      headers:{
        Authorization:`Bearer ${SERVICE_KEY}`,
        apikey:SERVICE_KEY,
        'Content-Type':'application/json'
      },
      body:JSON.stringify({queue_id:queueId}),
      signal:controller.signal
    })
    const payload = await response.json().catch(()=>({}))
    if (!response.ok || payload?.error) {
      throw new Error(payload?.error || `Finance AI returned HTTP ${response.status}.`)
    }
    return payload
  } finally {
    clearTimeout(timeout)
  }
}

async function processFinanceDocuments({limit=8}={}) {
  const queued=await admin.from('finance_document_intake_queue').select('id,file_name').eq('status','queued').order('discovered_at',{ascending:true}).limit(limit)
  if (queued.error) throw queued.error
  const result={processed:0,failed:0,engine:'openai_finance_document',items:[]}
  for (const item of queued.data || []) {
    try {
      const data=await invokeFinanceDocumentAi(item.id)
      result.processed+=1
      result.items.push({queue_id:item.id,file_name:item.file_name,document_kind:data?.document_kind,
        invoice_id:data?.invoice_id,payment_instruction_id:data?.payment_instruction_id,
        bank_import_sha256:data?.bank_import_sha256,card_settlement_id:data?.card_settlement_id,state:data?.state})
    } catch (error) {
      result.failed+=1
      const message=String(error?.message || error || 'AI processing failed')
      console.warn(`Finance queue ${item.id} (${item.file_name}) failed:`,message)
      result.items.push({queue_id:item.id,file_name:item.file_name,error:message})
    }
  }
  return result
}

const isdsStore = admin.from('payroll_isds_submissions')
function isdsValue({ data, error }) {
  if (error) throw new Error('Záznam podání ISDS se nepodařilo uložit nebo načíst.')
  return data
}
const payrollIsdsStore = {
  async history(employee) {
    return isdsValue(await isdsStore.select('token,mode,state,concept_id,message_id,expires_at,created_at,transport').eq('employee_id', employee)
      .order('created_at', { ascending: false }).limit(25))
  },
  async create(entry) {
    const now = new Date().toISOString()
    isdsValue(await isdsStore.update({ state: 'failed', payload: null, callback_id: null })
      .lt('expires_at', now).in('state', ['login', 'confirming']))
    isdsValue(await isdsStore.update({ state: 'unconfirmed', callback_id: null, payload: null })
      .lt('expires_at', now).in('state', ['concept', 'sending']))
    const { error } = await isdsStore.insert(entry)
    if (error?.code === '23505') {
      throw Object.assign(new Error('Už máte otevřené podání ISDS. Pokračujte z historie nebo dokončete přihlášení v otevřené kartě.'), { status: 409 })
    }
    isdsValue({ error })
  },
  async find(reference, employee) {
    return isdsValue(await isdsStore.select('*').eq('token', reference).eq('employee_id', employee).maybeSingle())
  },
  async claim(entry, sessionId) {
    const state = entry.state === 'login' ? 'confirming' : 'sending'
    return isdsValue(await isdsStore.update({ state, callback_id: sessionId }).eq('token', entry.token)
      .eq('state', entry.state).select('token').maybeSingle())
  },
  async finish(entry, values) {
    return isdsValue(await isdsStore.update(values).eq('token', entry.token).select('token,mode,state,concept_id,message_id,expires_at').single())
  },
}
const payrollGateway = createPayrollGateway({
  config: encryptionKey ? readGatewayConfig(process.env) : null, encrypt, decrypt, store: payrollIsdsStore,
})
const mobileTestSettings = encryptionKey ? readMobileTestSettings(process.env) : null
const payrollMobileTest = createMobileTestFlow({ settings: mobileTestSettings, encrypt, decrypt, store: payrollIsdsStore })

const mobileCheckSettings = encryptionKey ? readMobileCheckSettings(process.env) : null
const payrollMobileCheck = createMobileTestFlow({ settings: mobileCheckSettings, encrypt, decrypt, store: payrollIsdsStore })

const inboxSettings = readInboxSettings(process.env)
const isdsClient = inboxSettings && createInboxClient(inboxSettings)
const isdsInbox = createInboxFlow(isdsClient)
const outboxEnabled = process.env.OLVEND_ISDS_OUTBOX_ENABLED === 'true'
const directRegzecEnabled = Boolean(isdsClient) && process.env.OLVEND_ISDS_REGZEC_ENABLED === 'true'
const outboxStore = {
  async find(intent) {
    return isdsValue(await admin.from('isds_outbox_submissions').select('fingerprint,state,message_id')
      .eq('id', intent.id).eq('employee_id', intent.employee_id).maybeSingle())
  },
  async reserve(intent, filingKeys) {
    const result = filingKeys
      ? await admin.rpc('reserve_isds_regzec_batch', {
        p_id: intent.id, p_employee_id: intent.employee_id, p_fingerprint: intent.fingerprint, p_filing_keys: filingKeys,
      })
      : await admin.from('isds_outbox_submissions')
        .upsert(intent, { onConflict: 'id', ignoreDuplicates: true }).select('id').maybeSingle()
    return result.error?.code === '23505' ? null : isdsValue(result)
  },
  async finish(intent, values, filingKeys) {
    const update = admin.from('isds_outbox_submissions').update(values)
      .eq('employee_id', intent.employee_id).eq('state', 'sending')
    if (!filingKeys) return isdsValue(await update.eq('id', intent.id).select('id').single())
    const rows = isdsValue(await update.or(`id.eq.${intent.id},parent_submission_id.eq.${intent.id}`).select('id'))
    if (rows.length !== filingKeys.length + 1) throw new Error('Záznam hromadného podání ISDS není úplný.')
  },
}
const isdsOutbox = createOutboxFlow({ client: isdsClient, enabled: outboxEnabled, store: outboxStore })
const regzecStore = {
    async loadFiling(contractId, action) {
      const [relation, draft] = await Promise.all([
        admin.from('payroll_employment_contracts')
          .select('employee_id,record_state,current_version,status,valid_to,jmhz_employment_id')
          .eq('id', contractId).maybeSingle(),
        admin.from('payroll_cssz_registration_drafts').select('fields')
          .eq('contract_id', contractId).eq('action', action).maybeSingle(),
      ])
      const contract = isdsValue(relation)
      const fields = isdsValue(draft)?.fields
      if (!contract || !fields) return null
      const profile = isdsValue(await admin.from('payroll_employee_profiles').select('national_id,cssz_oic')
        .eq('employee_id', contract.employee_id).maybeSingle())
      return { contract, fields, profile }
    },
    async findFiling(filingKey) {
      return isdsValue(await admin.from('isds_outbox_submissions').select('state,message_id')
        .eq('filing_key', filingKey).in('state', ['sending','sent'])
        .or('cssz_result.is.null,cssz_result.eq.accepted').maybeSingle())
    },
}
const isdsRegzec = createRegzecOutbox({
  outbox: createOutboxFlow({ client: isdsClient, enabled: directRegzecEnabled, store: outboxStore }),
  sendingEnabled: directRegzecEnabled,
  store: regzecStore,
})
const regzecAutomationSetting = process.env.OLVEND_ISDS_REGZEC_AUTOMATION
const regzecAutomationMode = regzecAutomationSetting === 'live' && directRegzecEnabled ? 'live' :
  regzecAutomationSetting === 'off' ? 'off' : 'preview'
const regzecAutomationStore = createRegzecAutomationStore(admin, isdsValue)
const runRegzecAutomation = createRegzecAutomation({
  store: regzecAutomationStore, mode: regzecAutomationMode,
  async submit(source, result, day, requestId) {
    const sender = createRegzecOutbox({
      store: regzecStore, sendingEnabled: true,
      outbox: createOutboxFlow({ client: isdsClient, enabled: directRegzecEnabled, store: {
        ...outboxStore,
        reserve: intent => regzecAutomationStore.reserve(source, day, result.effective, intent),
      } }),
    })
    return sender({ employee: source.job.verified_by, action: 'regzec-send', input: {
      contractId: source.job.contract_id, action: source.job.action,
      fileName: result.name, xml: result.xml, requestId, confirmed: true,
    } })
  },
})
const matchRegzecProtocols = createRegzecProtocolMatcher({ store: regzecAutomationStore, client: isdsClient })

function triggerRegzecAutomation() {
  void runRegzecAutomation().catch(() => console.warn('Kontrolu automatických podání REGZEC se nepodařilo dokončit.'))
}

async function routeDatabox(req, res, employee, action, outgoing) {
  if (req.headers.origin !== ALLOWED_ORIGIN || employee.active !== true || employee.role?.toLowerCase() !== 'admin') {
    return send(req, res, 403, { error: 'Datové zprávy jsou dostupné správcům OLVENDU.' })
  }
  const input = (await body(req)) || {}
  if (outgoing && action === 'regzec-automation') {
    if (input.operation === 'verify' && regzecAutomationMode !== 'off') {
      await regzecAutomationStore.verify(input, employee.id, regzecAutomationMode)
      triggerRegzecAutomation()
    } else if (input.operation === 'cancel') {
      await regzecAutomationStore.cancel(input)
    } else if (input.operation !== 'status') {
      return send(req, res, 400, { error: 'Automatické podání teď není dostupné.' })
    }
    return send(req, res, 200, { mode: regzecAutomationMode, jobs: await regzecAutomationStore.list() })
  }
  const handler = !outgoing ? isdsInbox : action.startsWith('regzec-') ? isdsRegzec : isdsOutbox
  const result = await handler({ employee: employee.id, action, input })
  if (!outgoing && action === 'list' && result.messages?.length) {
    void matchRegzecProtocols(result.messages).catch(() => console.warn('Protokoly REGZEC se nepodařilo přiřadit.'))
  }
  if (action === 'availability') {
    result.outboxEnabled = Boolean(isdsClient) && outboxEnabled
    result.outboxFileExtensions = outboxFileExtensions
  }
  const headers = { ...cors(req), 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
  if (result.bytes) {
    res.writeHead(200, {
      ...headers, 'Content-Type': 'application/octet-stream',
      'Content-Length': result.bytes.length, 'Content-Disposition': `attachment; filename="${result.fileName}"`,
    })
    return res.end(result.bytes)
  }
  res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(result))
}

async function routePayrollGateway(req, res, employee, action) {
  const requestOrigin = req.headers.origin
  if (requestOrigin !== ALLOWED_ORIGIN) return send(req, res, 403, { error: 'Přístup k podání ISDS je povolen z OLVENDU.' })
  const access = createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: req.headers.authorization } },
  })
  const { data, error } = await access.rpc('has_payroll_card_access')
  if (error || !data) return send(req, res, 403, { error: 'K podání potřebujete mzdovou roli.' })
  const context = { employee: employee.id, action, input: await body(req) }
  const handler = action.startsWith('mobile-check-') ? payrollMobileCheck
    : action.startsWith('mobile-') ? payrollMobileTest : payrollGateway
  const result = await handler(context)
  if (action === 'status') {
    result.mobileTestAvailable = Boolean(mobileTestSettings)
    result.mobileCheckAvailable = Boolean(mobileCheckSettings)
  }
  res.writeHead(200, { ...cors(req), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' })
  res.end(JSON.stringify(result))
}

async function route(req, res) {
  if (req.method === 'OPTIONS') { res.writeHead(204, cors(req)); return res.end() }
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
  if (req.method === 'GET' && url.pathname === '/healthz') {
    if (url.searchParams.get('finance') === '1') triggerFinanceSync('health')
    return send(req, res, 200, { ok: true, service: 'olvend-mail-service' })
  }
  if (req.method === 'GET' && url.pathname === '/finance/invoice-stamped') return stampedInvoice(req, res, url)
  const employee = await currentEmployee(req)
  const inbox = /^\/isds\/inbox\/(availability|list|sent|attachments|original|receipt)$/.exec(url.pathname)
  if (req.method === 'POST' && inbox) return routeDatabox(req, res, employee, inbox[1], false)
  const outbox = /^\/isds\/outbox\/(recipient|send|regzec-preview|regzec-send|regzec-automation)$/.exec(url.pathname)
  if (req.method === 'POST' && outbox) return routeDatabox(req, res, employee, outbox[1], true)
  const gateway = /^\/payroll\/isds\/(status|history|begin|resume|mobile-begin|mobile-status|mobile-send|mobile-check-begin|mobile-check-status)$/.exec(url.pathname)
  if (req.method === 'POST' && gateway) return routePayrollGateway(req, res, employee, gateway[1])

  if (url.pathname.startsWith('/finance/')) requireFinanceManager(employee)
  if (req.method === 'GET' && url.pathname === '/finance/account') {
    const account = await financeAccount(true)
    return send(req, res, 200, { account: safeFinanceAccount(account), stats: await intakeStats() })
  }
  if (req.method === 'POST' && url.pathname === '/finance/account/test') {
    const existing = await financeAccount(true), config = financeConfig(await body(req), existing)
    if (!config.password) throw new Error('Mailbox password is required.')
    await testIncomingConnection(config)
    return send(req, res, 200, { ok: true, imap: true, email_address: FINANCE_MAILBOX })
  }
  if (req.method === 'POST' && url.pathname === '/finance/account') {
    const input = await body(req)
    let existing = await financeAccount(true)
    if (!existing) {
      const { data, error } = await admin.from('mail_accounts').select('*').eq('email_address', FINANCE_MAILBOX).order('updated_at', { ascending: false }).limit(1).maybeSingle()
      if (error) throw error
      existing = data || null
    }
    const config = financeConfig(input, existing)
    if (!config.password) throw new Error('Mailbox password is required.')
    await testIncomingConnection(config)
    const row = {
      employee_id: employee.id, email_address: FINANCE_MAILBOX, display_name: String(input.display_name || 'Fakturace OLMIKA').trim(),
      username: config.username, password_ciphertext: input.password ? encrypt(config.password) : existing?.password_ciphertext,
      imap_host: config.imap_host, imap_port: config.imap_port, imap_secure: config.imap_secure,
      smtp_host: config.smtp_host, smtp_port: config.smtp_port, smtp_secure: config.smtp_secure,
      sync_history_days: Math.min(3650, Math.max(1, Number(input.sync_history_days || 90))),
      sync_folders: false, sync_deletions: false, download_attachments: true,
      account_purpose: 'finance_intake', active: true, last_error: null, updated_at: new Date().toISOString()
    }
    let saved
    if (existing?.id) {
      const { data, error } = await admin.from('mail_accounts').update(row).eq('id', existing.id).select('*').single()
      if (error) throw error
      saved = data
    } else {
      const { data, error } = await admin.from('mail_accounts').insert(row).select('*').single()
      if (error) throw error
      saved = data
    }
    triggerFinanceSync('setup')
    return send(req, res, 200, { account: safeFinanceAccount(saved), stats: await intakeStats() })
  }
  if (req.method === 'POST' && url.pathname === '/finance/sync') {
    await financeAccount()
    const result = await triggerFinanceSync('manual')
    return send(req, res, 200, { ok: true, result, account: safeFinanceAccount(await financeAccount()) })
  }

  if (req.method === 'GET' && url.pathname === '/account') {
    const { data, error } = await admin.from('mail_accounts')
      .select('id,employee_id,email_address,display_name,username,imap_host,imap_port,imap_secure,smtp_host,smtp_port,smtp_secure,sync_history_days,sync_folders,sync_deletions,download_attachments,last_sync_at,last_error,active,created_at,updated_at')
      .eq('employee_id', employee.id).eq('account_purpose', 'personal').eq('active', true).order('updated_at', { ascending: false }).limit(1).maybeSingle()
    if (error) throw error
    return send(req, res, 200, { account: data })
  }
  if (req.method === 'POST' && url.pathname === '/account/test') {
    const config = normalizeConfig(await body(req)); await testIncomingConnection(config)
    return send(req, res, 200, { ok: true, imap: true, outgoing: 'resend' })
  }
  if (req.method === 'POST' && url.pathname === '/account') {
    const input = await body(req), config = normalizeConfig(input)
    if (!config.password) throw new Error('Mailbox password is required.')
    await testIncomingConnection(config)
    const row = { employee_id: employee.id, ...config, password_ciphertext: encrypt(config.password), password: undefined, sync_history_days: Number(input.sync_history_days || 90), sync_folders: input.sync_folders !== false, sync_deletions: input.sync_deletions !== false, download_attachments: Boolean(input.download_attachments), account_purpose: 'personal', updated_at: new Date().toISOString() }
    delete row.password
    const { data, error } = await admin.from('mail_accounts').upsert(row, { onConflict: 'employee_id,email_address' }).select('id,email_address,display_name,last_sync_at').single()
    if (error) throw error
    return send(req, res, 200, { account: data })
  }
  const account = await accountFor(employee.id)
  if (req.method === 'POST' && url.pathname === '/sync') return send(req, res, 200, { messages: await syncIndex(account, employee.id) })
  if (req.method === 'GET' && url.pathname === '/folders') {
    const client = await imapClient(account); try { const folders = await client.list(); return send(req, res, 200, { folders: folders.map(item => ({ path: item.path, name: item.name, special_use: item.specialUse || null })) }) } finally { await client.logout().catch(() => {}) }
  }
  if (req.method === 'GET' && url.pathname === '/messages/cached') {
    const folder = folderName(url.searchParams.get('folder')), limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 60)))
    const { data, error } = await admin.from('mail_message_index')
      .select('uid,subject,sender_name,sender_address,received_at,preview_text,is_read,is_answered,is_flagged,has_attachments,size_bytes')
      .eq('account_id', account.id).eq('folder_path', folder).order('received_at', { ascending: false }).limit(limit)
    if (error) throw error
    return send(req, res, 200, { messages: data || [], cached: true })
  }
  if (req.method === 'GET' && url.pathname === '/messages') {
    const folder = folderName(url.searchParams.get('folder'))
    const messages = folder.toUpperCase() === 'INBOX' ? await syncIndex(account, employee.id) : await listMessages(account, folder, Number(url.searchParams.get('limit') || 50))
    return send(req, res, 200, { messages })
  }
  if (req.method === 'GET' && url.pathname === '/message') {
    const folder = folderName(url.searchParams.get('folder')), uid = Number(url.searchParams.get('uid')), peek = url.searchParams.get('peek') === '1'
    const cacheKey = `${account.id}:${folder}:${uid}`
    const cached = messageCache.get(cacheKey)
    if (cached) {
      if (!peek) markMessageRead(account, folder, uid).catch(error => console.warn('Could not mark cached message as read:', error.message))
      return send(req, res, 200, cached)
    }
    const client = await imapClient(account)
    try {
      const lock = await client.getMailboxLock(folder)
      try {
        const item = await client.fetchOne(uid, { source: true, flags: true }, { uid: true })
        if (!item?.source) throw Object.assign(new Error('Message not found.'), { status: 404 })
        const parsed = await simpleParser(item.source)
        if (!peek) {
          await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true })
          await admin.from('mail_message_index').update({ is_read: true, synced_at: new Date().toISOString() }).eq('account_id', account.id).eq('folder_path', folder).eq('uid', uid)
        }
        const result = { message: { uid, subject: parsed.subject || '(bez předmětu)', from: parsed.from?.value || [], to: parsed.to?.value || [], cc: parsed.cc?.value || [], date: parsed.date || null, html: parsed.html || '', text: parsed.text || '', attachments: parsed.attachments.map((a, index) => ({ index, filename: a.filename || `priloha-${index + 1}`, content_type: a.contentType, size: a.size, content: a.content.toString('base64') })) } }
        if (item.source.length <= 4 * 1024 * 1024) cacheMessage(cacheKey, result)
        return send(req, res, 200, result)
      } finally { lock.release() }
    } finally { await client.logout().catch(() => {}) }
  }
  if (req.method === 'DELETE' && url.pathname === '/message') {
    const client = await imapClient(account), folder = folderName(url.searchParams.get('folder')), uid = Number(url.searchParams.get('uid'))
    if (!Number.isFinite(uid) || uid <= 0) throw Object.assign(new Error('Invalid message identifier.'), { status: 400 })
    try {
      const folders = await client.list()
      const trash = folders.find(item => item.specialUse === '\\Trash') || folders.find(item => /^(trash|deleted items|deleted messages|koš)$/i.test(item.path || item.name || ''))
      if (!trash) throw Object.assign(new Error('Trash folder was not found.'), { status: 409 })
      if (folder === trash.path) throw Object.assign(new Error('Message is already in Trash.'), { status: 409 })
      const lock = await client.getMailboxLock(folder)
      try {
        const moved = await client.messageMove(uid, trash.path, { uid: true })
        if (!moved) throw Object.assign(new Error('Message was not found in the selected folder.'), { status: 404 })
      } finally { lock.release() }
      deletedMessageTombstones.set(`${account.id}:${folder}:${uid}`, Date.now() + 10 * 60 * 1000)
      messageCache.delete(`${account.id}:${folder}:${uid}`)
      await admin.from('mail_message_index').delete().eq('account_id', account.id).eq('folder_path', folder).eq('uid', uid)
      return send(req, res, 200, { ok: true, moved_to: trash.path })
    } finally { await client.logout().catch(() => {}) }
  }
  if (req.method === 'POST' && url.pathname === '/send') {
    const input = await body(req), authHeader = String(req.headers.authorization || '')
    const attachments = Array.isArray(input.attachments) ? input.attachments.map(a => ({ filename: String(a.filename || 'priloha'), content: Buffer.from(String(a.content || ''), 'base64'), contentType: a.content_type || undefined })) : []
    const edgeResponse = await fetch(`${SUPABASE_URL}/functions/v1/send-mail-client`, { method: 'POST', headers: { Authorization: authHeader, 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
    const edgeResult = await edgeResponse.json().catch(() => ({}))
    if (!edgeResponse.ok) throw Object.assign(new Error(edgeResult.error || edgeResult.detail?.message || 'Resend rejected the message.'), { status: edgeResponse.status })
    let sentCopySaved = false
    try {
      const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' })
      const raw = await composer.sendMail({ from: { name: account.display_name || employee.name || '', address: account.email_address }, to: input.to, cc: input.cc || undefined, bcc: input.bcc || undefined, subject: String(input.subject || ''), text: String(input.text || ''), html: String(input.html || ''), attachments, inReplyTo: input.in_reply_to || undefined, references: input.references || undefined })
      const client = await imapClient(account)
      try {
        const folders = await client.list(), sentFolder = folders.find(item => item.specialUse === '\\Sent') || folders.find(item => /^(sent|sent messages|odeslan[ée])$/i.test(item.path || item.name || ''))
        if (sentFolder) { await client.append(sentFolder.path, raw.message, ['\\Seen'], new Date()); sentCopySaved = true }
        const replyUid = Number(input.reply_uid || 0)
        if (replyUid > 0) {
          const replyFolder = folderName(input.reply_folder || 'INBOX')
          const lock = await client.getMailboxLock(replyFolder)
          try { await client.messageFlagsAdd(replyUid, ['\\Answered', '\\Seen'], { uid: true }) } finally { lock.release() }
          await admin.from('mail_message_index').update({ is_answered: true, is_read: true, synced_at: new Date().toISOString() }).eq('account_id', account.id).eq('folder_path', replyFolder).eq('uid', replyUid)
        }
      } finally { await client.logout().catch(() => {}) }
    } catch (error) { console.warn('Message sent, but the IMAP Sent copy could not be saved:', error.message) }
    return send(req, res, 200, { ok: true, message_id: edgeResult.provider_id, from: edgeResult.from, sent_copy_saved: sentCopySaved })
  }
  return send(req, res, 404, { error: 'Not found.' })
}

http.createServer((req, res) => route(req, res).catch(error => {
  console.error(error)
  send(req, res, Number(error.status || 500), { error: error.message || 'Mail service error.' })
})).listen(PORT, () => {
  console.log(`OLVEND mail service listening on ${PORT}`)
  setTimeout(() => triggerFinanceSync('startup'), 15000).unref()
  setTimeout(() => triggerFinanceProcessing(), 30000).unref()
  setInterval(() => triggerFinanceSync('timer'), FINANCE_SYNC_INTERVAL_MS).unref()
  setInterval(() => triggerFinanceProcessing(), FINANCE_PROCESS_INTERVAL_MS).unref()
  if (regzecAutomationMode !== 'off') {
    setTimeout(triggerRegzecAutomation, 15000).unref()
    setInterval(triggerRegzecAutomation, 120000).unref()
  }
})
