import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const [v21, v22, v23, v24, v25, v26, html, js, css, generator, signingHtml, signingJs, mobile, sidebar] = await Promise.all([
  readFile(new URL('../database/payroll_employee_cards_v21.sql', import.meta.url), 'utf8'),
  readFile(new URL('../database/payroll_employee_master_v22.sql', import.meta.url), 'utf8'),
  readFile(new URL('../database/payroll_employee_signing_v23.sql', import.meta.url), 'utf8'),
  readFile(new URL('../database/payroll_electronic_signing_v24.sql', import.meta.url), 'utf8'),
  readFile(new URL('../database/payroll_mobile_onboarding_v25.sql', import.meta.url), 'utf8'),
  readFile(new URL('../database/payroll_mobile_onboarding_bank_guard_v26.sql', import.meta.url), 'utf8'),
  readFile(new URL('../payroll-cards.html', import.meta.url), 'utf8'),
  readFile(new URL('../payroll-cards.js', import.meta.url), 'utf8'),
  readFile(new URL('../payroll-cards.css', import.meta.url), 'utf8'),
  readFile(new URL('../backend/supabase/functions/payroll-document-generator/index.ts', import.meta.url), 'utf8'),
  readFile(new URL('../payroll-sign.html', import.meta.url), 'utf8'),
  readFile(new URL('../payroll-sign.js', import.meta.url), 'utf8'),
  readFile(new URL('../mobile.html', import.meta.url), 'utf8'),
  readFile(new URL('../sidebar.js', import.meta.url), 'utf8'),
])

assert.match(v21, /payroll_employee_profiles/)
assert.match(v21, /payroll_employment_contracts/)
assert.match(v21, /has_payroll_card_access\(\)/)
assert.match(v21, /JMHZ_SCHEMA_2027/)

for (const table of [
  'payroll_employee_documents', 'payroll_tax_declaration_versions', 'payroll_tax_declaration_children',
  'payroll_contract_versions', 'payroll_signing_requests', 'payroll_identity_documents',
]) assert.match(v22, new RegExp(table))
assert.match(v22, /guard_locked_payroll_record/)
assert.match(v22, /Uzamčený pracovní vztah nelze přepsat/)
assert.match(v22, /payroll_approve_contract/)
assert.match(v22, /payroll_start_contract_amendment/)
assert.match(v22, /record_state in \('draft','locked','superseded'\)/)
assert.match(v22, /lifecycle_state <> 'signed'/)
assert.match(v22, /payroll-employee-documents/)
assert.match(v23, /Employees read own signing requests/)
assert.match(v23, /Employees read own payroll document files/)
assert.match(v24, /contract_conclusion/)
assert.match(v24, /delivery_email/)
assert.match(v24, /employer_signature_evidence/)
assert.match(v25, /payroll_employee_self_service_submissions/)
assert.match(v25, /Employees read own payroll profile submissions/)
assert.match(v25, /revoke select, insert, update, delete on public\.payroll_employee_self_service_submissions/)
assert.match(v25, /payroll_get_my_profile_onboarding/)
assert.match(v25, /payroll_save_my_profile_onboarding/)
assert.match(v25, /payroll_review_employee_profile_submission/)
assert.match(v25, /payroll_list_employee_profile_submissions/)
assert.match(v25, /national_id_masked/)
assert.match(v25, /bank_account_masked/)
assert.match(v25, /status in \('draft','submitted','approved','rejected'\)/)
assert.match(v26, /v_profile\.bank_code/)
assert.match(v26, /\{"bank_code":"evidováno"\}/)
assert.match(v26, /add column if not exists updated_by uuid/)

