-- Uploaded files are staged before the message row is created. Let an uploader
-- remove only their own unattached staged files if a later step fails.
CREATE INDEX IF NOT EXISTS message_attachments_storage_path_idx ON public.message_attachments (storage_path);

DROP POLICY IF EXISTS chat_files_delete_own_unattached ON storage.objects;
CREATE POLICY chat_files_delete_own_unattached ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'chat-files'
    AND split_part(name, '/', 2) = (SELECT auth.uid())::text
    AND public.can_read_channel(public.chat_path_channel(name))
    AND NOT EXISTS (
      SELECT 1 FROM public.message_attachments a
      WHERE a.storage_path = storage.objects.name
    )
  );
