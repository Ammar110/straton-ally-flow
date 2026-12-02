-- Checks for 20261205120001_office.sql. Every line must say PASS.
-- Rolls itself back, but never run it on production.
BEGIN;
CREATE TEMP TABLE r (n serial, check_name text, passed boolean);
CREATE TEMP TABLE ids (k text PRIMARY KEY, v uuid DEFAULT gen_random_uuid());
CREATE TEMP TABLE got (k text PRIMARY KEY, v text);
GRANT ALL ON r, ids, got TO authenticated, anon, service_role;
GRANT ALL ON SEQUENCE r_n_seq TO authenticated, anon, service_role;

-- own: owner, ed: shared editor, vw: shared viewer, emp: any employee, out: active but not an employee,
-- off: deactivated, adm: admin, dv/de: viewer/editor of the team drive, gone: an owner whose account is deleted.
INSERT INTO ids (k) VALUES ('own'), ('ed'), ('vw'), ('emp'), ('out'), ('off'), ('adm'), ('dv'), ('de'), ('gone'), ('drv'), ('drv2');
INSERT INTO auth.users (id, email) SELECT v, k || '-office@example.test' FROM ids WHERE k NOT IN ('drv', 'drv2');
INSERT INTO public.profiles (id, email, full_name) SELECT v, k || '-office@example.test', k FROM ids WHERE k NOT IN ('drv', 'drv2') ON CONFLICT (id) DO NOTHING;
INSERT INTO public.employees (user_id, employee_id, designation, joining_date)
  SELECT v, 'OFFICECHK-' || k, 'Tester', current_date FROM ids WHERE k NOT IN ('out', 'drv', 'drv2');
INSERT INTO public.user_roles (user_id, role) SELECT v, 'admin' FROM ids WHERE k = 'adm' ON CONFLICT DO NOTHING;
INSERT INTO public.drives (id, name, default_role, created_by) SELECT v, 'Office check drive', 'none', NULL FROM ids WHERE k = 'drv';
INSERT INTO public.drives (id, name, default_role, created_by) SELECT v, 'Office check drive 2', 'none', NULL FROM ids WHERE k = 'drv2';
INSERT INTO public.drive_members (drive_id, user_id, role) VALUES
  ((SELECT v FROM ids WHERE k = 'drv'), (SELECT v FROM ids WHERE k = 'dv'), 'viewer'),
  ((SELECT v FROM ids WHERE k = 'drv'), (SELECT v FROM ids WHERE k = 'de'), 'editor'),
  ((SELECT v FROM ids WHERE k = 'drv'), (SELECT v FROM ids WHERE k = 'own'), 'editor');
UPDATE public.profiles SET status = 'inactive' WHERE id = (SELECT v FROM ids WHERE k = 'off');

