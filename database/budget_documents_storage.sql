begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('budget-private', 'budget-private', false, 5242880, array['application/pdf'])
on conflict (id) do nothing;

drop policy if exists budget_documents_manager_read on storage.objects;
create policy budget_documents_manager_read
on storage.objects for select to authenticated
using (bucket_id = 'budget-private' and public.has_manager_access());

commit;
