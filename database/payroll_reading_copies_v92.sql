begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('payroll-reading-copies', 'payroll-reading-copies', false, 15728640, array['application/pdf'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Payroll reading copies use authorized links" on storage.objects;
create policy "Payroll reading copies use authorized links"
on storage.objects as restrictive for all to anon, authenticated
using (bucket_id <> 'payroll-reading-copies')
with check (bucket_id <> 'payroll-reading-copies');

create or replace view public.payroll_reading_copy_files
with (security_invoker = true) as
select name as storage_path
from storage.objects
where bucket_id = 'payroll-reading-copies';

revoke all on public.payroll_reading_copy_files from public, anon, authenticated;
grant select on public.payroll_reading_copy_files to service_role;

commit;
