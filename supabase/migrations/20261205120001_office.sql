-- Office: Docs and Sheets, edited in the browser with Univer (open-source edition).
--
-- A document's content is one JSON snapshot (Univer IDocumentData / IWorkbookData)
-- stored here in Postgres, not in Drive's Telegram storage: it is rewritten every
-- few seconds while someone types.
--
-- Access, highest wins:
--   owner    the person who made it (or was given it). Everything, including sharing.
--   manager  editors and managers of the drive the document is filed in; admins
--            for documents whose owner account was deleted. Same as owner.
--   editor   people it is shared with as editors; everyone at the company when
--            "everyone" is set to editor.
--   viewer   people it is shared with as viewers; everyone at the company when
--            "everyone" is set to viewer; viewers of its drive.
--   Deactivated accounts have no access. A trashed document is visible to owners
--   and managers only.
--
-- One person edits at a time: whoever holds the edit lease (renewed every few
-- seconds by the open editor). Everyone else gets a read-only view that reloads
-- when a new version is saved. Saves name the version they started from, so a
-- stale tab can never overwrite newer work without asking.
--
-- Browsers only read the tables; every change goes through the RPCs below.

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.office_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('doc', 'sheet')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  drive_id uuid REFERENCES public.drives(id) ON DELETE SET NULL,
  folder_id uuid,
  everyone_role text NOT NULL DEFAULT 'none' CHECK (everyone_role IN ('none', 'viewer', 'editor')),
  version integer NOT NULL DEFAULT 1,
  size_bytes integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  deleted_at timestamptz,
  deleted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  editor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  editor_until timestamptz,
  CHECK (folder_id IS NULL OR drive_id IS NOT NULL),
  -- Same-drive folder. A deleted folder leaves the document at the top of the drive.
  FOREIGN KEY (folder_id, drive_id) REFERENCES public.drive_folders (id, drive_id) ON DELETE SET NULL (folder_id)
);
CREATE INDEX IF NOT EXISTS idx_office_documents_owner ON public.office_documents (owner_id);
CREATE INDEX IF NOT EXISTS idx_office_documents_drive ON public.office_documents (drive_id, folder_id) WHERE drive_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_office_documents_everyone ON public.office_documents (everyone_role) WHERE everyone_role <> 'none';

