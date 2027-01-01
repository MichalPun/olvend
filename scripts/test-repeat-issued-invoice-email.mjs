import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { toDataURL } from '../vendor/qrcode/qrcode-1.5.3.browser.mjs'

const page = readFileSync(new URL('../issued-invoices.html', import.meta.url), 'utf8')
function section(start, end) {
  const beginning = page.indexOf(start)
  const finish = page.indexOf(end, beginning + 1)
  assert.ok(beginning >= 0 && finish > beginning)
  return page.slice(beginning, finish)
}

function field(value = '') {
  return { value, disabled: false, classList: new Set(), focus() {} }
}
function classList() {
  const entries = new Set()
  return { add: entry => entries.add(entry), remove: entry => entries.delete(entry), contains: entry => entries.has(entry) }
}

function createCanvas() {
  let pixels
  return {
    style: {},
    getContext: () => ({
      createImageData: (width,height) => ({data:new Uint8ClampedArray(width * height * 4)}),
      clearRect() {},
      putImageData: image => { pixels = image.data },
    }),
    toDataURL: type => {
      assert.equal(type,'image/png')
      assert(pixels.some(value => value === 0) && pixels.some(value => value === 255))
      return 'data:image/png;base64,' + createHash('sha256').update(pixels).digest('base64')
    },
  }
}

test('dvě faktury připraví různé QR a odešlou se různým příjemcům bez znovunačtení stránky', async () => {
  assert.match(page, /import\('\.\/vendor\/qrcode\/qrcode-1\.5\.3\.browser\.mjs'\)/)
  const documents = [
    { id: 1, number: 'FV270001', to: 'prvni@example.invalid' },
    { id: 2, number: 'FV270002', to: 'druhy@example.invalid' },
  ]
  const requests = []
  const notes = []
  const order = []
  const emailToInput = field()
  const sendEmailBtn = field()
  const emailModalBackdrop = { classList: classList() }
  const receive = {}
  let releaseFirst
  const confirmFirst = new Promise(resolve => { releaseFirst = resolve })
  const scope = {
    documents, emailToInput, sendEmailBtn, emailModalBackdrop,
    closeEmailModalBtn: field(), cancelEmailBtn: field(), emailModalTitle: field(),
    emailPartnerEvidenceOption: { classList: classList() },
    emailPartnerEvidenceCheckbox: field(), emailPartnerEvidenceHint: field(),
    emailForm:{ reset(){ emailToInput.value = '' }, addEventListener(key,handler){receive[key]=handler} },
    setTimeout: fn => fn(), setEmailStatus() {}, setStatus() {},
    renderRows:() => order.push('render'),
    extractMeta:row => row.note || {}, documentCustomer:row => ({ email:row.to }),
    documentNumber:row => row.number, documentTitle:row => row.number,
    noteWithMeta:(_row,meta) => meta, buildInvoiceEmailHtml:row => row.number,
    functionInvokeErrorMessage:error => error.message,
    readEmailAttachments:async () => [{fileName:'podklad.pdf',contentBase64:'TEST'}],
    createInvoicePdf:async (row) => {
      const png = await toDataURL(createCanvas(), 'SPD*1.0*AM:' + row.id, {width:320})
      return { output: () => png }
    },
    supabase:{
      functions:{ invoke:async (name,{body}) => {
        assert.equal(name,'send-issued-invoice-email')
        requests.push(body)
        if (body.documentId === 1) await confirmFirst
        return { data:{provider_id:'mock-' + body.documentId} }
      }},
      from:table => ({
        update:values => ({ eq:async(key,id) => {
          assert.equal(table,'sales_documents')
          assert.equal(key,'id')
          notes.push([id,values.note.email])
          return {error:null}
        }}),
      }),
    },
  }
  const { openEmailModal, closeEmailModal } = runInNewContext(
    'let currentEmailRowId=null;\n' +
    section('    function setEmailSending(', '    function fileToEmailAttachment(') +
    section('    async function sendDocumentEmail(', '    function moneyS3VatXml(') +
    section("    emailForm.addEventListener('submit'", "    fetchCustomerAresBtn.addEventListener('click'") +
    '\n;({openEmailModal,closeEmailModal})', scope)
  const signalled = { preventDefault() {} }
  openEmailModal(documents[0])
  const first = receive.submit(signalled)
  assert.equal(sendEmailBtn.disabled,true)
  closeEmailModal()
  openEmailModal(documents[1])
  await receive.submit(signalled)
  assert.equal(emailToInput.value,documents[0].to)
  releaseFirst()
  await first
  assert.equal(emailModalBackdrop.classList.contains('show'),false)
  openEmailModal(documents[1])
  await receive.submit(signalled)
  assert.equal(sendEmailBtn.disabled,false)
  assert.equal(emailModalBackdrop.classList.contains('show'),false)
  assert.deepEqual(requests.map(body=>[body.documentId,body.to,body.fileName]),[
    [1,documents[0].to,'FV270001.pdf'],[2,documents[1].to,'FV270002.pdf'],
  ])
  assert.notEqual(requests[0].pdfBase64,requests[1].pdfBase64)
  assert.deepEqual(notes.map(([id,note]) => [id,note.status,note.providerId]),[[1,'sent','mock-1'],[2,'sent','mock-2']])
  assert.deepEqual(order,['render','render'])
})

test('selhané načtení knihovny PDF neblokuje další pokus', async () => {
  const window = {}
  const appended = []
  class TestPdf {}
  const document = {
    createElement:type => {
      assert.equal(type,'script')
      return { remove() { this.removed = true } }
    },
    head:{appendChild:script => {
      appended.push(script)
      queueMicrotask(() => {
        if (appended.length === 1) return script.onerror()
        window.jspdf = {jsPDF:TestPdf}
        script.onload()
      })
    }},
  }
  const load = runInNewContext('let jsPdfLoadPromise=null;'+
    section('    async function loadJsPdf(', '    async function qrPaymentDataUrl(')+'loadJsPdf',
    {window,document,JSPDF_URL:'https://example.invalid/jspdf',clearTimeout,setTimeout})
  await assert.rejects(load(), /načíst knihovnu pro PDF/)
  assert.equal(appended[0].removed,true)
  assert.equal(await load(), TestPdf)
  assert.equal(await load(), TestPdf)
  assert.equal(appended.length,2)
})
