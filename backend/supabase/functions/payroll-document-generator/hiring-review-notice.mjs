import { hiringMail } from '../employee-hiring/mail.mjs'

export async function sendHiringReviewNotice(admin, contractId, agreementId, informationId, { key, from, send = fetch }) {
  const claimId = crypto.randomUUID()
  let claimed = false
  let accepted = false
  try {
    const { data: recipient, error } = await admin.rpc('employee_hiring_claim_review_notice', {
      p_contract_id: contractId,
      p_agreement_id: agreementId,
      p_information_id: informationId,
      p_claim_id: claimId,
    })
    if (error) throw error
    if (!recipient) return null
    claimed = true
    if (!key || !from) throw new Error('Review email sender unavailable')

    const mail = hiringMail('review', { ...recipient, first_name: recipient.name, last_name: recipient.surname })
    const response = await send('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'employee-hiring/review/' + contractId,
      },
      body: JSON.stringify({ from, to: [recipient.email], ...mail }),
      signal: AbortSignal.timeout(8000),
    })
    accepted = response.ok
    if (!accepted) throw new Error('Review email rejected')
    const { id } = await response.json()
    const { error: updateError } = await admin.from('employee_hiring_review_notices').update({
      provider_id: id || null, sent_at: new Date().toISOString(), lease_until: null,
    }).eq('contract_id', contractId).eq('claim_id', claimId)
    if (updateError) throw updateError
    return 'sent'
  } catch {
    // When the provider acknowledged the mail, keep the lease and stable
    // idempotency key so the next attempt can record that same message.
    if (claimed && !accepted) {
      await admin.from('employee_hiring_review_notices').update({
        lease_until: null, last_error: 'E-mail o dokumentech ke kontrole se nepodařilo odeslat.',
      }).eq('contract_id', contractId).eq('claim_id', claimId)
    }
    return 'failed'
  }
}
