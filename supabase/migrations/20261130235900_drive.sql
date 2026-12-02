-- Shared Drive. Metadata lives here; file bytes live in Telegram and only pass
-- through the Express server (server/drive).
-- Access model:
--   * One company drive plus team drives.
--   * Roles: viewer (read, download), editor (upload, folders, move, trash, share, notes),
--     manager (also members, settings, restore). Admins are managers of every drive.
--   * An explicit drive_members row always wins over drives.default_role.
--   * Deactivated accounts have no access at all.
--   * Browsers never write folders or files directly: they call the RPCs below.
--     Functions named drive_server_* are for the service role only.

-- Later migrations replaced parts of this one. Running it on top of them would undo them.
DO $superseded$ BEGIN
  IF to_regclass('private.drive_passwords') IS NOT NULL THEN
    RAISE EXCEPTION 'The shared drive is already newer than this migration (20261201235910 is applied). Nothing was changed.';
  END IF;
END $superseded$;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.drives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  description text CHECK (length(description) <= 500),
  is_company boolean NOT NULL DEFAULT false,
  default_role text NOT NULL DEFAULT 'none' CHECK (default_role IN ('none', 'viewer', 'editor')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS drives_one_company ON public.drives (is_company) WHERE is_company;

CREATE TABLE IF NOT EXISTS public.drive_members (
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'editor', 'manager')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (drive_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_drive_members_user ON public.drive_members (user_id);

-- trash_id: id of the item whose deletion put this row in the trash. A trashed
-- folder and everything inside it share one trash_id, so restore is exact.
CREATE TABLE IF NOT EXISTS public.drive_folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE RESTRICT,
  parent_id uuid,
  name text NOT NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  trash_id uuid,
  UNIQUE (id, drive_id),
  CHECK (parent_id <> id),
  -- Same-drive parent, enforced by the composite key.
  FOREIGN KEY (parent_id, drive_id) REFERENCES public.drive_folders (id, drive_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_drive_folders_drive ON public.drive_folders (drive_id, parent_id);
CREATE INDEX IF NOT EXISTS idx_drive_folders_parent ON public.drive_folders (parent_id);
CREATE INDEX IF NOT EXISTS idx_drive_folders_trash ON public.drive_folders (trash_id) WHERE trash_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.drive_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE RESTRICT,
  folder_id uuid,
  name text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  mime_type text,
  uploaded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  uploaded_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  trash_id uuid,
  FOREIGN KEY (folder_id, drive_id) REFERENCES public.drive_folders (id, drive_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_drive_files_folder ON public.drive_files (drive_id, folder_id);
CREATE INDEX IF NOT EXISTS idx_drive_files_folder_id ON public.drive_files (folder_id);
CREATE INDEX IF NOT EXISTS idx_drive_files_trash ON public.drive_files (trash_id) WHERE trash_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.drive_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES public.drive_files(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  download_count integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_drive_shares_file ON public.drive_shares (file_id);

CREATE TABLE IF NOT EXISTS public.drive_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 80),
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 4000),
  color text NOT NULL DEFAULT 'yellow' CHECK (color IN ('yellow', 'blue', 'green', 'pink', 'violet')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_drive_notes_drive ON public.drive_notes (drive_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.drive_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  kind text NOT NULL,
  item_id uuid,
  item_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_drive_activity_drive ON public.drive_activity (drive_id, created_at DESC);

-- Where the bytes are. In the private schema: not reachable from the browser.
CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS private.drive_file_locations (
  file_id uuid PRIMARY KEY REFERENCES public.drive_files(id) ON DELETE RESTRICT,
  peer text NOT NULL CHECK (peer IN ('channel', 'self')),
  message_id bigint NOT NULL,
  wrapped_key text,               -- NULL for imported, unencrypted files
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (peer, message_id)
);

CREATE TABLE IF NOT EXISTS private.drive_uploads (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE CASCADE,
  folder_id uuid,
  name text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  mime_type text,
  chunk_bytes integer NOT NULL,
  telegram_file_id text NOT NULL,
  random_id text NOT NULL,
  wrapped_key text NOT NULL,
  next_chunk integer NOT NULL DEFAULT 0,
  message_id bigint,
  file_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- Access helpers
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.drive_role_for(_drive_id uuid, _user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = _user_id AND p.status = 'active') THEN NULL
    WHEN public.has_role(_user_id, 'admin') THEN 'manager'
    ELSE COALESCE(
      (SELECT m.role FROM public.drive_members m WHERE m.drive_id = d.id AND m.user_id = _user_id),
      CASE WHEN d.default_role <> 'none'
             AND EXISTS (SELECT 1 FROM public.employees e WHERE e.user_id = _user_id)
           THEN d.default_role END)
  END
  FROM public.drives d WHERE d.id = _drive_id
$$;

CREATE OR REPLACE FUNCTION public.drive_role(_drive_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT private.drive_role_for(_drive_id, auth.uid())
$$;

CREATE OR REPLACE FUNCTION public.can_view_drive(_drive_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(private.drive_role_for(_drive_id, auth.uid()) IS NOT NULL, false)
$$;

CREATE OR REPLACE FUNCTION public.can_edit_drive(_drive_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(private.drive_role_for(_drive_id, auth.uid()) IN ('editor', 'manager'), false)
$$;

CREATE OR REPLACE FUNCTION public.can_manage_drive(_drive_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(private.drive_role_for(_drive_id, auth.uid()) = 'manager', false)
$$;

CREATE OR REPLACE FUNCTION public.can_edit_drive_file(_file_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT public.can_edit_drive(f.drive_id) FROM public.drive_files f WHERE f.id = _file_id), false)
$$;

-- File and folder names: trimmed, 1-255 characters, no slashes or control characters.
CREATE OR REPLACE FUNCTION private.drive_clean_name(_name text)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE n text := btrim(COALESCE(_name, ''));
BEGIN
  IF length(n) < 1 OR length(n) > 255 OR n ~ '[/\\[:cntrl:]]' OR n IN ('.', '..') THEN
    RAISE EXCEPTION 'Names must be 1-255 characters without slashes' USING ERRCODE = '22023';
  END IF;
  RETURN n;
END;
$$;

CREATE OR REPLACE FUNCTION private.drive_log(_drive_id uuid, _actor uuid, _kind text, _item_id uuid, _item_name text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.drive_activity (drive_id, actor_id, kind, item_id, item_name)
  VALUES (_drive_id, _actor, _kind, _item_id, _item_name)
$$;

-- A usable target folder: NULL (drive root) or a live folder of that drive.
CREATE OR REPLACE FUNCTION private.drive_assert_folder(_drive_id uuid, _folder_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF _folder_id IS NOT NULL THEN
    -- Lock it so it can't be trashed while something is being put inside.
    PERFORM 1 FROM public.drive_folders
     WHERE id = _folder_id AND drive_id = _drive_id AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Folder not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------
ALTER TABLE public.drives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.drive_file_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.drive_uploads ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.drives, public.drive_members, public.drive_folders, public.drive_files,
  public.drive_shares, public.drive_notes, public.drive_activity FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.drives, public.drive_members, public.drive_notes TO authenticated;
GRANT SELECT ON public.drive_folders, public.drive_files, public.drive_activity TO authenticated;
-- token_hash is never readable from the browser.
GRANT SELECT (id, file_id, created_by, created_at, expires_at, revoked_at, download_count) ON public.drive_shares TO authenticated;
GRANT ALL ON public.drives, public.drive_members, public.drive_folders, public.drive_files,
  public.drive_shares, public.drive_notes, public.drive_activity TO service_role;
REVOKE ALL ON private.drive_file_locations, private.drive_uploads FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS drives_select ON public.drives;
CREATE POLICY drives_select ON public.drives FOR SELECT TO authenticated
  USING (public.can_view_drive(id));
DROP POLICY IF EXISTS drives_insert ON public.drives;
CREATE POLICY drives_insert ON public.drives FOR INSERT TO authenticated
  WITH CHECK (
    created_by = auth.uid() AND NOT is_company
    AND (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'))
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.status = 'active')
  );
DROP POLICY IF EXISTS drives_update ON public.drives;
CREATE POLICY drives_update ON public.drives FOR UPDATE TO authenticated
  USING (public.can_manage_drive(id)) WITH CHECK (public.can_manage_drive(id));
-- Only empty team drives: folders and files reference the drive with ON DELETE RESTRICT.
DROP POLICY IF EXISTS drives_delete ON public.drives;
CREATE POLICY drives_delete ON public.drives FOR DELETE TO authenticated
  USING (NOT is_company AND public.can_manage_drive(id));

DROP POLICY IF EXISTS drive_members_select ON public.drive_members;
CREATE POLICY drive_members_select ON public.drive_members FOR SELECT TO authenticated
  USING (public.can_view_drive(drive_id));
DROP POLICY IF EXISTS drive_members_insert ON public.drive_members;
CREATE POLICY drive_members_insert ON public.drive_members FOR INSERT TO authenticated
  WITH CHECK (public.can_manage_drive(drive_id));
DROP POLICY IF EXISTS drive_members_update ON public.drive_members;
CREATE POLICY drive_members_update ON public.drive_members FOR UPDATE TO authenticated
  USING (public.can_manage_drive(drive_id)) WITH CHECK (public.can_manage_drive(drive_id));
DROP POLICY IF EXISTS drive_members_delete ON public.drive_members;
CREATE POLICY drive_members_delete ON public.drive_members FOR DELETE TO authenticated
  USING (public.can_manage_drive(drive_id));

DROP POLICY IF EXISTS drive_folders_select ON public.drive_folders;
CREATE POLICY drive_folders_select ON public.drive_folders FOR SELECT TO authenticated
  USING (public.can_view_drive(drive_id) AND (deleted_at IS NULL OR public.can_edit_drive(drive_id)));
DROP POLICY IF EXISTS drive_files_select ON public.drive_files;
CREATE POLICY drive_files_select ON public.drive_files FOR SELECT TO authenticated
  USING (public.can_view_drive(drive_id) AND (deleted_at IS NULL OR public.can_edit_drive(drive_id)));
DROP POLICY IF EXISTS drive_shares_select ON public.drive_shares;
CREATE POLICY drive_shares_select ON public.drive_shares FOR SELECT TO authenticated
  USING (public.can_edit_drive_file(file_id));
DROP POLICY IF EXISTS drive_activity_select ON public.drive_activity;
CREATE POLICY drive_activity_select ON public.drive_activity FOR SELECT TO authenticated
  USING (public.can_manage_drive(drive_id));

DROP POLICY IF EXISTS drive_notes_select ON public.drive_notes;
CREATE POLICY drive_notes_select ON public.drive_notes FOR SELECT TO authenticated
  USING (public.can_view_drive(drive_id));
DROP POLICY IF EXISTS drive_notes_insert ON public.drive_notes;
CREATE POLICY drive_notes_insert ON public.drive_notes FOR INSERT TO authenticated
  WITH CHECK (created_by = auth.uid() AND public.can_edit_drive(drive_id));
DROP POLICY IF EXISTS drive_notes_update ON public.drive_notes;
CREATE POLICY drive_notes_update ON public.drive_notes FOR UPDATE TO authenticated
  USING (public.can_edit_drive(drive_id)) WITH CHECK (public.can_edit_drive(drive_id));
DROP POLICY IF EXISTS drive_notes_delete ON public.drive_notes;
CREATE POLICY drive_notes_delete ON public.drive_notes FOR DELETE TO authenticated
  USING (public.can_edit_drive(drive_id));

-- ---------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_drive_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.name := btrim(NEW.name);
  IF TG_OP = 'UPDATE' THEN
    NEW.id := OLD.id;
    NEW.is_company := OLD.is_company;
    NEW.created_at := OLD.created_at;
    IF auth.uid() IS NOT NULL THEN NEW.created_by := OLD.created_by; END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS aa_guard_drive_write ON public.drives;
CREATE TRIGGER aa_guard_drive_write BEFORE INSERT OR UPDATE ON public.drives
  FOR EACH ROW EXECUTE FUNCTION public.guard_drive_write();

CREATE OR REPLACE FUNCTION public.add_drive_creator()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.created_by IS NOT NULL THEN
    INSERT INTO public.drive_members (drive_id, user_id, role)
    VALUES (NEW.id, NEW.created_by, 'manager') ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS add_drive_creator ON public.drives;
CREATE TRIGGER add_drive_creator AFTER INSERT ON public.drives
  FOR EACH ROW EXECUTE FUNCTION public.add_drive_creator();

CREATE OR REPLACE FUNCTION public.guard_drive_member_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.drive_id := OLD.drive_id;
    NEW.user_id := OLD.user_id;
    NEW.created_at := OLD.created_at;
  ELSIF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = NEW.user_id AND p.status = 'active') THEN
    RAISE EXCEPTION 'Only active people can be added to a drive' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS aa_guard_drive_member_write ON public.drive_members;
CREATE TRIGGER aa_guard_drive_member_write BEFORE INSERT OR UPDATE ON public.drive_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_drive_member_write();

CREATE OR REPLACE FUNCTION public.guard_drive_note_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.id := OLD.id;
  NEW.drive_id := OLD.drive_id;
  NEW.created_at := OLD.created_at;
  IF auth.uid() IS NOT NULL THEN
    NEW.created_by := OLD.created_by;
    NEW.created_by_name := OLD.created_by_name;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS aa_guard_drive_note_update ON public.drive_notes;
CREATE TRIGGER aa_guard_drive_note_update BEFORE UPDATE ON public.drive_notes
  FOR EACH ROW EXECUTE FUNCTION public.guard_drive_note_update();

-- A note's displayed author name cannot be chosen by the browser.
CREATE OR REPLACE FUNCTION public.guard_drive_note_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.created_by_name := NULL;
    NEW.created_at := now();
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS aa_guard_drive_note_insert ON public.drive_notes;
CREATE TRIGGER aa_guard_drive_note_insert BEFORE INSERT ON public.drive_notes
  FOR EACH ROW EXECUTE FUNCTION public.guard_drive_note_insert();

-- ---------------------------------------------------------------------
-- Browser RPCs
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_drives()
RETURNS TABLE (
  id uuid, name text, description text, is_company boolean, default_role text,
  my_role text, file_count bigint, size_bytes bigint, updated_at timestamptz
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, d.name, d.description, d.is_company, d.default_role, r.role,
         COALESCE(s.n, 0), COALESCE(s.total, 0)::bigint, d.updated_at
  FROM public.drives d
  CROSS JOIN LATERAL (SELECT private.drive_role_for(d.id, auth.uid()) AS role) r
  LEFT JOIN LATERAL (
    SELECT count(*) AS n, sum(f.size_bytes) AS total
    FROM public.drive_files f WHERE f.drive_id = d.id AND f.deleted_at IS NULL
  ) s ON r.role IS NOT NULL
  WHERE r.role IS NOT NULL
  ORDER BY d.is_company DESC, lower(d.name)
$$;

-- Recursive size of every live folder in a drive.
CREATE OR REPLACE FUNCTION public.drive_folder_sizes(_drive_id uuid)
RETURNS TABLE (folder_id uuid, size_bytes bigint, file_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH RECURSIVE tree AS (
    SELECT f.id AS root, f.id FROM public.drive_folders f
    WHERE f.drive_id = _drive_id AND f.deleted_at IS NULL AND public.can_view_drive(_drive_id)
    UNION ALL
    SELECT t.root, c.id FROM tree t
    JOIN public.drive_folders c ON c.parent_id = t.id AND c.deleted_at IS NULL
  )
  SELECT t.root, COALESCE(sum(x.size_bytes), 0)::bigint, count(x.id)
  FROM tree t
  LEFT JOIN public.drive_files x ON x.folder_id = t.id AND x.deleted_at IS NULL
  GROUP BY t.root
$$;

CREATE OR REPLACE FUNCTION public.drive_create_folder(_drive_id uuid, _parent_id uuid, _name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE new_id uuid; n text := private.drive_clean_name(_name);
BEGIN
  IF NOT public.can_edit_drive(_drive_id) THEN
    RAISE EXCEPTION 'You can''t add folders to this drive' USING ERRCODE = '42501';
  END IF;
  -- Serialised with drive_trash, so a new folder can't slip into one being trashed.
  PERFORM pg_advisory_xact_lock(hashtextextended('drive:' || _drive_id::text, 0));
  PERFORM private.drive_assert_folder(_drive_id, _parent_id);
  INSERT INTO public.drive_folders (drive_id, parent_id, name, created_by)
  VALUES (_drive_id, _parent_id, n, auth.uid()) RETURNING id INTO new_id;
  PERFORM private.drive_log(_drive_id, auth.uid(), 'folder_created', new_id, n);
  RETURN new_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_rename(_kind text, _id uuid, _name text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; n text := private.drive_clean_name(_name);
BEGIN
  IF _kind = 'folder' THEN
    SELECT drive_id INTO d FROM public.drive_folders WHERE id = _id AND deleted_at IS NULL;
  ELSIF _kind = 'file' THEN
    SELECT drive_id INTO d FROM public.drive_files WHERE id = _id AND deleted_at IS NULL;
  END IF;
  IF d IS NULL OR NOT public.can_edit_drive(d) THEN
    RAISE EXCEPTION 'You can''t rename this item' USING ERRCODE = '42501';
  END IF;
  IF _kind = 'folder' THEN
    UPDATE public.drive_folders SET name = n, updated_at = now() WHERE id = _id;
  ELSE
    UPDATE public.drive_files SET name = n, updated_at = now() WHERE id = _id;
  END IF;
  PERFORM private.drive_log(d, auth.uid(), 'renamed', _id, n);
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_move(_kind text, _id uuid, _target_folder_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; n text;
BEGIN
  IF _kind = 'folder' THEN
    SELECT drive_id, name INTO d, n FROM public.drive_folders WHERE id = _id AND deleted_at IS NULL;
  ELSIF _kind = 'file' THEN
    SELECT drive_id, name INTO d, n FROM public.drive_files WHERE id = _id AND deleted_at IS NULL;
  END IF;
  IF d IS NULL OR NOT public.can_edit_drive(d) THEN
    RAISE EXCEPTION 'You can''t move this item' USING ERRCODE = '42501';
  END IF;
  -- One structural change per drive at a time, so two moves can't form a cycle.
  PERFORM pg_advisory_xact_lock(hashtextextended('drive:' || d::text, 0));
  PERFORM private.drive_assert_folder(d, _target_folder_id);
  IF _kind = 'folder' THEN
    IF EXISTS (
      WITH RECURSIVE up AS (
        SELECT f.id, f.parent_id FROM public.drive_folders f WHERE f.id = _target_folder_id
        UNION ALL
        SELECT p.id, p.parent_id FROM up JOIN public.drive_folders p ON p.id = up.parent_id
      ) SELECT 1 FROM up WHERE up.id = _id
    ) THEN
      RAISE EXCEPTION 'A folder can''t be moved into itself' USING ERRCODE = '23514';
    END IF;
    UPDATE public.drive_folders SET parent_id = _target_folder_id, updated_at = now()
     WHERE id = _id AND deleted_at IS NULL;
  ELSE
    UPDATE public.drive_files SET folder_id = _target_folder_id, updated_at = now()
     WHERE id = _id AND deleted_at IS NULL;
  END IF;
  PERFORM private.drive_log(d, auth.uid(), 'moved', _id, n);
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_trash(_kind text, _id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; n text;
BEGIN
  IF _kind = 'folder' THEN
    SELECT drive_id, name INTO d, n FROM public.drive_folders WHERE id = _id AND deleted_at IS NULL;
  ELSIF _kind = 'file' THEN
    SELECT drive_id, name INTO d, n FROM public.drive_files WHERE id = _id AND deleted_at IS NULL;
  END IF;
  IF d IS NULL OR NOT public.can_edit_drive(d) THEN
    RAISE EXCEPTION 'You can''t delete this item' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('drive:' || d::text, 0));
  IF _kind = 'file' THEN
    UPDATE public.drive_files SET deleted_at = now(), deleted_by = auth.uid(), trash_id = _id
     WHERE id = _id AND deleted_at IS NULL;
  ELSE
    WITH RECURSIVE tree AS (
      SELECT f.id FROM public.drive_folders f WHERE f.id = _id AND f.deleted_at IS NULL
      UNION ALL
      SELECT c.id FROM tree t JOIN public.drive_folders c ON c.parent_id = t.id AND c.deleted_at IS NULL
    )
    UPDATE public.drive_folders SET deleted_at = now(), deleted_by = auth.uid(), trash_id = _id
     WHERE id IN (SELECT id FROM tree);
    UPDATE public.drive_files f SET deleted_at = now(), deleted_by = auth.uid(), trash_id = _id
     WHERE f.deleted_at IS NULL
       AND f.folder_id IN (SELECT x.id FROM public.drive_folders x WHERE x.trash_id = _id);
  END IF;
  PERFORM private.drive_log(d, auth.uid(), 'trashed', _id, n);
END;
$$;

-- Managers, or the person who trashed it (so Undo works for editors).
CREATE OR REPLACE FUNCTION public.drive_restore(_kind text, _id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; n text; by_user uuid; parent uuid;
BEGIN
  IF _kind = 'folder' THEN
    SELECT drive_id, name, deleted_by, parent_id INTO d, n, by_user, parent
      FROM public.drive_folders WHERE id = _id AND trash_id = _id;
  ELSIF _kind = 'file' THEN
    SELECT drive_id, name, deleted_by, folder_id INTO d, n, by_user, parent
      FROM public.drive_files WHERE id = _id AND trash_id = _id;
  END IF;
  IF d IS NULL OR NOT (public.can_manage_drive(d) OR (public.can_edit_drive(d) AND by_user = auth.uid())) THEN
    RAISE EXCEPTION 'You can''t restore this item' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('drive:' || d::text, 0));
  -- Parent gone or still in the trash: put it back at the top of the drive.
  IF parent IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.drive_folders p WHERE p.id = parent AND p.deleted_at IS NULL
  ) THEN
    parent := NULL;
  END IF;
  IF _kind = 'folder' THEN
    UPDATE public.drive_folders SET parent_id = parent WHERE id = _id AND trash_id = _id;
  ELSE
    UPDATE public.drive_files SET folder_id = parent WHERE id = _id AND trash_id = _id;
  END IF;
  UPDATE public.drive_folders SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL WHERE trash_id = _id;
  UPDATE public.drive_files SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL WHERE trash_id = _id;
  PERFORM private.drive_log(d, auth.uid(), 'restored', _id, n);
END;
$$;

-- Returns the link token once; only its hash is stored.
CREATE OR REPLACE FUNCTION public.drive_create_share(_file_id uuid, _expires_at timestamptz DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; n text; token text;
BEGIN
  SELECT drive_id, name INTO d, n FROM public.drive_files WHERE id = _file_id AND deleted_at IS NULL;
  IF d IS NULL OR NOT public.can_edit_drive(d) THEN
    RAISE EXCEPTION 'You can''t share this file' USING ERRCODE = '42501';
  END IF;
  IF _expires_at IS NOT NULL AND _expires_at <= now() THEN
    RAISE EXCEPTION 'The expiry must be in the future' USING ERRCODE = '22023';
  END IF;
  token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  INSERT INTO public.drive_shares (file_id, token_hash, created_by, expires_at)
  VALUES (_file_id, encode(sha256(convert_to(token, 'UTF8')), 'hex'), auth.uid(), _expires_at);
  PERFORM private.drive_log(d, auth.uid(), 'shared', _file_id, n);
  RETURN token;
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_revoke_share(_share_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; f uuid; n text;
BEGIN
  SELECT x.drive_id, x.id, x.name INTO d, f, n
  FROM public.drive_shares s JOIN public.drive_files x ON x.id = s.file_id WHERE s.id = _share_id;
  IF d IS NULL OR NOT public.can_edit_drive(d) THEN
    RAISE EXCEPTION 'You can''t revoke this link' USING ERRCODE = '42501';
  END IF;
  UPDATE public.drive_shares SET revoked_at = now() WHERE id = _share_id AND revoked_at IS NULL;
  PERFORM private.drive_log(d, auth.uid(), 'share_revoked', f, n);
END;
$$;

-- Plain substring search over everything the caller can see (RLS applies).
CREATE OR REPLACE FUNCTION public.drive_search(_query text, _drive_id uuid DEFAULT NULL)
RETURNS TABLE (kind text, id uuid, drive_id uuid, parent_id uuid, name text, size_bytes bigint, mime_type text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  WITH q AS (SELECT lower(btrim(_query)) AS t)
  (SELECT 'folder', f.id, f.drive_id, f.parent_id, f.name, NULL::bigint, NULL::text, f.created_at
   FROM public.drive_folders f, q
   WHERE length(q.t) >= 2 AND f.deleted_at IS NULL AND (_drive_id IS NULL OR f.drive_id = _drive_id)
     AND position(q.t IN lower(f.name)) > 0
   ORDER BY f.name LIMIT 20)
  UNION ALL
  (SELECT 'file', f.id, f.drive_id, f.folder_id, f.name, f.size_bytes, f.mime_type, f.created_at
   FROM public.drive_files f, q
   WHERE length(q.t) >= 2 AND f.deleted_at IS NULL AND (_drive_id IS NULL OR f.drive_id = _drive_id)
     AND position(q.t IN lower(f.name)) > 0
   ORDER BY f.created_at DESC LIMIT 80)
$$;

-- ---------------------------------------------------------------------
-- Server RPCs (service role only). _user_id is the caller the Express
-- server has already authenticated; access is decided here, in one place.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.drive_server_start_upload(
  _user_id uuid, _id uuid, _drive_id uuid, _folder_id uuid, _name text, _size bigint, _mime text,
  _chunk_bytes integer, _telegram_file_id text, _random_id text, _wrapped_key text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF COALESCE(private.drive_role_for(_drive_id, _user_id), '') NOT IN ('editor', 'manager') THEN
    RAISE EXCEPTION 'You can''t upload to this drive' USING ERRCODE = '42501';
  END IF;
  PERFORM private.drive_assert_folder(_drive_id, _folder_id);
  INSERT INTO private.drive_uploads (id, user_id, drive_id, folder_id, name, size_bytes, mime_type, chunk_bytes, telegram_file_id, random_id, wrapped_key)
  VALUES (_id, _user_id, _drive_id, _folder_id, private.drive_clean_name(_name), _size, left(_mime, 255), _chunk_bytes, _telegram_file_id, _random_id, _wrapped_key);
END;
$$;

-- The caller's own upload, only while they can still edit the drive.
-- Skipped when 20261201000001_storage_in_drive has already replaced it, so re-running this file is safe.
DO $guard$ BEGIN IF to_regclass('private.stored_files') IS NULL THEN
CREATE OR REPLACE FUNCTION public.drive_server_get_upload(_user_id uuid, _id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT to_jsonb(u) FROM private.drive_uploads u
  WHERE u.id = _id AND u.user_id = _user_id
    AND private.drive_role_for(u.drive_id, _user_id) IN ('editor', 'manager')
$$;
END IF; END $guard$;

CREATE OR REPLACE FUNCTION public.drive_server_chunk_done(_id uuid, _chunk integer)
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE private.drive_uploads SET next_chunk = GREATEST(next_chunk, _chunk + 1), updated_at = now()
  WHERE id = _id AND _chunk <= next_chunk RETURNING next_chunk
$$;

CREATE OR REPLACE FUNCTION public.drive_server_upload_sent(_id uuid, _message_id bigint)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE private.drive_uploads SET message_id = _message_id, updated_at = now() WHERE id = _id AND message_id IS NULL
$$;

-- Safe to call again: returns the same file id.
-- Skipped when 20261201000001_storage_in_drive has already replaced it, so re-running this file is safe.
DO $guard$ BEGIN IF to_regclass('private.stored_files') IS NULL THEN
CREATE OR REPLACE FUNCTION public.drive_server_finish_upload(_user_id uuid, _id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE u private.drive_uploads; target uuid; new_id uuid;
BEGIN
  SELECT * INTO u FROM private.drive_uploads WHERE id = _id AND user_id = _user_id FOR UPDATE;
  IF u.id IS NULL THEN RAISE EXCEPTION 'Upload not found' USING ERRCODE = 'P0002'; END IF;
  IF u.file_id IS NOT NULL THEN RETURN u.file_id; END IF;
  IF COALESCE(private.drive_role_for(u.drive_id, _user_id), '') NOT IN ('editor', 'manager') THEN
    RAISE EXCEPTION 'You can''t upload to this drive' USING ERRCODE = '42501';
  END IF;
  IF u.message_id IS NULL THEN RAISE EXCEPTION 'Upload is not complete' USING ERRCODE = '22023'; END IF;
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
END IF; END $guard$;

-- Everything needed to stream a file, or NULL when this person can't read it.
CREATE OR REPLACE FUNCTION public.drive_server_open_file(_user_id uuid, _file_id uuid, _log boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE result jsonb; d uuid; n text;
BEGIN
  SELECT f.drive_id, f.name, jsonb_build_object(
      'id', f.id, 'name', f.name, 'size_bytes', f.size_bytes, 'mime_type', f.mime_type,
      'peer', l.peer, 'message_id', l.message_id, 'wrapped_key', l.wrapped_key)
    INTO d, n, result
  FROM public.drive_files f JOIN private.drive_file_locations l ON l.file_id = f.id
  WHERE f.id = _file_id AND f.deleted_at IS NULL
    AND private.drive_role_for(f.drive_id, _user_id) IS NOT NULL;
  IF result IS NOT NULL AND _log THEN
    PERFORM private.drive_log(d, _user_id, 'downloaded', _file_id, n);
  END IF;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_server_open_share(_token_hash text, _count boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE result jsonb; s_id uuid; d uuid; f uuid; n text;
BEGIN
  SELECT s.id, x.drive_id, x.id, x.name, jsonb_build_object(
      'id', x.id, 'name', x.name, 'size_bytes', x.size_bytes, 'mime_type', x.mime_type,
      'peer', l.peer, 'message_id', l.message_id, 'wrapped_key', l.wrapped_key, 'expires_at', s.expires_at)
    INTO s_id, d, f, n, result
  FROM public.drive_shares s
  JOIN public.drive_files x ON x.id = s.file_id AND x.deleted_at IS NULL
  JOIN private.drive_file_locations l ON l.file_id = x.id
  WHERE s.token_hash = _token_hash AND s.revoked_at IS NULL
    AND (s.expires_at IS NULL OR s.expires_at > now());
  IF result IS NOT NULL AND _count THEN
    UPDATE public.drive_shares SET download_count = download_count + 1 WHERE id = s_id;
    PERFORM private.drive_log(d, NULL, 'share_downloaded', f, n);
  END IF;
  RETURN result;
END;
$$;

-- Files whose trash period is over. The server deletes the Telegram message
-- first, then calls drive_server_purge_file.
CREATE OR REPLACE FUNCTION public.drive_server_purge_list(_days integer, _limit integer DEFAULT 100)
RETURNS TABLE (file_id uuid, peer text, message_id bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT f.id, l.peer, l.message_id
  FROM public.drive_files f JOIN private.drive_file_locations l ON l.file_id = f.id
  WHERE f.deleted_at < now() - make_interval(days => GREATEST(_days, 1))
  ORDER BY f.deleted_at LIMIT LEAST(GREATEST(_limit, 1), 500)
$$;

-- Claims the file for purging (it can no longer be restored) and says whether it is still due.
CREATE OR REPLACE FUNCTION public.drive_server_purge_claim(_file_id uuid, _days integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.drive_files SET trash_id = NULL
   WHERE id = _file_id AND deleted_at < now() - make_interval(days => GREATEST(_days, 1));
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_server_purge_file(_file_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; n text;
BEGIN
  SELECT drive_id, name INTO d, n FROM public.drive_files
   WHERE id = _file_id AND deleted_at IS NOT NULL AND trash_id IS NULL FOR UPDATE;
  IF d IS NULL THEN RETURN; END IF;
  DELETE FROM private.drive_file_locations WHERE file_id = _file_id;
  DELETE FROM public.drive_files WHERE id = _file_id;
  PERFORM private.drive_log(d, NULL, 'purged', _file_id, n);
END;
$$;

-- Empty trashed folders (deepest first) and abandoned uploads.
CREATE OR REPLACE FUNCTION public.drive_server_cleanup(_days integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  LOOP
    DELETE FROM public.drive_folders f
     WHERE f.deleted_at < now() - make_interval(days => GREATEST(_days, 1))
       AND NOT EXISTS (SELECT 1 FROM public.drive_folders c WHERE c.parent_id = f.id)
       AND NOT EXISTS (SELECT 1 FROM public.drive_files x WHERE x.folder_id = f.id);
    EXIT WHEN NOT FOUND;
  END LOOP;
  DELETE FROM private.drive_uploads
   WHERE (file_id IS NOT NULL AND updated_at < now() - interval '1 day')
      OR (message_id IS NULL AND updated_at < now() - interval '2 days');
END;
$$;

-- Import from the old TelegramDrive. Keeps original ids, so it can be repeated.
CREATE OR REPLACE FUNCTION public.drive_server_import_file(
  _id uuid, _drive_id uuid, _folder_id uuid, _name text, _size bigint, _mime text,
  _uploaded_by uuid, _uploaded_by_name text, _created_at timestamptz, _message_id bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.drive_files WHERE id = _id) THEN RETURN false; END IF;
  INSERT INTO public.drive_files (id, drive_id, folder_id, name, size_bytes, mime_type, uploaded_by, uploaded_by_name, created_at, updated_at)
  VALUES (_id, _drive_id, _folder_id, private.drive_clean_name(_name), _size, left(_mime, 255), _uploaded_by, _uploaded_by_name, _created_at, _created_at);
  INSERT INTO private.drive_file_locations (file_id, peer, message_id, wrapped_key)
  VALUES (_id, 'self', _message_id, NULL);
  RETURN true;
END;
$$;

-- ---------------------------------------------------------------------
-- Execute privileges
-- ---------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig, n.nspname, p.proname
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.prokind = 'f' AND (
      (n.nspname = 'private' AND p.proname LIKE 'drive\_%')
      OR (n.nspname = 'public' AND (
        p.proname LIKE 'drive\_%' OR p.proname LIKE 'can\_%\_drive' OR p.proname IN (
          'can_edit_drive_file', 'get_my_drives', 'guard_drive_write', 'add_drive_creator',
          'guard_drive_member_write', 'guard_drive_note_update', 'guard_drive_note_insert'))))
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.nspname = 'private' THEN
      CONTINUE;
    ELSIF f.proname LIKE 'drive\_server\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    ELSIF f.proname NOT LIKE 'guard\_%' AND f.proname <> 'add_drive_creator' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f.sig);
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- The company drive: everyone can view, admins choose who can edit.
-- ---------------------------------------------------------------------
INSERT INTO public.drives (name, description, is_company, default_role)
SELECT 'Company drive', 'Files for everyone at the company', true, 'viewer'
WHERE NOT EXISTS (SELECT 1 FROM public.drives WHERE is_company);
