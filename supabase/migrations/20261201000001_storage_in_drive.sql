-- Every file uploaded anywhere in Flow goes to the shared drive's Telegram
-- storage instead of Supabase Storage: chat, project tasks, the old work
-- module, profile photos and FlowPay company logos.
--
-- These files are NOT drive items. Nobody browses them in Drive: who can read
-- one is decided by where it was posted (channel, project, ...), so private
-- channels and DMs stay private, admins included.
--
-- The tables that already point at files keep doing so. A path that ends in
-- "/drive/<id>" is a file stored here; any other path is an older file still
-- in Supabase Storage.

-- Later migrations replaced parts of this one. Running it on top of them would undo them.
DO $superseded$ DECLARE unlimited boolean := false; BEGIN
  IF to_regprocedure('private.drive_attachment_limit(text)') IS NOT NULL THEN
    EXECUTE $q$SELECT private.drive_attachment_limit('chat') IS NULL$q$ INTO unlimited;
  END IF;
  IF unlimited THEN
    RAISE EXCEPTION 'File storage is already newer than this migration (20261202000001 is applied). Nothing was changed.';
  END IF;
END $superseded$;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS private.stored_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('chat', 'task', 'work_chat', 'work_task', 'avatar', 'logo')),
  -- channel, project, work room, work task, or (avatar, logo) the uploader
  scope_id uuid NOT NULL,
  owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  name text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  mime_type text,
  message_id bigint NOT NULL UNIQUE,
  wrapped_key text NOT NULL,
  -- The row that uses the file. Until then it is an abandoned upload.
  link_id uuid,
  linked_at timestamptz,
  deleted_at timestamptz,
  -- "bucket/path" of the Supabase original, for files moved by drive:move-storage.
  source text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_stored_files_link ON private.stored_files (link_id);
CREATE INDEX IF NOT EXISTS idx_stored_files_purge ON private.stored_files (created_at) WHERE deleted_at IS NOT NULL OR linked_at IS NULL;
ALTER TABLE private.stored_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.stored_files FROM PUBLIC, anon, authenticated;

ALTER TABLE private.drive_uploads ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'drive';
ALTER TABLE private.drive_uploads ADD COLUMN IF NOT EXISTS scope_id uuid;
ALTER TABLE private.drive_uploads ALTER COLUMN drive_id DROP NOT NULL;
ALTER TABLE private.drive_uploads DROP CONSTRAINT IF EXISTS drive_uploads_target;
ALTER TABLE private.drive_uploads ADD CONSTRAINT drive_uploads_target CHECK (
  (kind = 'drive' AND drive_id IS NOT NULL AND scope_id IS NULL)
  OR (kind <> 'drive' AND drive_id IS NULL AND scope_id IS NOT NULL)
);

-- ---------------------------------------------------------------------
-- Access: the same rules the old storage buckets had, with the user given
-- explicitly because the Express server calls these.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.drive_user_active(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = _user_id AND p.status = 'active')
$$;

