-- Chat files are stored in Telegram via Drive storage, so they follow Telegram's
-- size limit (enforced by the Express server) rather than the old 25 MB Supabase cap.
CREATE OR REPLACE FUNCTION private.drive_attachment_limit(_kind text)
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE _kind
    WHEN 'chat' THEN NULL::bigint
    WHEN 'task' THEN 26214400::bigint
    WHEN 'work_chat' THEN 10485760::bigint
    WHEN 'work_task' THEN 10485760::bigint
    ELSE 5242880::bigint
  END
$$;

CREATE OR REPLACE FUNCTION public.drive_server_start_attachment(
  _user_id uuid, _id uuid, _kind text, _scope_id uuid, _name text, _size bigint, _mime text,
  _chunk_bytes integer, _telegram_file_id text, _random_id text, _wrapped_key text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  m text := lower(btrim(split_part(COALESCE(_mime, ''), ';', 1)));
  max_bytes bigint := private.drive_attachment_limit(_kind);
BEGIN
  IF NOT private.drive_can_attach(_kind, _scope_id, _user_id) THEN
    RAISE EXCEPTION 'You can''t attach files here' USING ERRCODE = '42501';
  END IF;
  IF max_bytes IS NOT NULL AND _size > max_bytes THEN
    RAISE EXCEPTION 'Files here can be at most % MB', max_bytes / 1048576 USING ERRCODE = '22023';
  END IF;
  IF (_kind = 'avatar' AND m NOT IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif'))
    OR (_kind = 'logo' AND m NOT IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml')) THEN
    RAISE EXCEPTION 'Choose a PNG, JPEG, WebP or GIF image' USING ERRCODE = '22023';
  END IF;
  INSERT INTO private.drive_uploads (id, user_id, kind, scope_id, name, size_bytes, mime_type, chunk_bytes, telegram_file_id, random_id, wrapped_key)
  VALUES (_id, _user_id, _kind, _scope_id, private.drive_clean_name(_name), _size, left(_mime, 255), _chunk_bytes, _telegram_file_id, _random_id, _wrapped_key);
END;
$$;

REVOKE EXECUTE ON FUNCTION private.drive_attachment_limit(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.drive_server_start_attachment(uuid, uuid, text, uuid, text, bigint, text, integer, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.drive_server_start_attachment(uuid, uuid, text, uuid, text, bigint, text, integer, text, text, text) TO service_role;
NOTIFY pgrst, 'reload schema';