for (const id of ['cardsBody', 'profileDialog', 'contractDialog', 'taxDialog', 'documentDialog', 'contractList', 'documentList', 'historyList']) {
  assert.match(html, new RegExp(`id="${id}"`))
}
for (const field of ['birth_date', 'national_id', 'tax_residency_code', 'health_insurer_code', 'workplace', 'valid_from', 'base_amount', 'wage_effective_from']) {
  assert.match(html, new RegExp(`name="${field}"`))
}
assert.doesNotMatch(html, /data-contract=/)
assert.match(html, /data-card-filter="attention"/)
assert.match(html, /data-card-filter="waiting"/)
assert.doesNotMatch(html.split('id="profileDialog"')[0], /<(?:input|select)\b[^>]*\bname="(?:base_amount|national_id|valid_from)"/)
assert.match(html, /Připravit Prohlášení 25 5457/)
assert.match(html, /Vytvořit dokument/)

assert.match(js, /payroll_approve_contract/)
assert.match(js, /payroll_start_contract_amendment/)
assert.match(js, /payroll-document-generator/)
assert.match(js, /record_state === 'locked'/)
assert.doesNotMatch(js, /saveContractField/)
assert.match(css, /\.workspace-dialog/)
assert.match(css, /\.record-card\.locked/)

assert.match(generator, /5457_28\.pdf/)
assert.match(generator, /MFin 25 5457/)
assert.match(generator, /generate_employment_document/)
const employmentDraftGenerator = generator.split('async function prepareEmploymentDraft(')[1]?.split('async function prepareSigningRequest(')[0] || ''
assert.match(employmentDraftGenerator, /\}, bytes, `\$\{code\}/, 'automatic drafts must upload the rendered PDF bytes')
assert.match(generator, /template_code === informationTemplate/)
assert.match(js, /payroll_review_employment_information/)

assert.match(generator, /record_state !== 'locked'/)
assert.match(generator, /file_sha256/)
assert.match(generator, /sign_document/)
assert.match(generator, /Podepsat lze pouze vlastní dokument/)
assert.match(generator, /prepare_signing_request/)
assert.match(generator, /record_manual_delivery/)
assert.match(generator, /retry_signed_delivery/)
assert.match(generator, /sendSignedCopy/)
assert.match(generator, /RESEND_API_KEY/)
assert.match(generator, /attachments/)
assert.match(generator, /delivery_status: 'sent'/)
assert.match(generator, /delivery_status: 'failed'/)
assert.match(generator, /§ 334–335 zákoníku práce/)
assert.match(generator, /soukromý e-mail/)
assert.match(signingHtml, /Dokumenty k podpisu/)
assert.match(signingJs, /payroll_signing_requests/)
assert.match(signingJs, /sign_document/)
assert.match(signingJs, /delivery_status/)
assert.match(mobile, /id="personalSigningAlert"/)
assert.match(mobile, /id="mobileSigningSheet"/)
assert.match(mobile, /loadEmployeeSigning/)
assert.match(mobile, /signEmployeeDocument/)
assert.match(mobile, /automaticky odešle konečné podepsané vyhotovení/)
assert.match(mobile, /id="payrollProfileAlert"/)
assert.match(mobile, /data-screen="payroll-profile"/)
assert.match(mobile, /profileScreens = \[[^\]]*'payroll-profile'/)
assert.match(mobile, /loadPayrollOnboarding/)
assert.match(mobile, /payroll_save_my_profile_onboarding/)
assert.match(mobile, /Citlivé hodnoty, které už evidujeme, zobrazujeme pouze maskovaně/)
assert.match(js, /retryAutomaticDelivery/)
assert.match(html, /data-panel="mobile"/)
assert.match(html, /id="mobileSubmissionFeedback"/)
assert.match(js, /payroll_list_employee_profile_submissions/)
assert.match(js, /payroll_review_employee_profile_submission/)
assert.match(js, /setMobileSubmissionFeedback/)
const peopleGroup = sidebar.slice(sidebar.indexOf('key: "management-people"'), sidebar.indexOf('key: "management-reports"'))
const reportsGroup = sidebar.slice(sidebar.indexOf('key: "management-reports"'), sidebar.indexOf('key: "management-admin"'))
assert.match(peopleGroup, /payroll-cards\.html/)
assert.doesNotMatch(reportsGroup, /payroll-cards\.html/)

console.log('Complete payroll employee master checks passed.')