CREATE OR REPLACE FUNCTION private.drive_work_member(_team_id uuid, _user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.has_role(_user_id, 'admin')
    OR EXISTS (SELECT 1 FROM public.work_team_members m WHERE m.team_id = _team_id AND m.user_id = _user_id)
$$;

CREATE OR REPLACE FUNCTION private.drive_can_attach(_kind text, _scope_id uuid, _user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(private.drive_user_active(_user_id) AND CASE _kind
    WHEN 'chat' THEN public.can_post_in_channel(_scope_id, _user_id)
    WHEN 'task' THEN EXISTS (SELECT 1 FROM public.projects p WHERE p.id = _scope_id) AND (
      public.has_role(_user_id, 'admin')
      OR EXISTS (SELECT 1 FROM public.project_members m
                 WHERE m.project_id = _scope_id AND m.user_id = _user_id AND m.role IN ('lead', 'member')))
    WHEN 'work_chat' THEN EXISTS (SELECT 1 FROM public.work_chat_rooms r
      WHERE r.id = _scope_id AND private.drive_work_member(r.team_id, _user_id))
    WHEN 'work_task' THEN EXISTS (SELECT 1 FROM public.work_tasks_v2 t JOIN public.work_projects p ON p.id = t.project_id
      WHERE t.id = _scope_id AND private.drive_work_member(p.team_id, _user_id))
    WHEN 'avatar' THEN _scope_id = _user_id
    WHEN 'logo' THEN _scope_id = _user_id AND public.has_role(_user_id, 'admin')
    ELSE false END, false)
$$;

CREATE OR REPLACE FUNCTION private.drive_can_read_stored(_file private.stored_files, _user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    private.drive_user_active(_user_id)
    AND (_file).deleted_at IS NULL
    AND ((_file).linked_at IS NOT NULL OR (_file).owner_id = _user_id)
    AND CASE (_file).kind
      WHEN 'chat' THEN public.can_read_channel((_file).scope_id, _user_id)
      WHEN 'task' THEN public.has_role(_user_id, 'admin')
        OR EXISTS (SELECT 1 FROM public.project_members m WHERE m.project_id = (_file).scope_id AND m.user_id = _user_id)
      -- As decided in the RBAC audit: old work files are for the uploader and admins.
      WHEN 'work_chat' THEN (_file).owner_id = _user_id OR public.has_role(_user_id, 'admin')
      WHEN 'work_task' THEN (_file).owner_id = _user_id OR public.has_role(_user_id, 'admin')
      ELSE true END, false)
$$;

-- Largest file per kind. Same limits as the old buckets.
CREATE OR REPLACE FUNCTION private.drive_attachment_limit(_kind text)
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE _kind WHEN 'chat' THEN 26214400 WHEN 'task' THEN 26214400
    WHEN 'work_chat' THEN 10485760 WHEN 'work_task' THEN 10485760 ELSE 5242880 END::bigint
$$;

-- ---------------------------------------------------------------------
-- Uploads: the drive's functions, now for attachments too
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.drive_server_start_attachment(
  _user_id uuid, _id uuid, _kind text, _scope_id uuid, _name text, _size bigint, _mime text,
  _chunk_bytes integer, _telegram_file_id text, _random_id text, _wrapped_key text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE m text := lower(btrim(split_part(COALESCE(_mime, ''), ';', 1)));
BEGIN
  IF NOT private.drive_can_attach(_kind, _scope_id, _user_id) THEN
    RAISE EXCEPTION 'You can''t attach files here' USING ERRCODE = '42501';
  END IF;
  IF _size > private.drive_attachment_limit(_kind) THEN
    RAISE EXCEPTION 'Files here can be at most % MB', private.drive_attachment_limit(_kind) / 1048576 USING ERRCODE = '22023';
  END IF;
  IF (_kind = 'avatar' AND m NOT IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif'))
    OR (_kind = 'logo' AND m NOT IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml')) THEN
    RAISE EXCEPTION 'Choose a PNG, JPEG, WebP or GIF image' USING ERRCODE = '22023';
  END IF;
  INSERT INTO private.drive_uploads (id, user_id, kind, scope_id, name, size_bytes, mime_type, chunk_bytes, telegram_file_id, random_id, wrapped_key)
  VALUES (_id, _user_id, _kind, _scope_id, private.drive_clean_name(_name), _size, left(_mime, 255), _chunk_bytes, _telegram_file_id, _random_id, _wrapped_key);
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_server_get_upload(_user_id uuid, _id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT to_jsonb(u) FROM private.drive_uploads u
  WHERE u.id = _id AND u.user_id = _user_id
    AND CASE WHEN u.kind = 'drive' THEN private.drive_role_for(u.drive_id, _user_id) IN ('editor', 'manager')
             ELSE private.drive_can_attach(u.kind, u.scope_id, _user_id) END
$$;

CREATE OR REPLACE FUNCTION public.drive_server_finish_upload(_user_id uuid, _id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE u private.drive_uploads; target uuid; new_id uuid;
BEGIN
  SELECT * INTO u FROM private.drive_uploads WHERE id = _id AND user_id = _user_id FOR UPDATE;
  IF u.id IS NULL THEN RAISE EXCEPTION 'Upload not found' USING ERRCODE = 'P0002'; END IF;
  IF u.file_id IS NOT NULL THEN RETURN u.file_id; END IF;
  IF u.message_id IS NULL THEN RAISE EXCEPTION 'Upload is not complete' USING ERRCODE = '22023'; END IF;

  IF u.kind <> 'drive' THEN
    IF NOT private.drive_can_attach(u.kind, u.scope_id, _user_id) THEN
      RAISE EXCEPTION 'You can''t attach files here' USING ERRCODE = '42501';
    END IF;
    INSERT INTO private.stored_files (kind, scope_id, owner_id, name, size_bytes, mime_type, message_id, wrapped_key)
    VALUES (u.kind, u.scope_id, _user_id, u.name, u.size_bytes, u.mime_type, u.message_id, u.wrapped_key) RETURNING id INTO new_id;
    UPDATE private.drive_uploads SET file_id = new_id, updated_at = now() WHERE id = _id;
    RETURN new_id;
  END IF;

  IF COALESCE(private.drive_role_for(u.drive_id, _user_id), '') NOT IN ('editor', 'manager') THEN
    RAISE EXCEPTION 'You can''t upload to this drive' USING ERRCODE = '42501';
  END IF;
  -- The folder may have been trashed during a long upload: keep the file, at the top level.
  SELECT f.id INTO target FROM public.drive_folders f
   WHERE f.id = u.folder_id AND f.drive_id = u.drive_id AND f.deleted_at IS NULL FOR SHARE;
  INSERT INTO public.drive_files (drive_id, folder_id, name, size_bytes, mime_type, uploaded_by)
  VALUES (u.drive_id, target, u.name, u.size_bytes, u.mime_type, _user_id) RETURNING id INTO new_id;
  INSERT INTO private.drive_file_locations (file_id, peer, message_id, wrapped_key)
  VALUES (new_id, 'channel', u.message_id, u.wrapped_key);
  UPDATE private.drive_uploads SET file_id = new_id, updated_at = now() WHERE id = _id;
  PERFORM private.drive_log(u.drive_id, _user_id, 'uploaded', new_id, u.name);
  RETURN new_id;
END;
$$;

-- ---------------------------------------------------------------------
-- Reading
-- ---------------------------------------------------------------------
-- Which of these files may this person open (for a whole page of messages at once).
CREATE OR REPLACE FUNCTION public.drive_server_list_attachments(_user_id uuid, _ids uuid[])
RETURNS TABLE (id uuid, name text, mime_type text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT f.id, f.name, f.mime_type FROM private.stored_files f
  WHERE f.id = ANY (_ids[1:200]) AND private.drive_can_read_stored(f, _user_id)
$$;

CREATE OR REPLACE FUNCTION public.drive_server_open_attachment(_user_id uuid, _id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('id', f.id, 'name', f.name, 'size_bytes', f.size_bytes, 'mime_type', f.mime_type,
    'peer', 'channel', 'message_id', f.message_id, 'wrapped_key', f.wrapped_key)
  FROM private.stored_files f WHERE f.id = _id AND private.drive_can_read_stored(f, _user_id)
$$;

-- Profile photos and company logos are public images, as they were before.
CREATE OR REPLACE FUNCTION public.drive_server_open_public(_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('id', f.id, 'name', f.name, 'size_bytes', f.size_bytes, 'mime_type', f.mime_type,
    'peer', 'channel', 'message_id', f.message_id, 'wrapped_key', f.wrapped_key)
  FROM private.stored_files f WHERE f.id = _id AND f.kind IN ('avatar', 'logo') AND f.deleted_at IS NULL
$$;

-- ---------------------------------------------------------------------
-- Linking files to the rows that use them, and letting go of them again
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.drive_path_file(_path text)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT substring(_path FROM '/drive/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$')::uuid
$$;
CREATE OR REPLACE FUNCTION private.drive_url_file(_url text)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT substring(_url FROM '/api/drive/public/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$')::uuid
$$;

-- A file can be used once, by its uploader, in the place it was uploaded for.
CREATE OR REPLACE FUNCTION private.drive_link_file(_file_id uuid, _kind text, _scope_id uuid, _owner uuid, _link_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE private.stored_files SET link_id = _link_id, linked_at = COALESCE(linked_at, now())
   WHERE id = _file_id AND kind = _kind AND scope_id = _scope_id AND deleted_at IS NULL
     AND (link_id IS NULL OR link_id = _link_id)
     AND (owner_id = _owner OR auth.uid() IS NULL);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The attached file is not available here' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.drive_release_link(_link_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE private.stored_files SET deleted_at = now() WHERE link_id = _link_id AND deleted_at IS NULL
$$;

CREATE OR REPLACE FUNCTION private.drive_link_attachment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r jsonb; f uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM private.drive_release_link(OLD.id);
    RETURN NULL;
  END IF;
  r := to_jsonb(NEW);
  f := private.drive_path_file(COALESCE(r ->> 'storage_path', r ->> 'path'));
  IF f IS NOT NULL THEN
    CASE TG_TABLE_NAME
      WHEN 'message_attachments' THEN
        PERFORM private.drive_link_file(f, 'chat', (r ->> 'channel_id')::uuid, (r ->> 'uploader_id')::uuid, NEW.id);
      WHEN 'task_attachments' THEN
        PERFORM private.drive_link_file(f, 'task', (r ->> 'project_id')::uuid, (r ->> 'uploader_id')::uuid, NEW.id);
      WHEN 'work_task_attachments' THEN
        PERFORM private.drive_link_file(f, 'work_task', (r ->> 'task_id')::uuid, (r ->> 'user_id')::uuid, NEW.id);
    END CASE;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS drive_link_attachment ON public.message_attachments;
CREATE TRIGGER drive_link_attachment AFTER INSERT OR UPDATE OF storage_path OR DELETE ON public.message_attachments
  FOR EACH ROW EXECUTE FUNCTION private.drive_link_attachment();
DROP TRIGGER IF EXISTS drive_link_attachment ON public.task_attachments;
CREATE TRIGGER drive_link_attachment AFTER INSERT OR UPDATE OF storage_path OR DELETE ON public.task_attachments
  FOR EACH ROW EXECUTE FUNCTION private.drive_link_attachment();
DROP TRIGGER IF EXISTS drive_link_attachment ON public.work_task_attachments;
CREATE TRIGGER drive_link_attachment AFTER INSERT OR UPDATE OF path OR DELETE ON public.work_task_attachments
  FOR EACH ROW EXECUTE FUNCTION private.drive_link_attachment();

-- The old work chat keeps its attachments inside the message.
CREATE OR REPLACE FUNCTION private.drive_link_work_chat()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE item jsonb; f uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM private.drive_release_link(OLD.id);
    RETURN NULL;
  END IF;
  IF jsonb_typeof(NEW.attachments) = 'array' THEN
    FOR item IN SELECT * FROM jsonb_array_elements(NEW.attachments) LOOP
      f := private.drive_path_file(item ->> 'path');
      IF f IS NOT NULL THEN
        PERFORM private.drive_link_file(f, 'work_chat', NEW.room_id, NEW.user_id, NEW.id);
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS drive_link_work_chat ON public.work_chat_messages;
CREATE TRIGGER drive_link_work_chat AFTER INSERT OR UPDATE OF attachments OR DELETE ON public.work_chat_messages
  FOR EACH ROW EXECUTE FUNCTION private.drive_link_work_chat();

-- Deleting a chat message (a soft delete) deletes its files.
CREATE OR REPLACE FUNCTION private.drive_release_message()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM private.drive_release_link(a.id) FROM public.message_attachments a WHERE a.message_id = NEW.id;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS drive_release_message ON public.messages;
CREATE TRIGGER drive_release_message AFTER UPDATE OF deleted_at ON public.messages
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL)
  EXECUTE FUNCTION private.drive_release_message();

-- Profile photos: the new one is in use, the previous one is not. A photo only
-- counts as used by the person it was uploaded for.
CREATE OR REPLACE FUNCTION private.drive_link_avatar()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.avatar_url IS NOT DISTINCT FROM OLD.avatar_url THEN RETURN NULL; END IF;
  UPDATE private.stored_files SET link_id = NEW.id, linked_at = COALESCE(linked_at, now())
   WHERE id = private.drive_url_file(NEW.avatar_url) AND kind = 'avatar' AND scope_id = NEW.id AND deleted_at IS NULL;
  UPDATE private.stored_files SET deleted_at = now()
   WHERE id = private.drive_url_file(OLD.avatar_url) AND kind = 'avatar' AND scope_id = OLD.id AND deleted_at IS NULL;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS drive_link_avatar ON public.profiles;
CREATE TRIGGER drive_link_avatar AFTER UPDATE OF avatar_url ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.drive_link_avatar();

-- Logos are never released: sent invoices keep showing the logo they had.
CREATE OR REPLACE FUNCTION private.drive_link_logo()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE private.stored_files SET link_id = COALESCE(link_id, NEW.id), linked_at = COALESCE(linked_at, now())
   WHERE id = private.drive_url_file(NEW.logo_url) AND kind = 'logo' AND deleted_at IS NULL;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS drive_link_logo ON public.managepay_companies;
CREATE TRIGGER drive_link_logo AFTER INSERT OR UPDATE OF logo_url ON public.managepay_companies
  FOR EACH ROW EXECUTE FUNCTION private.drive_link_logo();

-- ---------------------------------------------------------------------
-- Purging: files let go of, abandoned uploads, and messages whose upload
-- was never finished. Telegram first, then the row (see purge.js).
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.drive_server_stored_purge_list(_limit integer DEFAULT 100)
RETURNS TABLE (source text, id uuid, message_id bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  (SELECT 'stored', f.id, f.message_id FROM private.stored_files f
   WHERE f.deleted_at IS NOT NULL OR (f.linked_at IS NULL AND f.created_at < now() - interval '2 days')
   ORDER BY f.created_at LIMIT LEAST(GREATEST(_limit, 1), 500))
  UNION ALL
  (SELECT 'upload', u.id, u.message_id FROM private.drive_uploads u
   WHERE u.message_id IS NOT NULL AND u.file_id IS NULL AND u.updated_at < now() - interval '2 days'
   ORDER BY u.updated_at LIMIT LEAST(GREATEST(_limit, 1), 500))
$$;

-- After this the file can no longer be linked, so it is safe to delete.
CREATE OR REPLACE FUNCTION public.drive_server_stored_purge_claim(_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE private.stored_files SET deleted_at = COALESCE(deleted_at, now())
   WHERE id = _id AND (deleted_at IS NOT NULL OR (linked_at IS NULL AND created_at < now() - interval '2 days'));
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_server_stored_purge(_source text, _id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF _source = 'stored' THEN
    DELETE FROM private.stored_files WHERE id = _id AND deleted_at IS NOT NULL;
  ELSE
    DELETE FROM private.drive_uploads WHERE id = _id AND file_id IS NULL AND updated_at < now() - interval '2 days';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- Moving existing files out of Supabase Storage (scripts/drive-move-storage.mjs)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.drive_server_import_stored(
  _kind text, _scope_id uuid, _owner uuid, _name text, _size bigint, _mime text,
  _message_id bigint, _wrapped_key text, _source text)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO private.stored_files (kind, scope_id, owner_id, name, size_bytes, mime_type, message_id, wrapped_key, source)
  VALUES (_kind, _scope_id, _owner, private.drive_clean_name(_name), _size, left(_mime, 255), _message_id, _wrapped_key, _source)
  RETURNING id
$$;

-- Moved files whose Supabase original still exists.
CREATE OR REPLACE FUNCTION public.drive_server_moved_list()
RETURNS TABLE (id uuid, source text, message_id bigint, wrapped_key text, size_bytes bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT f.id, f.source, f.message_id, f.wrapped_key, f.size_bytes FROM private.stored_files f
  WHERE f.source IS NOT NULL AND f.linked_at IS NOT NULL AND f.deleted_at IS NULL ORDER BY f.created_at
$$;

CREATE OR REPLACE FUNCTION public.drive_server_moved_done(_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE private.stored_files SET source = NULL WHERE id = _id
$$;

-- ---------------------------------------------------------------------
-- Execute privileges
-- ---------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig, n.nspname
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.prokind = 'f' AND (
      (n.nspname = 'private' AND p.proname LIKE 'drive\_%')
      OR (n.nspname = 'public' AND p.proname LIKE 'drive\_server\_%'))
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.nspname = 'public' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig); END IF;
  END LOOP;
END $$;
