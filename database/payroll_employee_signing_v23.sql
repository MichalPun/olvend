-- OLVEND employee document signing v23
-- Employees can read only their own signing requests and documents.

begin;

drop policy if exists "Employees read own payroll documents" on public.payroll_employee_documents;
create policy "Employees read own payroll documents"
on public.payroll_employee_documents for select to authenticated
using (
  exists (
    select 1 from public.employees employee
    where employee.id = payroll_employee_documents.employee_id
      and employee.auth_user_id = auth.uid()
      and employee.active is not false
  )
);

drop policy if exists "Employees read own signing requests" on public.payroll_signing_requests;
create policy "Employees read own signing requests"
on public.payroll_signing_requests for select to authenticated
using (
  exists (
    select 1 from public.employees employee
    where employee.id = payroll_signing_requests.employee_id
      and employee.auth_user_id = auth.uid()
      and employee.active is not false
  )
);

drop policy if exists "Employees read own payroll document files" on storage.objects;
create policy "Employees read own payroll document files"
on storage.objects for select to authenticated
using (
  bucket_id = 'payroll-employee-documents'
  and exists (
    select 1
    from public.payroll_employee_documents document
    join public.employees employee on employee.id = document.employee_id
    where document.storage_path = storage.objects.name
      and employee.auth_user_id = auth.uid()
      and employee.active is not false
  )
);

commit;
