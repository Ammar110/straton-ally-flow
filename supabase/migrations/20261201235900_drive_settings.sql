-- The shared drive's Telegram connection, set up by an admin with the form at
-- Drive, Storage connection, instead of with environment variables.
--
-- One row. The API hash, session and proxy are sealed by the Flow server with
-- a key made from its Supabase secret key, so a copy of this table is not
-- enough to use the Telegram account. The file key is not sealed: replacing
-- the Supabase key must never make files unreadable, and the file key is of no
-- use without the Telegram account that holds the files.
CREATE TABLE IF NOT EXISTS private.drive_settings (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  sealed text NOT NULL,
  account_id text NOT NULL,
  account_name text NOT NULL,
  channel_id text NOT NULL,
  channel_access_hash text NOT NULL,
  file_key text NOT NULL CHECK (file_key ~ '^[0-9a-f]{64}$'),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.drive_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.drive_settings FROM PUBLIC, anon, authenticated;

-- Anything that depends on the current Telegram account and file key, unfinished uploads included.
CREATE OR REPLACE FUNCTION private.drive_has_files()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM private.drive_file_locations)
      OR EXISTS (SELECT 1 FROM private.stored_files)
      OR EXISTS (SELECT 1 FROM private.drive_uploads)
$$;

CREATE OR REPLACE FUNCTION public.drive_server_is_admin(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(private.drive_user_active(_user_id) AND public.has_role(_user_id, 'admin'), false)
$$;

CREATE OR REPLACE FUNCTION public.drive_server_get_settings()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'has_files', private.drive_has_files(),
    'saved', (SELECT to_jsonb(s) - 'only_row' - 'updated_by' FROM private.drive_settings s))
$$;

-- The file key never changes once set. The account and channel can only change while nothing is stored.
CREATE OR REPLACE FUNCTION public.drive_server_save_settings(
  _user_id uuid, _sealed text, _account_id text, _account_name text,
  _channel_id text, _channel_access_hash text, _file_key text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s private.drive_settings%ROWTYPE;
BEGIN
  IF NOT public.drive_server_is_admin(_user_id) THEN
    RAISE EXCEPTION 'Only admins can change the storage connection.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO s FROM private.drive_settings FOR UPDATE;
  IF FOUND AND s.file_key <> _file_key THEN
    RAISE EXCEPTION 'The file key cannot be changed.' USING ERRCODE = '22023';
  END IF;
  IF s.account_id IS NOT NULL AND private.drive_has_files()
    AND (s.account_id <> _account_id OR s.channel_id <> _channel_id) THEN
    RAISE EXCEPTION 'Files are already stored in another Telegram account. Sign in with that account.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO private.drive_settings (sealed, account_id, account_name, channel_id, channel_access_hash, file_key, updated_by)
  VALUES (_sealed, _account_id, _account_name, _channel_id, _channel_access_hash, _file_key, _user_id)
  ON CONFLICT (only_row) DO UPDATE SET sealed = EXCLUDED.sealed, account_id = EXCLUDED.account_id,
    account_name = EXCLUDED.account_name, channel_id = EXCLUDED.channel_id,
    channel_access_hash = EXCLUDED.channel_access_hash, updated_by = EXCLUDED.updated_by, updated_at = now();
END $$;

REVOKE EXECUTE ON FUNCTION private.drive_has_files() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.drive_server_is_admin(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.drive_server_get_settings() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.drive_server_save_settings(uuid, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.drive_server_is_admin(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.drive_server_get_settings() TO service_role;
GRANT EXECUTE ON FUNCTION public.drive_server_save_settings(uuid, text, text, text, text, text, text) TO service_role;
NOTIFY pgrst, 'reload schema';
