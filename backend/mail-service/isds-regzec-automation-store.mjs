const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

const error = (message, status = 400) => Object.assign(new Error(message), { status })

export function createRegzecAutomationStore(db, unwrap) {
  const jobs = () => db.from('payroll_regzec_automation')
  const drafts = () => db.from('payroll_cssz_registration_drafts')
  const contracts = () => db.from('payroll_employment_contracts')
  const people = () => db.from('employees')
  const matches = (query, job) => query.eq('contract_id', job.contract_id).eq('action', job.action)
  return {
    async list() {
      return unwrap(await jobs().select('contract_id,action,state,note,checked_at,protocol_message_id')
        .order('verified_at', { ascending: false }).limit(100))
    },
    async verify(input, actor, mode) {
      const { contractId, filingAction, updatedAt } = input || {}
      if (!uuid.test(contractId || '') || !['start','end'].includes(filingAction) ||
          typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt)) || input.confirmed !== true) {
        throw error('Nejdřív uložte a ověřte konkrétní podklady k podání.')
      }
      const key = { contract_id: contractId, action: filingAction }
      const draft = unwrap(await matches(drafts().select('updated_at,fields'), key).maybeSingle())
      if (!draft || draft.updated_at !== updatedAt) throw error('Podklady se změnily. Obnovte jejich kontrolu.', 409)
      const current = unwrap(await matches(jobs().select('verified_at,submission_id'), key).maybeSingle())
      if (current?.submission_id) throw error('Nejdřív ověřte výsledek dřívějšího podání.', 409)
      const alreadySent = unwrap(await db.from('isds_outbox_submissions').select('id')
        .eq('filing_key', contractId + ':' + filingAction).limit(1))
      if (alreadySent.length) throw error('K tomuto úvazku už existuje pokus o odeslání.', 409)
      const row = { ...key, draft_updated_at: updatedAt, verified_fields: draft.fields, verified_by: actor, verified_at: new Date().toISOString(),
        state: 'queued', note: 'Čeká na automatickou kontrolu.', checked_at: null, allow_send: mode === 'live' }
      const write = current
        ? matches(jobs().update(row), key).eq('verified_at', current.verified_at).is('submission_id', null)
        : jobs().insert(row)
      const result = unwrap(await write.select('contract_id,action,state,note').maybeSingle())
      if (!result) throw error('Stav fronty se změnil. Obnovte stránku.', 409)
      return result
    },
    async cancel(input) {
      const { contractId, filingAction } = input || {}
      if (!uuid.test(contractId || '') || !['start','end'].includes(filingAction)) throw error('Vyberte podání.')
      const key = { contract_id: contractId, action: filingAction }
      const result = unwrap(await matches(jobs().update({ state: 'attention', note: 'Automatické podání bylo pozastaveno.' }), key)
        .is('submission_id', null).select('contract_id').maybeSingle())
      if (!result) throw error('Podání už mohlo odejít. Zkontrolujte evidenci ISDS.', 409)
      return result
    },
    async pending() {
      return unwrap(await jobs().select('*').in('state', ['queued','waiting','ready'])
        .order('checked_at', { ascending: true, nullsFirst: true }).order('verified_at').limit(50))
    },
    async load(job) {
      const [relation, snapshot, verifier, attempts] = await Promise.all([
        contracts().select('*').eq('id', job.contract_id).maybeSingle(),
        matches(drafts().select('fields,updated_at'), job).maybeSingle(),
        people().select('active,role').eq('id', job.verified_by).maybeSingle(),
        db.from('isds_outbox_submissions').select('state').eq('filing_key', job.contract_id + ':' + job.action),
      ])
      const contract = unwrap(relation)
      const draft = unwrap(snapshot)
      const actor = unwrap(verifier)
      const outbox = unwrap(attempts)
      const base = { job, draft, contract, verifierActive: actor?.active === true && actor.role?.toLowerCase() === 'admin', outbox }
      if (!contract) return base
      const [person, card, signed, relations] = await Promise.all([
        people().select('name,surname').eq('id', contract.employee_id).maybeSingle(),
        db.from('payroll_employee_profiles').select('*').eq('employee_id', contract.employee_id).maybeSingle(),
        db.from('payroll_employee_documents').select('document_type,effective_from,effective_to,lifecycle_state,signed_at,title')
          .eq('contract_id', contract.id).eq('lifecycle_state', 'signed'),
        contracts().select('id,employee_id,employment_kind,current_version,record_state,signed_on,contract_term,valid_from,valid_to,version_group_id')
          .eq('employee_id', contract.employee_id).order('id'),
      ])
      const relatedContracts = unwrap(relations)
      return {
        ...base, employee: unwrap(person), profile: unwrap(card), documents: unwrap(signed), relatedContracts,
        earlierVersions: Boolean(contract.version_group_id && relatedContracts.some(row =>
          row.id !== contract.id && row.version_group_id === contract.version_group_id && row.record_state === 'superseded')),
      }
    },
    async record(job, values) {
      return unwrap(await matches(jobs().update(values), job).eq('verified_at', job.verified_at)
        .in('state', ['queued','waiting','ready']).select('contract_id').maybeSingle())
    },
    async reserve(source, today, effective, intent) {
      const result = await db.rpc('reserve_automatic_regzec', {
        p_contract_id: source.job.contract_id, p_action: source.job.action,
        p_draft_at: source.draft.updated_at, p_contract_at: source.contract.updated_at, p_profile_at: source.profile.updated_at,
        p_request_id: intent.id, p_fingerprint: intent.fingerprint, p_today: today, p_event_date: effective,
      })
      return result.error?.code === '23505' ? null : unwrap(result)
    },
    async lookupSubmission(messageId) {
      const sent = unwrap(await db.from('isds_outbox_submissions').select('id')
        .eq('message_id', messageId).eq('recipient', '5ffu6xk').eq('state', 'sent')
        .not('filing_key', 'is', null).limit(1).maybeSingle())
      if (!sent) return null
      return unwrap(await jobs().select('contract_id,action,state,submission_id,protocol_message_id')
        .eq('submission_id', sent.id).maybeSingle())
    },
    async applyProtocol(job, status, messageId, identifiers) {
      return unwrap(await db.rpc('apply_automatic_regzec_protocol', {
        p_submission_id: job.submission_id, p_protocol_message_id: messageId, p_accepted: status === 'accepted',
        p_national_id: identifiers.nationalId ?? null, p_oic: identifiers.oic ?? null,
        p_employment_id: identifiers.employmentId ?? null,
      }))
    },
  }
}
