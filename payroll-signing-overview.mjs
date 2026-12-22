const pendingStates = ['prepared', 'sent', 'opened']

export function isPendingSignature(request, now = Date.now()) {
  return pendingStates.includes(request.status)
    && (!request.expires_at || Date.parse(request.expires_at) > now)
}

export function payrollSigningEntries(documents, assignedSteps, employeeId, now = Date.now()) {
  const entries = new Map()
  for (const document of documents) {
    const [request] = [...(document.payroll_signing_requests || [])]
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    if (!request && document.lifecycle_state !== 'signed') continue
    const pending = isPendingSignature(request || {}, now)
    const ownLegacyStep = pending && !request.role_signing && request.employee_id === employeeId
    entries.set(document.id, {
      document, request, ownLegacyStep, roles: [],
      state: document.lifecycle_state === 'signed' ? 'completed'
        : pending ? 'waiting_signature'
          : request?.status === 'rejected' || document.lifecycle_state === 'rejected' ? 'rejected'
            : request?.status === 'cancelled' ? 'cancelled' : 'expired',
    })
  }
  for (const step of assignedSteps) {
    if (!step.document?.id) continue
    const entry = entries.get(step.document.id) || {
      document: step.document, roles: [], state: step.completed_at ? 'completed' : 'waiting_signature',
    }
    entry.roles.push(step)
    entries.set(step.document.id, entry)
  }
  return [...entries.values()].map(entry => ({
    ...entry,
    mine: entry.state === 'waiting_signature'
      && (entry.ownLegacyStep || entry.roles.some(step => isPendingSignature(step, now))),
    sortDate: entry.document.signed_at || entry.request?.created_at || entry.roles[0]?.completed_at || entry.roles[0]?.created_at || entry.document.created_at,
  }))
}

export function signingHistoryMatches(entry, query) {
  const normalize = value => String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('cs-CZ')
  const haystack = normalize(`${entry.title} ${entry.note}`)
  return normalize(query).trim().split(/\s+/).every(word => haystack.includes(word))
}
