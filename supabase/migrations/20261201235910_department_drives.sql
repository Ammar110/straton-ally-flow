-- Department drives, drive passwords, importing the old drive, emptying the trash.
--   * Every department has one drive. It is made with the department, takes its
--     name, and a department can't be deleted while its drive has anything in it.
--   * People in the department can edit it by default. A role given to a person in
--     the drive's members still wins, and general access works as before.
--   * Admins can put a password on a department drive, either to open it or only
--     to make changes. Admins don't need it. A correct password lasts 8 hours.
-- Safe to run again.

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
ALTER TABLE public.drives ADD COLUMN IF NOT EXISTS department_id uuid REFERENCES public.departments(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS drives_one_per_department ON public.drives (department_id);

-- The hash is made and checked by the Express server (scrypt).
CREATE TABLE IF NOT EXISTS private.drive_passwords (
  drive_id uuid PRIMARY KEY REFERENCES public.drives(id) ON DELETE CASCADE,
  hash text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('open', 'edit')),
  set_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  set_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS private.drive_unlocks (
  drive_id uuid NOT NULL REFERENCES private.drive_passwords(drive_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (drive_id, user_id)
);
CREATE TABLE IF NOT EXISTS private.drive_password_tries (
  drive_id uuid NOT NULL REFERENCES private.drive_passwords(drive_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tries integer NOT NULL DEFAULT 0,
  since timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (drive_id, user_id)
);
ALTER TABLE private.drive_passwords ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.drive_unlocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.drive_password_tries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.drive_passwords, private.drive_unlocks, private.drive_password_tries FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------
-- The role somebody has once a password, if any, has been entered.
CREATE OR REPLACE FUNCTION private.drive_base_role_for(_drive_id uuid, _user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = _user_id AND p.status = 'active') THEN NULL
    WHEN public.has_role(_user_id, 'admin') THEN 'manager'
    ELSE COALESCE(
      (SELECT m.role FROM public.drive_members m WHERE m.drive_id = d.id AND m.user_id = _user_id),
      CASE WHEN d.department_id IS NOT NULL
             AND EXISTS (SELECT 1 FROM public.employees e WHERE e.user_id = _user_id AND e.department_id = d.department_id)
           THEN 'editor' END,
      CASE WHEN d.default_role <> 'none'
             AND EXISTS (SELECT 1 FROM public.employees e WHERE e.user_id = _user_id)
           THEN d.default_role END)
  END
  FROM public.drives d WHERE d.id = _drive_id
$$;

-- Is this person being asked for a password, and to do what ('open', 'edit')?
CREATE OR REPLACE FUNCTION private.drive_lock_for(_drive_id uuid, _user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.scope FROM private.drive_passwords p
  WHERE p.drive_id = _drive_id
    AND NOT public.has_role(_user_id, 'admin')
    AND NOT EXISTS (SELECT 1 FROM private.drive_unlocks u
                     WHERE u.drive_id = _drive_id AND u.user_id = _user_id AND u.expires_at > now())
$$;

-- The role that applies right now. Every policy and server function asks this one.
CREATE OR REPLACE FUNCTION private.drive_role_for(_drive_id uuid, _user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN b.role IS NULL OR l.lock IS NULL THEN b.role
    WHEN l.lock = 'open' THEN NULL
    ELSE 'viewer'
  END
  FROM (SELECT private.drive_base_role_for(_drive_id, _user_id) AS role) b,
       LATERAL (SELECT CASE WHEN b.role IS NOT NULL THEN private.drive_lock_for(_drive_id, _user_id) END AS lock) l
$$;

-- A department drive is made, named and removed only together with its department.
DROP POLICY IF EXISTS drives_insert ON public.drives;
CREATE POLICY drives_insert ON public.drives FOR INSERT TO authenticated
  WITH CHECK (
    created_by = auth.uid() AND NOT is_company AND department_id IS NULL
    AND (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'))
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.status = 'active')
  );
DROP POLICY IF EXISTS drives_delete ON public.drives;
CREATE POLICY drives_delete ON public.drives FOR DELETE TO authenticated
  USING (NOT is_company AND department_id IS NULL AND public.can_manage_drive(id));

CREATE OR REPLACE FUNCTION private.drive_department_name(_department_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(NULLIF(btrim(left(btrim(d.name), 80)), ''), 'Department') FROM public.departments d WHERE d.id = _department_id
$$;

CREATE OR REPLACE FUNCTION public.guard_drive_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.id := OLD.id;
    NEW.is_company := OLD.is_company;
    NEW.department_id := OLD.department_id;
    NEW.created_at := OLD.created_at;
    IF auth.uid() IS NOT NULL THEN NEW.created_by := OLD.created_by; END IF;
  END IF;
  NEW.name := COALESCE(private.drive_department_name(NEW.department_id), btrim(NEW.name));
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------
-- Departments
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.drive_department_saved()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.drives (name, department_id, default_role, created_by)
  VALUES ('Department', NEW.id, 'none', NULL)
  ON CONFLICT (department_id) DO UPDATE SET name = EXCLUDED.name; -- the guard fills in the department's name
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS drive_department_saved ON public.departments;
CREATE TRIGGER drive_department_saved AFTER INSERT OR UPDATE OF name ON public.departments
  FOR EACH ROW EXECUTE FUNCTION private.drive_department_saved();

CREATE OR REPLACE FUNCTION private.drive_department_removed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; files bigint; folders bigint; notes bigint; trashed bigint;
BEGIN
  -- Locked: an upload that is just being finished waits, and then finds the drive gone.
  SELECT id INTO d FROM public.drives WHERE department_id = OLD.id FOR UPDATE;
  IF d IS NULL THEN RETURN OLD; END IF;
  SELECT count(*) FILTER (WHERE deleted_at IS NULL), count(*) FILTER (WHERE deleted_at IS NOT NULL) INTO files, trashed
    FROM public.drive_files WHERE drive_id = d;
  SELECT count(*) FILTER (WHERE deleted_at IS NULL), trashed + count(*) FILTER (WHERE deleted_at IS NOT NULL) INTO folders, trashed
    FROM public.drive_folders WHERE drive_id = d;
  SELECT count(*) INTO notes FROM public.drive_notes WHERE drive_id = d;
  IF files + folders + notes > 0 THEN
    RAISE EXCEPTION 'The drive space of "%" is not empty (files: %, folders: %, notes: %). Move or delete them first.', OLD.name, files, folders, notes
      USING ERRCODE = '23503';
  END IF;
  IF trashed > 0 THEN
    RAISE EXCEPTION 'The trash of the drive space "%" still has % items. Restore them, or empty the trash, first.', OLD.name, trashed
      USING ERRCODE = '23503';
  END IF;
  IF EXISTS (SELECT 1 FROM private.drive_uploads u WHERE u.drive_id = d AND u.file_id IS NULL AND u.updated_at > now() - interval '1 hour') THEN
    RAISE EXCEPTION 'A file is being uploaded to the drive space of "%". Try again later.', OLD.name USING ERRCODE = '23503';
  END IF;
  IF EXISTS (SELECT 1 FROM public.employees e WHERE e.department_id = OLD.id) THEN
    RAISE EXCEPTION 'There are still people in "%". Move them to another department first.', OLD.name USING ERRCODE = '23503';
  END IF;
  DELETE FROM public.drives WHERE id = d;
  RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS drive_department_removed ON public.departments;
CREATE TRIGGER drive_department_removed BEFORE DELETE ON public.departments
  FOR EACH ROW EXECUTE FUNCTION private.drive_department_removed();

-- A person's department now decides which files they can edit, so only admins may change it.
CREATE OR REPLACE FUNCTION private.drive_guard_department_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.department_id IS DISTINCT FROM OLD.department_id AND auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only admins can change department_id' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS drive_guard_department_change ON public.employees;
CREATE TRIGGER drive_guard_department_change BEFORE UPDATE OF department_id ON public.employees
  FOR EACH ROW EXECUTE FUNCTION private.drive_guard_department_change();

-- Departments that exist already.
INSERT INTO public.drives (name, department_id, default_role, created_by)
SELECT 'Department', d.id, 'none', NULL FROM public.departments d
ON CONFLICT (department_id) DO NOTHING;

-- ---------------------------------------------------------------------
-- What the browser reads
-- ---------------------------------------------------------------------
-- my_role is NULL while a password is needed to open the drive.
DROP FUNCTION IF EXISTS public.get_my_drives();
CREATE FUNCTION public.get_my_drives()
RETURNS TABLE (
  id uuid, name text, description text, is_company boolean, default_role text,
  my_role text, file_count bigint, size_bytes bigint, updated_at timestamptz,
  department_id uuid, password_scope text, locked boolean, unlocked_until timestamptz
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, d.name, d.description, d.is_company, d.default_role, r.role,
         COALESCE(s.n, 0), COALESCE(s.total, 0)::bigint, d.updated_at,
         d.department_id, p.scope, COALESCE(b.lock IS NOT NULL, false), u.expires_at
  FROM public.drives d
  CROSS JOIN LATERAL (SELECT private.drive_base_role_for(d.id, auth.uid()) AS base, private.drive_lock_for(d.id, auth.uid()) AS lock) b
  CROSS JOIN LATERAL (SELECT private.drive_role_for(d.id, auth.uid()) AS role) r
  LEFT JOIN private.drive_passwords p ON p.drive_id = d.id
  LEFT JOIN private.drive_unlocks u ON u.drive_id = d.id AND u.user_id = auth.uid() AND u.expires_at > now()
  LEFT JOIN LATERAL (
    SELECT count(*) AS n, sum(f.size_bytes) AS total
    FROM public.drive_files f WHERE f.drive_id = d.id AND f.deleted_at IS NULL
  ) s ON r.role IS NOT NULL
  WHERE b.base IS NOT NULL
  ORDER BY d.is_company DESC, (d.department_id IS NULL), lower(d.name)
$$;

-- Ask for the password again, for example on a shared computer.
CREATE OR REPLACE FUNCTION public.drive_lock(_drive_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM private.drive_unlocks WHERE drive_id = _drive_id AND user_id = auth.uid()
$$;

-- ---------------------------------------------------------------------
-- Server: passwords
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.drive_server_set_password(_user_id uuid, _drive_id uuid, _hash text, _scope text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d public.drives%ROWTYPE;
BEGIN
  IF NOT public.drive_server_is_admin(_user_id) THEN
    RAISE EXCEPTION 'Only admins can set a drive password.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO d FROM public.drives WHERE id = _drive_id FOR UPDATE;
  IF d.id IS NULL THEN RAISE EXCEPTION 'Drive not found' USING ERRCODE = 'P0002'; END IF;
  IF d.department_id IS NULL THEN
    RAISE EXCEPTION 'Only department drives can have a password.' USING ERRCODE = '22023';
  END IF;
  -- Everybody has to enter the new one.
  DELETE FROM private.drive_passwords WHERE drive_id = _drive_id;
  IF _hash IS NOT NULL THEN
    INSERT INTO private.drive_passwords (drive_id, hash, scope, set_by) VALUES (_drive_id, _hash, _scope, _user_id);
  END IF;
  PERFORM private.drive_log(_drive_id, _user_id, CASE WHEN _hash IS NULL THEN 'password_removed' ELSE 'password_set' END, NULL, NULL);
END;
$$;

-- Counts the attempt first, so guessing is limited however many requests run at once.
-- NULL when there is nothing to unlock or this person has no access.
CREATE OR REPLACE FUNCTION public.drive_server_begin_unlock(_user_id uuid, _drive_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE stored text; n integer;
BEGIN
  IF private.drive_base_role_for(_drive_id, _user_id) IS NULL THEN RETURN NULL; END IF;
  SELECT hash INTO stored FROM private.drive_passwords WHERE drive_id = _drive_id;
  IF stored IS NULL THEN RETURN NULL; END IF;
  INSERT INTO private.drive_password_tries AS t (drive_id, user_id, tries) VALUES (_drive_id, _user_id, 1)
  ON CONFLICT (drive_id, user_id) DO UPDATE
    SET tries = CASE WHEN t.since < now() - interval '15 minutes' THEN 1 ELSE t.tries + 1 END,
        since = CASE WHEN t.since < now() - interval '15 minutes' THEN now() ELSE t.since END
  RETURNING t.tries INTO n;
  -- Not an exception: that would undo the count.
  RETURN CASE WHEN n > 8 THEN 'too many' ELSE stored END;
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_server_unlock(_user_id uuid, _drive_id uuid, _hash text)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE until timestamptz := now() + interval '8 hours';
BEGIN
  -- The password may have been changed while this one was being checked.
  PERFORM 1 FROM private.drive_passwords WHERE drive_id = _drive_id AND hash = _hash FOR SHARE;
  IF NOT FOUND OR private.drive_base_role_for(_drive_id, _user_id) IS NULL THEN RETURN NULL; END IF;
  INSERT INTO private.drive_unlocks (drive_id, user_id, expires_at) VALUES (_drive_id, _user_id, until)
  ON CONFLICT (drive_id, user_id) DO UPDATE SET expires_at = until;
  DELETE FROM private.drive_password_tries WHERE drive_id = _drive_id AND user_id = _user_id;
  RETURN until;
END;
$$;

-- ---------------------------------------------------------------------
-- Server: emptying the trash. The next clean-up removes the files for good.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.drive_server_empty_trash(_user_id uuid, _drive_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer; m integer;
BEGIN
  IF NOT public.drive_server_is_admin(_user_id) THEN
    RAISE EXCEPTION 'Only admins can empty the trash.' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('drive:' || _drive_id::text, 0));
  UPDATE public.drive_files SET deleted_at = now() - interval '100 years', trash_id = NULL
   WHERE drive_id = _drive_id AND deleted_at IS NOT NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE public.drive_folders SET deleted_at = now() - interval '100 years', trash_id = NULL
   WHERE drive_id = _drive_id AND deleted_at IS NOT NULL;
  GET DIAGNOSTICS m = ROW_COUNT;
  IF n + m > 0 THEN PERFORM private.drive_log(_drive_id, _user_id, 'trash_emptied', NULL, NULL); END IF;
  RETURN n + m;
END;
$$;

-- ---------------------------------------------------------------------
-- Server: importing the old TelegramDrive. Files stay where they are in Telegram.
-- ---------------------------------------------------------------------
-- The folder everything goes into. Made once, and again if it was deleted.
CREATE OR REPLACE FUNCTION public.drive_server_import_root(_user_id uuid, _drive_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE wanted uuid := md5('old-drive:' || _drive_id::text)::uuid; found uuid;
BEGIN
  IF NOT public.drive_server_is_admin(_user_id) THEN
    RAISE EXCEPTION 'Only admins can import the old drive.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.drives WHERE id = _drive_id) THEN
    RAISE EXCEPTION 'Drive not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT id INTO found FROM public.drive_folders
   WHERE drive_id = _drive_id AND deleted_at IS NULL AND (id = wanted OR (parent_id IS NULL AND name = 'Old drive'))
   ORDER BY (id = wanted) DESC LIMIT 1;
  IF found IS NULL THEN
    INSERT INTO public.drive_folders (id, drive_id, name, created_by)
    VALUES (CASE WHEN EXISTS (SELECT 1 FROM public.drive_folders WHERE id = wanted) THEN gen_random_uuid() ELSE wanted END, _drive_id, 'Old drive', _user_id)
    RETURNING id INTO found;
    PERFORM private.drive_log(_drive_id, _user_id, 'folder_created', found, 'Old drive');
  END IF;
  RETURN found;
END;
$$;

-- Which of these old messages Flow already has.
CREATE OR REPLACE FUNCTION public.drive_server_import_known(_ids bigint[])
RETURNS bigint[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(array_agg(l.message_id), '{}') FROM private.drive_file_locations l WHERE l.peer = 'self' AND l.message_id = ANY (_ids)
$$;

-- _folders: [{id, parent_id, name, created_at}], parents first. _files: [{id, folder_id, name, size,
-- mime_type, uploaded_by, created_at, message_id}]. _notes: [{id, title, body, color, author, created_at, updated_at}].
-- A file Flow has already is left alone, except that one still lying in the import folder gets its
-- real folder and name once the old database says what they are.
CREATE OR REPLACE FUNCTION public.drive_server_import(_user_id uuid, _drive_id uuid, _root uuid, _folders jsonb, _files jsonb, _notes jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE x jsonb; target uuid; old public.drive_files%ROWTYPE; added integer := 0; moved integer := 0; notes integer := 0;
BEGIN
  IF NOT public.drive_server_is_admin(_user_id) THEN
    RAISE EXCEPTION 'Only admins can import the old drive.' USING ERRCODE = '42501';
  END IF;
  PERFORM private.drive_assert_folder(_drive_id, _root);
  FOR x IN SELECT * FROM jsonb_array_elements(_folders) LOOP
    SELECT id INTO target FROM public.drive_folders
     WHERE id = (x->>'parent_id')::uuid AND drive_id = _drive_id AND deleted_at IS NULL;
    INSERT INTO public.drive_folders (id, drive_id, parent_id, name, created_at, updated_at)
    VALUES ((x->>'id')::uuid, _drive_id, COALESCE(target, _root), private.drive_clean_name(x->>'name'), (x->>'created_at')::timestamptz, (x->>'created_at')::timestamptz)
    ON CONFLICT (id) DO NOTHING;
  END LOOP;
  FOR x IN SELECT * FROM jsonb_array_elements(_files) LOOP
    SELECT id INTO target FROM public.drive_folders
     WHERE id = (x->>'folder_id')::uuid AND drive_id = _drive_id AND deleted_at IS NULL;
    SELECT f.* INTO old FROM private.drive_file_locations l JOIN public.drive_files f ON f.id = l.file_id
     WHERE l.peer = 'self' AND l.message_id = (x->>'message_id')::bigint;
    IF old.id IS NOT NULL THEN
      IF x->>'folder_id' IS NOT NULL AND target IS NOT NULL AND old.drive_id = _drive_id AND old.folder_id = _root AND old.deleted_at IS NULL THEN
        UPDATE public.drive_files SET folder_id = target, name = private.drive_clean_name(x->>'name'),
          mime_type = left(COALESCE(x->>'mime_type', mime_type), 255), uploaded_by_name = COALESCE(x->>'uploaded_by', uploaded_by_name)
         WHERE id = old.id;
        moved := moved + 1;
      END IF;
      CONTINUE;
    END IF;
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.drive_files WHERE id = (x->>'id')::uuid);
    INSERT INTO public.drive_files (id, drive_id, folder_id, name, size_bytes, mime_type, uploaded_by_name, created_at, updated_at)
    VALUES ((x->>'id')::uuid, _drive_id, COALESCE(target, _root), private.drive_clean_name(x->>'name'), (x->>'size')::bigint,
            left(x->>'mime_type', 255), x->>'uploaded_by', (x->>'created_at')::timestamptz, (x->>'created_at')::timestamptz);
    INSERT INTO private.drive_file_locations (file_id, peer, message_id, wrapped_key)
    VALUES ((x->>'id')::uuid, 'self', (x->>'message_id')::bigint, NULL);
    added := added + 1;
  END LOOP;
  FOR x IN SELECT * FROM jsonb_array_elements(_notes) LOOP
    INSERT INTO public.drive_notes (id, drive_id, title, body, color, created_by_name, created_at, updated_at)
    VALUES ((x->>'id')::uuid, _drive_id, x->>'title', x->>'body', x->>'color', x->>'author', (x->>'created_at')::timestamptz, (x->>'updated_at')::timestamptz)
    ON CONFLICT (id) DO NOTHING;
    IF FOUND THEN notes := notes + 1; END IF;
  END LOOP;
  RETURN jsonb_build_object('added', added, 'moved', moved, 'notes', notes);
END;
$$;

-- Keep the CLI database import safe when Saved Messages files were already recovered in the UI.
CREATE OR REPLACE FUNCTION public.drive_server_import_file(
  _id uuid, _drive_id uuid, _folder_id uuid, _name text, _size bigint, _mime text,
  _uploaded_by uuid, _uploaded_by_name text, _created_at timestamptz, _message_id bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE old public.drive_files%ROWTYPE; wanted uuid := md5('old-drive:' || _drive_id::text)::uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM public.drive_files WHERE id = _id) THEN RETURN false; END IF;
  SELECT f.* INTO old FROM private.drive_file_locations l JOIN public.drive_files f ON f.id = l.file_id
   WHERE l.peer = 'self' AND l.message_id = _message_id;
  IF old.id IS NOT NULL THEN
    IF old.drive_id = _drive_id AND old.deleted_at IS NULL AND (
      old.folder_id = wanted OR EXISTS (
        SELECT 1 FROM public.drive_folders rf
         WHERE rf.id = old.folder_id AND rf.drive_id = _drive_id AND rf.parent_id IS NULL AND rf.name = 'Old drive' AND rf.deleted_at IS NULL
      )
    ) THEN
      UPDATE public.drive_files
         SET folder_id = _folder_id,
             name = private.drive_clean_name(_name),
             mime_type = left(COALESCE(_mime, mime_type), 255),
             uploaded_by = COALESCE(_uploaded_by, uploaded_by),
             uploaded_by_name = COALESCE(_uploaded_by_name, uploaded_by_name)
       WHERE id = old.id;
    END IF;
    RETURN false;
  END IF;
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
      OR (n.nspname = 'public' AND (p.proname LIKE 'drive\_server\_%' OR p.proname IN ('get_my_drives', 'drive_lock', 'guard_drive_write'))))
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.proname LIKE 'drive\_server\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    ELSIF f.nspname = 'public' AND f.proname <> 'guard_drive_write' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f.sig);
    END IF;
  END LOOP;
END $$;
NOTIFY pgrst, 'reload schema';