CREATE TABLE IF NOT EXISTS public.office_document_contents (
  document_id uuid PRIMARY KEY REFERENCES public.office_documents(id) ON DELETE CASCADE,
  content jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS public.office_document_members (
  document_id uuid NOT NULL REFERENCES public.office_documents(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('viewer', 'editor')),
  added_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_office_document_members_user ON public.office_document_members (user_id);

-- Earlier states of a document. Written before a save replaces the content, at most
-- every ten minutes per author, and before a restore.
CREATE TABLE IF NOT EXISTS public.office_document_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES public.office_documents(id) ON DELETE CASCADE,
  version integer NOT NULL,
  content jsonb NOT NULL,
  size_bytes integer NOT NULL DEFAULT 0,
  saved_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  saved_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_office_document_versions_doc ON public.office_document_versions (document_id, created_at DESC);

-- "Recent" for each person.
CREATE TABLE IF NOT EXISTS public.office_document_opens (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES public.office_documents(id) ON DELETE CASCADE,
  opened_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, document_id)
);

-- ---------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS private;

CREATE OR REPLACE FUNCTION private.office_role_for(_doc_id uuid, _user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH d AS (SELECT * FROM public.office_documents WHERE id = _doc_id),
  ranks AS (
    SELECT CASE WHEN d.owner_id = _user_id THEN 4 END AS r FROM d
    UNION ALL
    SELECT CASE private.drive_role_for(d.drive_id, _user_id)
             WHEN 'manager' THEN 3 WHEN 'editor' THEN 3 WHEN 'viewer' THEN 1 END
    FROM d WHERE d.drive_id IS NOT NULL
    UNION ALL
    SELECT 3 FROM d WHERE d.owner_id IS NULL AND public.has_role(_user_id, 'admin')
    UNION ALL
    SELECT CASE m.role WHEN 'editor' THEN 2 ELSE 1 END
    FROM public.office_document_members m WHERE m.document_id = _doc_id AND m.user_id = _user_id
    UNION ALL
    SELECT CASE d.everyone_role WHEN 'editor' THEN 2 ELSE 1 END
    FROM d WHERE d.everyone_role <> 'none' AND EXISTS (SELECT 1 FROM public.employees e WHERE e.user_id = _user_id)
  ),
  best AS (SELECT max(r) AS r FROM ranks)
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = _user_id AND p.status = 'active') THEN NULL
    WHEN (SELECT deleted_at FROM d) IS NOT NULL AND COALESCE(best.r, 0) < 3 THEN NULL
    ELSE CASE best.r WHEN 4 THEN 'owner' WHEN 3 THEN 'manager' WHEN 2 THEN 'editor' WHEN 1 THEN 'viewer' END
  END
  FROM best
$$;

CREATE OR REPLACE FUNCTION public.office_role(_doc_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT private.office_role_for(_doc_id, auth.uid())
$$;

CREATE OR REPLACE FUNCTION private.office_rank(_role text)
RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE _role WHEN 'owner' THEN 4 WHEN 'manager' THEN 3 WHEN 'editor' THEN 2 WHEN 'viewer' THEN 1 ELSE 0 END
$$;

-- The caller's role, or an error when it is below what the action needs.
CREATE OR REPLACE FUNCTION private.office_require(_doc_id uuid, _needed text, _action text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r text := private.office_role_for(_doc_id, auth.uid());
BEGIN
  IF r IS NULL THEN
    RAISE EXCEPTION 'Document not found' USING ERRCODE = 'P0002';
  END IF;
  IF private.office_rank(r) < private.office_rank(_needed) THEN
    RAISE EXCEPTION 'You can''t % this document', _action USING ERRCODE = '42501';
  END IF;
  RETURN r;
END;
$$;

CREATE OR REPLACE FUNCTION private.office_clean_title(_title text)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE t text := btrim(regexp_replace(COALESCE(_title, ''), '[[:cntrl:]]', ' ', 'g'));
BEGIN
  IF length(t) < 1 OR length(t) > 200 THEN
    RAISE EXCEPTION 'Titles must be 1-200 characters' USING ERRCODE = '22023';
  END IF;
  RETURN t;
END;
$$;

-- 10 MB of JSON. Images are stored inside the snapshot, so this is what limits them.
CREATE OR REPLACE FUNCTION private.office_check_size(_content jsonb)
RETURNS integer LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE n integer := octet_length(_content::text);
BEGIN
  IF jsonb_typeof(_content) <> 'object' THEN
    RAISE EXCEPTION 'Document content must be an object' USING ERRCODE = '22023';
  END IF;
  IF n > 10 * 1024 * 1024 THEN
    RAISE EXCEPTION 'This document is too large to save (over 10 MB). Remove some images or rows.' USING ERRCODE = '54000';
  END IF;
  RETURN n;
END;
$$;

-- Someone else holds a live edit lease.
CREATE OR REPLACE FUNCTION private.office_locked_by_other(_doc public.office_documents)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT _doc.editor_id IS NOT NULL AND _doc.editor_id <> auth.uid() AND _doc.editor_until > now()
$$;

-- Policies run as the caller, so they use the public wrapper (private.* is not granted).
-- ---------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------
ALTER TABLE public.office_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.office_document_contents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.office_document_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.office_document_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.office_document_opens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.office_documents, public.office_document_contents, public.office_document_members,
  public.office_document_versions, public.office_document_opens FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.office_documents, public.office_document_contents, public.office_document_members,
  public.office_document_opens TO authenticated;
-- History rows are listed without their (large) content; restoring goes through an RPC.
GRANT SELECT (id, document_id, version, size_bytes, saved_by, saved_at, created_at) ON public.office_document_versions TO authenticated;
GRANT ALL ON public.office_documents, public.office_document_contents, public.office_document_members,
  public.office_document_versions, public.office_document_opens TO service_role;

DROP POLICY IF EXISTS office_documents_select ON public.office_documents;
CREATE POLICY office_documents_select ON public.office_documents FOR SELECT TO authenticated
  USING (public.office_role(id) IS NOT NULL);

DROP POLICY IF EXISTS office_document_contents_select ON public.office_document_contents;
CREATE POLICY office_document_contents_select ON public.office_document_contents FOR SELECT TO authenticated
  USING (public.office_role(document_id) IS NOT NULL);

DROP POLICY IF EXISTS office_document_members_select ON public.office_document_members;
CREATE POLICY office_document_members_select ON public.office_document_members FOR SELECT TO authenticated
  USING (public.office_role(document_id) IS NOT NULL);

DROP POLICY IF EXISTS office_document_versions_select ON public.office_document_versions;
CREATE POLICY office_document_versions_select ON public.office_document_versions FOR SELECT TO authenticated
  USING (public.office_role(document_id) IN ('owner', 'manager', 'editor'));

DROP POLICY IF EXISTS office_document_opens_select ON public.office_document_opens;
CREATE POLICY office_document_opens_select ON public.office_document_opens FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- ---------------------------------------------------------------------
-- Reading
-- ---------------------------------------------------------------------
-- Everything the caller can see, with their role. Trashed ones only for owners and managers.
CREATE OR REPLACE FUNCTION public.get_my_office_documents()
RETURNS TABLE (
  id uuid, kind text, title text, owner_id uuid, drive_id uuid, drive_name text, folder_id uuid,
  everyone_role text, my_role text, shared boolean, version integer, size_bytes integer,
  created_at timestamptz, updated_at timestamptz, updated_by uuid, deleted_at timestamptz,
  last_opened_at timestamptz
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, d.kind, d.title, d.owner_id, d.drive_id, dr.name, d.folder_id,
         d.everyone_role, r.role,
         d.everyone_role <> 'none' OR EXISTS (SELECT 1 FROM public.office_document_members m WHERE m.document_id = d.id),
         d.version, d.size_bytes, d.created_at, d.updated_at, d.updated_by, d.deleted_at, o.opened_at
  FROM public.office_documents d
  CROSS JOIN LATERAL (SELECT private.office_role_for(d.id, auth.uid()) AS role) r
  LEFT JOIN public.drives dr ON dr.id = d.drive_id
  LEFT JOIN public.office_document_opens o ON o.document_id = d.id AND o.user_id = auth.uid()
  WHERE r.role IS NOT NULL
  ORDER BY COALESCE(o.opened_at, d.updated_at) DESC
$$;

-- The document, its content and the caller's role. Counts as opening it.
CREATE OR REPLACE FUNCTION public.office_open(_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r text := private.office_require(_id, 'viewer', 'open'); result jsonb;
BEGIN
  SELECT to_jsonb(d) - 'editor_until' - 'editor_id' || jsonb_build_object(
           'my_role', r,
           'content', c.content,
           'editor_id', CASE WHEN d.editor_until > now() THEN d.editor_id END,
           'drive_name', dr.name)
    INTO result
  FROM public.office_documents d
  JOIN public.office_document_contents c ON c.document_id = d.id
  LEFT JOIN public.drives dr ON dr.id = d.drive_id
  WHERE d.id = _id;
  IF (result->>'deleted_at') IS NOT NULL THEN
    RAISE EXCEPTION 'This document is in the trash' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.office_document_opens (user_id, document_id, opened_at)
  VALUES (auth.uid(), _id, now())
  ON CONFLICT (user_id, document_id) DO UPDATE SET opened_at = now();
  RETURN result;
END;
$$;

-- Cheap poll for open read-only views: has anything changed, and who is editing?
CREATE OR REPLACE FUNCTION public.office_status(_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE r text := private.office_require(_id, 'viewer', 'open');
BEGIN
  RETURN (SELECT jsonb_build_object(
      'version', d.version, 'title', d.title, 'updated_at', d.updated_at, 'updated_by', d.updated_by,
      'deleted', d.deleted_at IS NOT NULL, 'my_role', r,
      'editor_id', CASE WHEN d.editor_until > now() THEN d.editor_id END)
    FROM public.office_documents d WHERE d.id = _id);
END;
$$;

-- ---------------------------------------------------------------------
-- Creating and editing
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.office_create(
  _kind text, _title text, _drive_id uuid DEFAULT NULL, _folder_id uuid DEFAULT NULL, _content jsonb DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE new_id uuid; t text := private.office_clean_title(_title); body jsonb := COALESCE(_content, '{}'::jsonb); n integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.status = 'active') THEN
    RAISE EXCEPTION 'You can''t create documents' USING ERRCODE = '42501';
  END IF;
  IF _kind NOT IN ('doc', 'sheet') THEN
    RAISE EXCEPTION 'Unknown document type' USING ERRCODE = '22023';
  END IF;
  IF _folder_id IS NOT NULL AND _drive_id IS NULL THEN
    RAISE EXCEPTION 'A folder needs its drive' USING ERRCODE = '22023';
  END IF;
  IF _drive_id IS NOT NULL THEN
    IF NOT public.can_edit_drive(_drive_id) THEN
      RAISE EXCEPTION 'You can''t add documents to this drive' USING ERRCODE = '42501';
    END IF;
    PERFORM private.drive_assert_folder(_drive_id, _folder_id);
  END IF;
  n := private.office_check_size(body);
  INSERT INTO public.office_documents (kind, title, owner_id, drive_id, folder_id, size_bytes, updated_by)
  VALUES (_kind, t, auth.uid(), _drive_id, _folder_id, n, auth.uid()) RETURNING id INTO new_id;
  INSERT INTO public.office_document_contents (document_id, content) VALUES (new_id, body);
  INSERT INTO public.office_document_opens (user_id, document_id) VALUES (auth.uid(), new_id);
  RETURN new_id;
END;
$$;

-- Take or renew the edit lease. Returns who holds it afterwards.
CREATE OR REPLACE FUNCTION public.office_claim_edit(_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d public.office_documents;
BEGIN
  PERFORM private.office_require(_id, 'editor', 'edit');
  SELECT * INTO d FROM public.office_documents WHERE id = _id FOR UPDATE;
  IF d.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'This document is in the trash' USING ERRCODE = 'P0002';
  END IF;
  IF private.office_locked_by_other(d) THEN
    RETURN jsonb_build_object('granted', false, 'editor_id', d.editor_id, 'version', d.version);
  END IF;
  UPDATE public.office_documents SET editor_id = auth.uid(), editor_until = now() + interval '60 seconds'
   WHERE id = _id;
  RETURN jsonb_build_object('granted', true, 'editor_id', auth.uid(), 'version', d.version);
END;
$$;

CREATE OR REPLACE FUNCTION public.office_release_edit(_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE public.office_documents SET editor_id = NULL, editor_until = NULL
   WHERE id = _id AND editor_id = auth.uid()
$$;

-- Keeps the state about to be replaced, unless the same person saved one in the last ten minutes.
CREATE OR REPLACE FUNCTION private.office_snapshot(_doc public.office_documents, _always boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF _always OR _doc.updated_by IS DISTINCT FROM auth.uid() OR NOT EXISTS (
    SELECT 1 FROM public.office_document_versions v
     WHERE v.document_id = _doc.id AND v.created_at > now() - interval '10 minutes'
  ) THEN
    INSERT INTO public.office_document_versions (document_id, version, content, size_bytes, saved_by, saved_at)
    SELECT _doc.id, _doc.version, c.content, _doc.size_bytes, _doc.updated_by, _doc.updated_at
      FROM public.office_document_contents c WHERE c.document_id = _doc.id;
    -- Keep the newest 100.
    DELETE FROM public.office_document_versions v
     WHERE v.document_id = _doc.id
       AND v.id NOT IN (SELECT x.id FROM public.office_document_versions x WHERE x.document_id = _doc.id
                        ORDER BY x.created_at DESC, x.id DESC LIMIT 100);
  END IF;
END;
$$;

-- Saves new content. _base_version is the version the editor started from; NULL
-- overwrites whatever is there (after the person chose "keep mine").
-- Errors: 40001 changed since, 55P03 someone else is editing, 54000 too large.
CREATE OR REPLACE FUNCTION public.office_save(_id uuid, _content jsonb, _base_version integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d public.office_documents; n integer := private.office_check_size(_content);
BEGIN
  PERFORM private.office_require(_id, 'editor', 'edit');
  SELECT * INTO d FROM public.office_documents WHERE id = _id FOR UPDATE;
  IF d.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'This document is in the trash' USING ERRCODE = 'P0002';
  END IF;
  IF private.office_locked_by_other(d) THEN
    RAISE EXCEPTION 'Someone else is editing this document' USING ERRCODE = '55P03';
  END IF;
  IF _base_version IS NOT NULL AND d.version <> _base_version THEN
    RAISE EXCEPTION 'This document changed after you opened it' USING ERRCODE = '40001';
  END IF;
  PERFORM private.office_snapshot(d, false);
  UPDATE public.office_document_contents SET content = _content WHERE document_id = _id;
  UPDATE public.office_documents
     SET version = d.version + 1, size_bytes = n, updated_at = now(), updated_by = auth.uid(),
         editor_id = auth.uid(), editor_until = now() + interval '60 seconds'
   WHERE id = _id;
  RETURN d.version + 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.office_rename(_id uuid, _title text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE t text := private.office_clean_title(_title);
BEGIN
  PERFORM private.office_require(_id, 'editor', 'rename');
  UPDATE public.office_documents SET title = t WHERE id = _id AND deleted_at IS NULL;
END;
$$;

-- A new document owned by the caller, from the current content or an earlier version.
CREATE OR REPLACE FUNCTION public.office_copy(_id uuid, _title text, _version_id bigint DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d public.office_documents; body jsonb;
BEGIN
  PERFORM private.office_require(_id, CASE WHEN _version_id IS NULL THEN 'viewer' ELSE 'editor' END, 'copy');
  SELECT * INTO d FROM public.office_documents WHERE id = _id;
  IF _version_id IS NULL THEN
    SELECT content INTO body FROM public.office_document_contents WHERE document_id = _id;
  ELSE
    SELECT content INTO body FROM public.office_document_versions WHERE id = _version_id AND document_id = _id;
    IF body IS NULL THEN RAISE EXCEPTION 'Version not found' USING ERRCODE = 'P0002'; END IF;
  END IF;
  -- The copy stays private to the caller; it does not inherit the original's drive or sharing.
  RETURN public.office_create(d.kind, _title, NULL, NULL, body);
END;
$$;

CREATE OR REPLACE FUNCTION public.office_restore_version(_id uuid, _version_id bigint)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d public.office_documents; body jsonb; n integer;
BEGIN
  PERFORM private.office_require(_id, 'editor', 'edit');
  SELECT * INTO d FROM public.office_documents WHERE id = _id FOR UPDATE;
  IF d.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'This document is in the trash' USING ERRCODE = 'P0002';
  END IF;
  IF private.office_locked_by_other(d) THEN
    RAISE EXCEPTION 'Someone else is editing this document' USING ERRCODE = '55P03';
  END IF;
  SELECT content, size_bytes INTO body, n FROM public.office_document_versions WHERE id = _version_id AND document_id = _id;
  IF body IS NULL THEN RAISE EXCEPTION 'Version not found' USING ERRCODE = 'P0002'; END IF;
  -- The current state goes into the history first, so a restore can be undone.
  PERFORM private.office_snapshot(d, true);
  UPDATE public.office_document_contents SET content = body WHERE document_id = _id;
  UPDATE public.office_documents SET version = d.version + 1, size_bytes = n, updated_at = now(), updated_by = auth.uid()
   WHERE id = _id;
  RETURN d.version + 1;
END;
$$;

-- ---------------------------------------------------------------------
-- Sharing, filing, trash (owners and managers)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.office_set_everyone(_id uuid, _role text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM private.office_require(_id, 'manager', 'share');
  IF _role NOT IN ('none', 'viewer', 'editor') THEN
    RAISE EXCEPTION 'Unknown access level' USING ERRCODE = '22023';
  END IF;
  UPDATE public.office_documents SET everyone_role = _role WHERE id = _id;
END;
$$;

-- _role NULL removes the person.
CREATE OR REPLACE FUNCTION public.office_share(_id uuid, _user_id uuid, _role text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM private.office_require(_id, 'manager', 'share');
  IF _role IS NULL THEN
    DELETE FROM public.office_document_members WHERE document_id = _id AND user_id = _user_id;
    RETURN;
  END IF;
  IF _role NOT IN ('viewer', 'editor') THEN
    RAISE EXCEPTION 'Unknown access level' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = _user_id AND p.status = 'active') THEN
    RAISE EXCEPTION 'Only active people can be added' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.office_documents WHERE id = _id AND owner_id = _user_id) THEN
    RAISE EXCEPTION 'That person owns this document' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.office_document_members (document_id, user_id, role, added_by)
  VALUES (_id, _user_id, _role, auth.uid())
  ON CONFLICT (document_id, user_id) DO UPDATE SET role = EXCLUDED.role;
END;
$$;

-- File into a drive folder, or take out of drives (both NULL).
CREATE OR REPLACE FUNCTION public.office_move(_id uuid, _drive_id uuid, _folder_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM private.office_require(_id, 'manager', 'move');
  IF _folder_id IS NOT NULL AND _drive_id IS NULL THEN
    RAISE EXCEPTION 'A folder needs its drive' USING ERRCODE = '22023';
  END IF;
  IF _drive_id IS NOT NULL THEN
    IF NOT public.can_edit_drive(_drive_id) THEN
      RAISE EXCEPTION 'You can''t add documents to this drive' USING ERRCODE = '42501';
    END IF;
    PERFORM private.drive_assert_folder(_drive_id, _folder_id);
  ELSIF NOT EXISTS (SELECT 1 FROM public.office_documents WHERE id = _id AND owner_id IS NOT NULL) THEN
    RAISE EXCEPTION 'This document has no owner, so it has to stay in a drive' USING ERRCODE = '23514';
  END IF;
  UPDATE public.office_documents SET drive_id = _drive_id, folder_id = _folder_id WHERE id = _id AND deleted_at IS NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.office_trash(_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM private.office_require(_id, 'manager', 'delete');
  UPDATE public.office_documents
     SET deleted_at = now(), deleted_by = auth.uid(), editor_id = NULL, editor_until = NULL
   WHERE id = _id AND deleted_at IS NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.office_restore(_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM private.office_require(_id, 'manager', 'restore');
  UPDATE public.office_documents SET deleted_at = NULL, deleted_by = NULL WHERE id = _id;
END;
$$;

-- Only from the trash.
CREATE OR REPLACE FUNCTION public.office_delete_forever(_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM private.office_require(_id, 'manager', 'delete');
  DELETE FROM public.office_documents WHERE id = _id AND deleted_at IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Move it to the trash first' USING ERRCODE = '23514';
  END IF;
END;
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
      (n.nspname = 'private' AND p.proname LIKE 'office\_%')
      OR (n.nspname = 'public' AND (p.proname LIKE 'office\_%' OR p.proname = 'get_my_office_documents')))
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.nspname = 'public' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f.sig);
    END IF;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
