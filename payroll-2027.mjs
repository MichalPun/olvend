export * from './backend/supabase/functions/_shared/payroll/payroll-2027.mjs'

export function employeesForPayrollMonth(employees, activeContracts, from, to) {
  const withRecordedRelationship = new Set(activeContracts
    .filter(contract => contract.valid_from && (contract.signed_on || contract.record_state === 'locked'))
    .map(contract => contract.employee_id))
  return employees.filter(employee => withRecordedRelationship.has(employee.id) || (
    (employee.active || (employee.employment_end_date && employee.employment_end_date >= from)) &&
    (!employee.employment_start_date || employee.employment_start_date <= to) &&
    (!employee.employment_end_date || employee.employment_end_date >= from)
  ))
}
