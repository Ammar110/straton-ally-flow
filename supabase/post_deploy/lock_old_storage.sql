-- Run by hand AFTER the new version is live and an upload in chat has worked.
-- From then on nothing can be added to the old Supabase Storage buckets, so
-- they can only shrink. Reading existing files keeps working.
--
-- Not a migration on purpose: running it before the new version is live would
-- break uploads for everyone still on the old one.
--
-- To undo:
--   DROP POLICY flow_old_buckets_no_insert ON storage.objects;
--   DROP POLICY flow_old_buckets_no_update ON storage.objects;

DROP POLICY IF EXISTS flow_old_buckets_no_insert ON storage.objects;
CREATE POLICY flow_old_buckets_no_insert ON storage.objects
  AS RESTRICTIVE FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id NOT IN (
    'chat-files', 'project-files', 'work-chat-attachments', 'work-task-attachments', 'avatars', 'managepay-company-logos'));

DROP POLICY IF EXISTS flow_old_buckets_no_update ON storage.objects;
CREATE POLICY flow_old_buckets_no_update ON storage.objects
  AS RESTRICTIVE FOR UPDATE TO anon, authenticated
  USING (bucket_id NOT IN (
    'chat-files', 'project-files', 'work-chat-attachments', 'work-task-attachments', 'avatars', 'managepay-company-logos'))
  WITH CHECK (bucket_id NOT IN (
    'chat-files', 'project-files', 'work-chat-attachments', 'work-task-attachments', 'avatars', 'managepay-company-logos'));

-- What is still in Supabase Storage, per bucket.
SELECT bucket_id, count(*) AS files, pg_size_pretty(sum((metadata ->> 'size')::bigint)) AS size
FROM storage.objects GROUP BY bucket_id ORDER BY bucket_id;