CREATE FUNCTION pg_temp.i(_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM ids WHERE k = _k $$;
CREATE FUNCTION pg_temp.g(_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v::uuid FROM got WHERE k = _k $$;
CREATE FUNCTION pg_temp.act(_k text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN pg_temp.i(_k) IS NOT NULL THEN json_build_object('sub', pg_temp.i(_k), 'role', 'authenticated')::text ELSE '{}' END, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(pg_temp.i(_k)::text, ''), true);
END $$;
CREATE FUNCTION pg_temp.expect(_name text, _sql text, _state text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE st text := 'ok'; msg text := '';
BEGIN
  BEGIN EXECUTE _sql; EXCEPTION WHEN OTHERS THEN st := SQLSTATE; msg := SQLERRM; END;
  INSERT INTO r (check_name, passed) VALUES (_name || CASE WHEN st = _state THEN '' ELSE ' [got ' || st || ' ' || msg || ']' END, st = _state);
END $$;
CREATE FUNCTION pg_temp.is_true(_name text, _sql text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  EXECUTE _sql INTO ok;
  INSERT INTO r (check_name, passed) VALUES (_name, COALESCE(ok, false));
EXCEPTION WHEN OTHERS THEN INSERT INTO r (check_name, passed) VALUES (_name || ' [' || SQLERRM || ']', false);
END $$;
-- Documents the current caller can see through RLS.
CREATE FUNCTION pg_temp.sees(_doc text) RETURNS boolean LANGUAGE sql AS
  $$ SELECT EXISTS (SELECT 1 FROM public.office_documents WHERE id = pg_temp.g(_doc)) $$;
CREATE FUNCTION pg_temp.reads(_doc text) RETURNS boolean LANGUAGE sql AS
  $$ SELECT EXISTS (SELECT 1 FROM public.office_document_contents WHERE document_id = pg_temp.g(_doc)) $$;
CREATE FUNCTION pg_temp.version(_doc text) RETURNS integer LANGUAGE sql SECURITY DEFINER AS
  $$ SELECT version FROM public.office_documents WHERE id = pg_temp.g(_doc) $$;
CREATE FUNCTION pg_temp.release(_doc text) RETURNS void LANGUAGE sql SECURITY DEFINER AS
  $$ UPDATE public.office_documents SET editor_id = NULL, editor_until = NULL WHERE id = pg_temp.g(_doc) $$;

SET LOCAL ROLE authenticated;

-- ------------------------------------------------------------ creating, opening, saving
SELECT pg_temp.act('own');
INSERT INTO got SELECT 'doc', public.office_create('doc', '  Plan  ', NULL, NULL, '{"id":"x","body":{"dataStream":"Hi\r\n"}}'::jsonb);
INSERT INTO got SELECT 'sheet', public.office_create('sheet', 'Budget');
SELECT pg_temp.is_true('the owner creates a doc and a sheet; titles are trimmed',
  $q$SELECT (SELECT title FROM public.office_documents WHERE id = pg_temp.g('doc')) = 'Plan' AND pg_temp.sees('sheet')$q$);
SELECT pg_temp.is_true('the owner opens it with its content and role',
  $q$SELECT (o->>'my_role') = 'owner' AND (o->'content'->'body'->>'dataStream') = E'Hi\r\n' FROM public.office_open(pg_temp.g('doc')) o$q$);
SELECT pg_temp.is_true('it is in the owner''s list as recently opened',
  $q$SELECT last_opened_at IS NOT NULL AND my_role = 'owner' AND NOT shared FROM public.get_my_office_documents() WHERE id = pg_temp.g('doc')$q$);
SELECT pg_temp.is_true('the owner gets the edit lease', $q$SELECT (public.office_claim_edit(pg_temp.g('doc'))->>'granted')::boolean$q$);
SELECT pg_temp.is_true('a save from version 1 makes version 2', $q$SELECT public.office_save(pg_temp.g('doc'), '{"v":2}', 1) = 2$q$);
SELECT pg_temp.is_true('and the content is the new one', $q$SELECT content = '{"v":2}' FROM public.office_document_contents WHERE document_id = pg_temp.g('doc')$q$);
SELECT pg_temp.expect('a save from a stale version is refused', $q$SELECT public.office_save(pg_temp.g('doc'), '{"v":"stale"}', 1)$q$, '40001');
SELECT pg_temp.is_true('"keep mine" (no base version) overwrites', $q$SELECT public.office_save(pg_temp.g('doc'), '{"v":3}', NULL) = 3$q$);
SELECT pg_temp.expect('content must be an object', $q$SELECT public.office_save(pg_temp.g('doc'), '[1]', 3)$q$, '22023');
SELECT pg_temp.expect('content over 10 MB is refused', $q$SELECT public.office_save(pg_temp.g('doc'), jsonb_build_object('x', repeat('a', 11000000)), 3)$q$, '54000');
SELECT pg_temp.expect('blank titles are refused', $q$SELECT public.office_rename(pg_temp.g('doc'), '   ')$q$, '22023');
SELECT pg_temp.expect('unknown kinds are refused', $q$SELECT public.office_create('slides', 'X')$q$, '22023');
SELECT pg_temp.expect('the browser cannot write the tables directly', $q$UPDATE public.office_documents SET title = 'hack' WHERE id = pg_temp.g('doc')$q$, '42501');
SELECT pg_temp.expect('nor insert content', $q$INSERT INTO public.office_document_contents (document_id, content) VALUES (gen_random_uuid(), '{}')$q$, '42501');
SELECT pg_temp.expect('nor add members', $q$INSERT INTO public.office_document_members (document_id, user_id, role) VALUES (pg_temp.g('doc'), pg_temp.i('emp'), 'editor')$q$, '42501');

-- ------------------------------------------------------------ strangers
SELECT pg_temp.act('emp');
SELECT pg_temp.is_true('another employee cannot see a private document', $q$SELECT NOT pg_temp.sees('doc') AND NOT pg_temp.reads('doc')$q$);
SELECT pg_temp.is_true('nor list it', $q$SELECT NOT EXISTS (SELECT 1 FROM public.get_my_office_documents() WHERE id = pg_temp.g('doc'))$q$);
SELECT pg_temp.expect('nor open it', $q$SELECT public.office_open(pg_temp.g('doc'))$q$, 'P0002');
SELECT pg_temp.expect('nor save it', $q$SELECT public.office_save(pg_temp.g('doc'), '{}', NULL)$q$, 'P0002');
SELECT pg_temp.expect('nor share it with themselves', $q$SELECT public.office_share(pg_temp.g('doc'), pg_temp.i('emp'), 'editor')$q$, 'P0002');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.act('nobody');
SELECT pg_temp.expect('signed-out visitors cannot call the functions', $q$SELECT public.office_open(pg_temp.g('doc'))$q$, '42501');
SELECT pg_temp.expect('nor read the tables', $q$SELECT 1 FROM public.office_documents$q$, '42501');
RESET ROLE;
SET LOCAL ROLE authenticated;

-- ------------------------------------------------------------ sharing with people
SELECT pg_temp.act('own');
SELECT pg_temp.expect('the owner shares with a viewer', $q$SELECT public.office_share(pg_temp.g('doc'), pg_temp.i('vw'), 'viewer')$q$, 'ok');
SELECT pg_temp.expect('and an editor', $q$SELECT public.office_share(pg_temp.g('doc'), pg_temp.i('ed'), 'editor')$q$, 'ok');
SELECT pg_temp.expect('not with a deactivated person', $q$SELECT public.office_share(pg_temp.g('doc'), pg_temp.i('off'), 'viewer')$q$, '23514');
SELECT pg_temp.expect('not with the owner', $q$SELECT public.office_share(pg_temp.g('doc'), pg_temp.i('own'), 'viewer')$q$, '23514');
SELECT pg_temp.expect('not with a made-up level', $q$SELECT public.office_share(pg_temp.g('doc'), pg_temp.i('vw'), 'owner')$q$, '22023');
SELECT pg_temp.is_true('the list says it is shared', $q$SELECT shared FROM public.get_my_office_documents() WHERE id = pg_temp.g('doc')$q$);

SELECT pg_temp.act('vw');
SELECT pg_temp.is_true('the viewer sees and reads it', $q$SELECT pg_temp.sees('doc') AND pg_temp.reads('doc')$q$);
SELECT pg_temp.is_true('and opens it as a viewer', $q$SELECT (public.office_open(pg_temp.g('doc'))->>'my_role') = 'viewer'$q$);
SELECT pg_temp.expect('but cannot save', $q$SELECT public.office_save(pg_temp.g('doc'), '{}', NULL)$q$, '42501');
SELECT pg_temp.expect('nor take the edit lease', $q$SELECT public.office_claim_edit(pg_temp.g('doc'))$q$, '42501');
SELECT pg_temp.expect('nor rename', $q$SELECT public.office_rename(pg_temp.g('doc'), 'Mine')$q$, '42501');
SELECT pg_temp.expect('nor share', $q$SELECT public.office_share(pg_temp.g('doc'), pg_temp.i('emp'), 'viewer')$q$, '42501');
SELECT pg_temp.expect('nor trash', $q$SELECT public.office_trash(pg_temp.g('doc'))$q$, '42501');
SELECT pg_temp.is_true('nor see its history', $q$SELECT NOT EXISTS (SELECT 1 FROM public.office_document_versions WHERE document_id = pg_temp.g('doc'))$q$);
SELECT pg_temp.is_true('sees who it is shared with', $q$SELECT count(*) = 2 FROM public.office_document_members WHERE document_id = pg_temp.g('doc')$q$);
INSERT INTO got SELECT 'copy', public.office_copy(pg_temp.g('doc'), 'Copy of Plan');
SELECT pg_temp.is_true('can make a private copy of it', $q$SELECT owner_id = pg_temp.i('vw') AND everyone_role = 'none' AND drive_id IS NULL FROM public.office_documents WHERE id = pg_temp.g('copy')$q$);

-- ------------------------------------------------------------ one editor at a time
SELECT pg_temp.act('ed');
SELECT pg_temp.is_true('the editor opens it as an editor', $q$SELECT (public.office_open(pg_temp.g('doc'))->>'my_role') = 'editor'$q$);
SELECT pg_temp.is_true('while the owner holds the lease, the editor does not get it',
  $q$SELECT NOT (c->>'granted')::boolean AND (c->>'editor_id')::uuid = pg_temp.i('own') FROM public.office_claim_edit(pg_temp.g('doc')) c$q$);
SELECT pg_temp.expect('and cannot save over the owner', $q$SELECT public.office_save(pg_temp.g('doc'), '{"v":"ed"}', NULL)$q$, '55P03');
SELECT pg_temp.is_true('status shows who is editing', $q$SELECT (s->>'editor_id')::uuid = pg_temp.i('own') AND (s->>'version')::int = 3 FROM public.office_status(pg_temp.g('doc')) s$q$);
SELECT pg_temp.act('ed');
SELECT pg_temp.expect('releasing someone else''s lease does nothing', $q$SELECT public.office_release_edit(pg_temp.g('doc'))$q$, 'ok');
SELECT pg_temp.act('own');
SELECT pg_temp.expect('the owner releases it', $q$SELECT public.office_release_edit(pg_temp.g('doc'))$q$, 'ok');
SELECT pg_temp.act('ed');
SELECT pg_temp.is_true('now the editor gets it', $q$SELECT (public.office_claim_edit(pg_temp.g('doc'))->>'granted')::boolean$q$);
SELECT pg_temp.is_true('and saves', $q$SELECT public.office_save(pg_temp.g('doc'), '{"v":4}', 3) = 4$q$);
SELECT pg_temp.is_true('which kept the owner''s version 3 in the history (another author)',
  $q$SELECT EXISTS (SELECT 1 FROM public.office_document_versions WHERE document_id = pg_temp.g('doc') AND version = 3 AND saved_by = pg_temp.i('own'))$q$);
SELECT pg_temp.is_true('a second save within ten minutes adds no history row',
  $q$SELECT public.office_save(pg_temp.g('doc'), '{"v":5}', 4) = 5 AND (SELECT count(*) FROM public.office_document_versions WHERE document_id = pg_temp.g('doc') AND version = 4) = 0$q$);
SELECT pg_temp.expect('the editor renames', $q$SELECT public.office_rename(pg_temp.g('doc'), 'Plan v2')$q$, 'ok');
SELECT pg_temp.expect('but cannot share', $q$SELECT public.office_share(pg_temp.g('doc'), pg_temp.i('emp'), 'viewer')$q$, '42501');
SELECT pg_temp.expect('nor open it to everyone', $q$SELECT public.office_set_everyone(pg_temp.g('doc'), 'viewer')$q$, '42501');
SELECT pg_temp.expect('nor trash it', $q$SELECT public.office_trash(pg_temp.g('doc'))$q$, '42501');
SELECT pg_temp.expect('nor move it into a drive', $q$SELECT public.office_move(pg_temp.g('doc'), pg_temp.i('drv'), NULL)$q$, '42501');
INSERT INTO got SELECT 'v3', id::text FROM public.office_document_versions WHERE document_id = pg_temp.g('doc') AND version = 3;
SELECT pg_temp.is_true('the editor restores version 3', $q$SELECT public.office_restore_version(pg_temp.g('doc'), (SELECT v::bigint FROM got WHERE k = 'v3')) = 6$q$);
SELECT pg_temp.is_true('the content is version 3 again', $q$SELECT content = '{"v":3}' FROM public.office_document_contents WHERE document_id = pg_temp.g('doc')$q$);
SELECT pg_temp.is_true('and version 5 is in the history, so the restore can be undone',
  $q$SELECT EXISTS (SELECT 1 FROM public.office_document_versions WHERE document_id = pg_temp.g('doc') AND version = 5 AND size_bytes > 0)$q$);
SELECT pg_temp.expect('history content is not readable directly', $q$SELECT content FROM public.office_document_versions LIMIT 1$q$, '42501');
SELECT pg_temp.release('doc');

-- ------------------------------------------------------------ everyone at the company
SELECT pg_temp.act('own');
SELECT pg_temp.expect('the owner opens it to everyone as viewers', $q$SELECT public.office_set_everyone(pg_temp.g('doc'), 'viewer')$q$, 'ok');
SELECT pg_temp.act('emp');
SELECT pg_temp.is_true('every employee can now read it', $q$SELECT pg_temp.sees('doc') AND pg_temp.reads('doc')$q$);
SELECT pg_temp.expect('but not save it', $q$SELECT public.office_save(pg_temp.g('doc'), '{}', NULL)$q$, '42501');
SELECT pg_temp.act('out');
SELECT pg_temp.is_true('accounts that are not employees cannot', $q$SELECT NOT pg_temp.sees('doc')$q$);
SELECT pg_temp.act('own');
SELECT pg_temp.expect('the owner makes everyone an editor', $q$SELECT public.office_set_everyone(pg_temp.g('doc'), 'editor')$q$, 'ok');
SELECT pg_temp.act('emp');
SELECT pg_temp.is_true('now an employee can save', $q$SELECT public.office_save(pg_temp.g('doc'), '{"v":"emp"}', NULL) > 6$q$);
SELECT pg_temp.release('doc');
SELECT pg_temp.act('own');
SELECT pg_temp.expect('and back to private', $q$SELECT public.office_set_everyone(pg_temp.g('doc'), 'none')$q$, 'ok');
SELECT pg_temp.act('emp');
SELECT pg_temp.is_true('which hides it again', $q$SELECT NOT pg_temp.sees('doc')$q$);
SELECT pg_temp.act('vw');
SELECT pg_temp.is_true('people it is shared with keep their access', $q$SELECT pg_temp.sees('doc')$q$);
SELECT pg_temp.act('own');
SELECT pg_temp.expect('the owner removes the viewer', $q$SELECT public.office_share(pg_temp.g('doc'), pg_temp.i('vw'), NULL)$q$, 'ok');
SELECT pg_temp.act('vw');
SELECT pg_temp.is_true('who loses access', $q$SELECT NOT pg_temp.sees('doc')$q$);

-- ------------------------------------------------------------ deactivated people
RESET ROLE;
SELECT pg_temp.act('nobody');
UPDATE public.profiles SET status = 'inactive' WHERE id = pg_temp.i('ed');
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('ed');
SELECT pg_temp.is_true('a deactivated editor has no access', $q$SELECT NOT pg_temp.sees('doc') AND NOT pg_temp.reads('doc')$q$);
SELECT pg_temp.expect('and cannot save', $q$SELECT public.office_save(pg_temp.g('doc'), '{}', NULL)$q$, 'P0002');
RESET ROLE;
SELECT pg_temp.act('nobody');
UPDATE public.profiles SET status = 'active' WHERE id = pg_temp.i('ed');
SET LOCAL ROLE authenticated;

-- ------------------------------------------------------------ documents in a drive
SELECT pg_temp.act('own');
SELECT pg_temp.expect('the owner files the sheet in a drive they edit', $q$SELECT public.office_move(pg_temp.g('sheet'), pg_temp.i('drv'), NULL)$q$, 'ok');
SELECT pg_temp.expect('not in a drive they are not in', $q$SELECT public.office_move(pg_temp.g('sheet'), pg_temp.i('drv2'), NULL)$q$, '42501');
SELECT pg_temp.expect('not in a folder of another drive', $q$SELECT public.office_move(pg_temp.g('sheet'), pg_temp.i('drv'), gen_random_uuid())$q$, 'P0002');
SELECT pg_temp.act('dv');
SELECT pg_temp.is_true('a drive viewer sees it as a viewer', $q$SELECT (public.office_open(pg_temp.g('sheet'))->>'my_role') = 'viewer'$q$);
SELECT pg_temp.expect('and cannot save', $q$SELECT public.office_save(pg_temp.g('sheet'), '{}', NULL)$q$, '42501');
SELECT pg_temp.act('de');
SELECT pg_temp.is_true('a drive editor manages it', $q$SELECT (public.office_open(pg_temp.g('sheet'))->>'my_role') = 'manager'$q$);
SELECT pg_temp.is_true('and can save', $q$SELECT public.office_save(pg_temp.g('sheet'), '{"s":1}', NULL) = 2$q$);
SELECT pg_temp.release('sheet');
SELECT pg_temp.expect('and share', $q$SELECT public.office_share(pg_temp.g('sheet'), pg_temp.i('emp'), 'viewer')$q$, 'ok');
SELECT pg_temp.expect('and create documents straight into the drive', $q$INSERT INTO got SELECT 'indrive', public.office_create('doc', 'Team notes', pg_temp.i('drv'))$q$, 'ok');
SELECT pg_temp.act('emp');
SELECT pg_temp.expect('a non-member cannot create into the drive', $q$SELECT public.office_create('doc', 'Sneaky', pg_temp.i('drv'))$q$, '42501');
SELECT pg_temp.act('dv');
SELECT pg_temp.expect('nor can a drive viewer', $q$SELECT public.office_create('doc', 'Sneaky', pg_temp.i('drv'))$q$, '42501');
SELECT pg_temp.is_true('the drive viewer sees the team doc but not the owner''s private doc', $q$SELECT pg_temp.sees('indrive') AND NOT pg_temp.sees('doc')$q$);

-- ------------------------------------------------------------ trash
SELECT pg_temp.act('de');
SELECT pg_temp.expect('the drive editor trashes the sheet', $q$SELECT public.office_trash(pg_temp.g('sheet'))$q$, 'ok');
SELECT pg_temp.act('dv');
SELECT pg_temp.is_true('viewers no longer see it', $q$SELECT NOT pg_temp.sees('sheet')$q$);
SELECT pg_temp.act('emp');
SELECT pg_temp.is_true('nor do people it was shared with', $q$SELECT NOT pg_temp.sees('sheet')$q$);
SELECT pg_temp.act('own');
SELECT pg_temp.is_true('the owner sees it in the trash', $q$SELECT deleted_at IS NOT NULL FROM public.get_my_office_documents() WHERE id = pg_temp.g('sheet')$q$);
SELECT pg_temp.expect('trashed documents do not open', $q$SELECT public.office_open(pg_temp.g('sheet'))$q$, 'P0002');
SELECT pg_temp.expect('nor save', $q$SELECT public.office_save(pg_temp.g('sheet'), '{}', NULL)$q$, 'P0002');
SELECT pg_temp.expect('the owner restores it', $q$SELECT public.office_restore(pg_temp.g('sheet'))$q$, 'ok');
SELECT pg_temp.act('dv');
SELECT pg_temp.is_true('viewers see it again', $q$SELECT pg_temp.sees('sheet')$q$);
SELECT pg_temp.act('own');
SELECT pg_temp.expect('deleting forever needs the trash first', $q$SELECT public.office_delete_forever(pg_temp.g('sheet'))$q$, '23514');
SELECT pg_temp.expect('trash', $q$SELECT public.office_trash(pg_temp.g('sheet'))$q$, 'ok');
SELECT pg_temp.expect('then delete forever', $q$SELECT public.office_delete_forever(pg_temp.g('sheet'))$q$, 'ok');
RESET ROLE;
SELECT pg_temp.is_true('which removes the content, sharing and history', $q$SELECT NOT EXISTS (SELECT 1 FROM public.office_document_contents WHERE document_id = pg_temp.g('sheet'))
  AND NOT EXISTS (SELECT 1 FROM public.office_document_members WHERE document_id = pg_temp.g('sheet'))
  AND NOT EXISTS (SELECT 1 FROM public.office_document_versions WHERE document_id = pg_temp.g('sheet'))$q$);
SET LOCAL ROLE authenticated;

-- ------------------------------------------------------------ owners who leave
SELECT pg_temp.act('gone');
INSERT INTO got SELECT 'orphan', public.office_create('doc', 'Left behind');
RESET ROLE;
SELECT pg_temp.act('nobody');
DELETE FROM auth.users WHERE id = pg_temp.i('gone');
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('adm');
SELECT pg_temp.is_true('an admin manages a document whose owner was deleted', $q$SELECT (public.office_open(pg_temp.g('orphan'))->>'my_role') = 'manager'$q$);
SELECT pg_temp.expect('it cannot leave drives without an owner', $q$SELECT public.office_move(pg_temp.g('orphan'), NULL, NULL)$q$, '23514');
SELECT pg_temp.act('adm');
SELECT pg_temp.is_true('admins have no access to other people''s private documents', $q$SELECT NOT pg_temp.sees('doc')$q$);

RESET ROLE;
SELECT n, CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END AS result, check_name FROM r ORDER BY n;
ROLLBACK;
