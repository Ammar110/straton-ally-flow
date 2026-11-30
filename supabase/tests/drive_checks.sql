-- Shared Drive access checks. Run against a COPY of the database, never production.
-- Plain SQL (no psql meta-commands). Creates throwaway users; everything is rolled back.
-- The last SELECT prints PASS/FAIL per check.
BEGIN;

CREATE TEMP TABLE r (n serial, check_name text, passed boolean);
CREATE TEMP TABLE ids (k text PRIMARY KEY, v uuid);
CREATE TEMP TABLE vals (k text PRIMARY KEY, v text);
GRANT ALL ON r, ids, vals TO authenticated, anon, service_role;
GRANT ALL ON SEQUENCE r_n_seq TO authenticated, anon, service_role;

INSERT INTO ids SELECT k, gen_random_uuid() FROM unnest(ARRAY['adm','mgr','a','b','out','off']) k;
INSERT INTO auth.users (id, email) SELECT v, k || '-drivecheck@stratonally.com' FROM ids;
INSERT INTO public.profiles (id, email, full_name)
  SELECT v, k || '-drivecheck@stratonally.com', k FROM ids ON CONFLICT (id) DO NOTHING;
UPDATE public.profiles SET status = 'inactive' WHERE id = (SELECT v FROM ids WHERE k = 'off');
INSERT INTO public.user_roles (user_id, role) SELECT v, 'admin' FROM ids WHERE k = 'adm' ON CONFLICT DO NOTHING;
-- "out" has a login but no employee record.
INSERT INTO public.employees (user_id, employee_id, designation, joining_date)
  SELECT v, 'DRVCHK-' || k, 'Tester', current_date FROM ids WHERE k <> 'out';
INSERT INTO public.user_roles (user_id, role) SELECT v, 'manager' FROM ids WHERE k = 'mgr' ON CONFLICT DO NOTHING;
INSERT INTO ids SELECT 'company', id FROM public.drives WHERE is_company;
INSERT INTO ids VALUES ('team', gen_random_uuid());

CREATE FUNCTION pg_temp.act(_k text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN EXISTS (SELECT 1 FROM ids WHERE k = _k)
    THEN json_build_object('sub', (SELECT v FROM ids WHERE k = _k), 'role', 'authenticated')::text ELSE '{}' END, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE((SELECT v::text FROM ids WHERE k = _k), ''), true);
END $$;
-- Runs a statement and records whether it ended with an expected SQLSTATE ('ok' = must succeed, '|' separates).
CREATE FUNCTION pg_temp.expect(_name text, _sql text, _state text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE got text := 'ok'; msg text := '';
BEGIN
  BEGIN EXECUTE _sql; EXCEPTION WHEN OTHERS THEN got := SQLSTATE; msg := SQLERRM; END;
  INSERT INTO r (check_name, passed)
  VALUES (_name || CASE WHEN got = ANY (string_to_array(_state, '|')) THEN '' ELSE ' [got ' || got || ' ' || msg || ']' END, got = ANY (string_to_array(_state, '|')));
END $$;
-- Records whether a boolean query is true.
CREATE FUNCTION pg_temp.is_true(_name text, _sql text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  EXECUTE _sql INTO ok;
  INSERT INTO r (check_name, passed) VALUES (_name, COALESCE(ok, false));
EXCEPTION WHEN OTHERS THEN
  INSERT INTO r (check_name, passed) VALUES (_name || ' [' || SQLERRM || ']', false);
END $$;
CREATE FUNCTION pg_temp.i(_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM ids WHERE k = _k $$;
CREATE FUNCTION pg_temp.tok() RETURNS text LANGUAGE sql AS $$
  SELECT encode(sha256(convert_to(v, 'UTF8')), 'hex') FROM vals WHERE k = 'tok' $$;

-- ------------------------------------------------------------ company drive
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
SELECT pg_temp.is_true('member views the company drive', $q$SELECT public.drive_role(pg_temp.i('company')) = 'viewer'$q$);
SELECT pg_temp.expect('viewer cannot create a folder', $q$SELECT public.drive_create_folder(pg_temp.i('company'), NULL, 'x')$q$, '42501');
SELECT pg_temp.expect('member cannot create a drive', $q$INSERT INTO public.drives (name, created_by) VALUES ('nope', auth.uid())$q$, '42501');
SELECT pg_temp.expect('member cannot add themselves as editor', $q$INSERT INTO public.drive_members (drive_id, user_id, role) VALUES (pg_temp.i('company'), auth.uid(), 'editor')$q$, '42501');
SELECT pg_temp.expect('browser cannot insert files', $q$INSERT INTO public.drive_files (drive_id, name, size_bytes) VALUES (pg_temp.i('company'), 'x', 1)$q$, '42501');
SELECT pg_temp.expect('browser cannot update folders', $q$UPDATE public.drive_folders SET name = 'x'$q$, '42501');
SELECT pg_temp.expect('browser cannot read file locations', $q$SELECT * FROM private.drive_file_locations$q$, '42501');
SELECT pg_temp.expect('browser cannot read share hashes', $q$SELECT token_hash FROM public.drive_shares$q$, '42501');
SELECT pg_temp.expect('browser cannot call server functions', $q$SELECT public.drive_server_open_file(auth.uid(), gen_random_uuid())$q$, '42501');
SELECT pg_temp.expect('browser cannot call private helpers', $q$SELECT private.drive_role_for(pg_temp.i('company'), auth.uid())$q$, '42501');
SELECT pg_temp.act('out');
SELECT pg_temp.is_true('login without an employee record has no access', $q$SELECT public.drive_role(pg_temp.i('company')) IS NULL$q$);
SELECT pg_temp.act('off');
SELECT pg_temp.is_true('deactivated person has no access', $q$SELECT public.drive_role(pg_temp.i('company')) IS NULL AND NOT EXISTS (SELECT 1 FROM public.drives)$q$);
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.expect('signed-out visitor cannot list drives', $q$SELECT * FROM public.drives$q$, '42501');
SELECT pg_temp.expect('signed-out visitor cannot call get_my_drives', $q$SELECT * FROM public.get_my_drives()$q$, '42501');
SELECT pg_temp.expect('signed-out visitor cannot call server functions', $q$SELECT public.drive_server_open_share('x')$q$, '42501');
RESET ROLE;

-- ------------------------------------------------------------ team drive
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('mgr');
SELECT pg_temp.expect('manager creates a team drive', $q$INSERT INTO public.drives (id, name, created_by) VALUES (pg_temp.i('team'), 'Finance', auth.uid())$q$, 'ok');
SELECT pg_temp.is_true('creator becomes drive manager', $q$SELECT public.drive_role(pg_temp.i('team')) = 'manager'$q$);
SELECT pg_temp.expect('manager cannot create a second company drive', $q$INSERT INTO public.drives (name, is_company, created_by) VALUES ('x', true, auth.uid())$q$, '42501');
SELECT pg_temp.is_true('manager is only a viewer of the company drive', $q$SELECT public.drive_role(pg_temp.i('company')) = 'viewer'$q$);
SELECT pg_temp.expect('add editor', $q$INSERT INTO public.drive_members (drive_id, user_id, role) VALUES (pg_temp.i('team'), pg_temp.i('a'), 'editor')$q$, 'ok');
SELECT pg_temp.expect('cannot add a deactivated person', $q$INSERT INTO public.drive_members (drive_id, user_id, role) VALUES (pg_temp.i('team'), pg_temp.i('off'), 'viewer')$q$, '23514');
UPDATE public.drives SET is_company = true WHERE id = pg_temp.i('team');
SELECT pg_temp.is_true('is_company cannot be changed', $q$SELECT NOT is_company FROM public.drives WHERE id = pg_temp.i('team')$q$);
SELECT pg_temp.act('a');
SELECT pg_temp.expect('editor promotion attempt runs but matches nothing', $q$UPDATE public.drive_members SET role = 'manager' WHERE user_id = auth.uid()$q$, 'ok');
SELECT pg_temp.is_true('editor cannot promote themselves', $q$SELECT public.drive_role(pg_temp.i('team')) = 'editor'$q$);
SELECT pg_temp.act('b');
SELECT pg_temp.is_true('non-member cannot see the team drive', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drives WHERE id = pg_temp.i('team')) AND NOT EXISTS (SELECT 1 FROM public.get_my_drives() WHERE id = pg_temp.i('team'))$q$);
SELECT pg_temp.expect('non-member cannot add folders', $q$SELECT public.drive_create_folder(pg_temp.i('team'), NULL, 'x')$q$, '42501');
SELECT pg_temp.act('adm');
SELECT pg_temp.is_true('admin manages every drive', $q$SELECT public.drive_role(pg_temp.i('team')) = 'manager'$q$);

-- ------------------------------------------------------------ folders
SELECT pg_temp.act('a');
INSERT INTO ids SELECT 'f1', public.drive_create_folder(pg_temp.i('team'), NULL, '  Reports  ');
INSERT INTO ids SELECT 'f2', public.drive_create_folder(pg_temp.i('team'), pg_temp.i('f1'), '2026');
INSERT INTO ids SELECT 'f3', public.drive_create_folder(pg_temp.i('team'), pg_temp.i('f2'), 'Q4');
SELECT pg_temp.is_true('folder names are trimmed', $q$SELECT name = 'Reports' FROM public.drive_folders WHERE id = pg_temp.i('f1')$q$);
SELECT pg_temp.expect('slashes rejected in names', $q$SELECT public.drive_create_folder(pg_temp.i('team'), NULL, 'a/b')$q$, '22023');
SELECT pg_temp.expect('empty names rejected', $q$SELECT public.drive_rename('folder', pg_temp.i('f1'), '   ')$q$, '22023');
SELECT pg_temp.expect('folder cannot move into its own child', $q$SELECT public.drive_move('folder', pg_temp.i('f1'), pg_temp.i('f3'))$q$, '23514');
SELECT pg_temp.expect('folder cannot move into itself', $q$SELECT public.drive_move('folder', pg_temp.i('f1'), pg_temp.i('f1'))$q$, '23514');
SELECT pg_temp.expect('rename works for editor', $q$SELECT public.drive_rename('folder', pg_temp.i('f3'), 'Quarter 4')$q$, 'ok');
SELECT pg_temp.expect('move works for editor', $q$SELECT public.drive_move('folder', pg_temp.i('f3'), pg_temp.i('f1'))$q$, 'ok');
SELECT pg_temp.expect('move back', $q$SELECT public.drive_move('folder', pg_temp.i('f3'), pg_temp.i('f2'))$q$, 'ok');
SELECT pg_temp.act('adm');
INSERT INTO ids SELECT 'cf', public.drive_create_folder(pg_temp.i('company'), NULL, 'Company folder');
SELECT pg_temp.expect('cannot move to a folder of another drive', $q$SELECT public.drive_move('folder', pg_temp.i('f1'), pg_temp.i('cf'))$q$, 'P0002');
RESET ROLE;

-- ------------------------------------------------------------ uploads (server role)
SELECT pg_temp.act('nobody');
SET LOCAL ROLE service_role;
INSERT INTO ids VALUES ('u1', gen_random_uuid());
SELECT pg_temp.expect('non-member upload refused', $q$SELECT public.drive_server_start_upload(pg_temp.i('b'), gen_random_uuid(), pg_temp.i('team'), NULL, 'x.pdf', 10, NULL, 8, '1', '1', 'k')$q$, '42501');
SELECT pg_temp.expect('viewer upload refused', $q$SELECT public.drive_server_start_upload(pg_temp.i('a'), gen_random_uuid(), pg_temp.i('company'), NULL, 'x.pdf', 10, NULL, 8, '1', '1', 'k')$q$, '42501');
SELECT pg_temp.expect('deactivated upload refused', $q$SELECT public.drive_server_start_upload(pg_temp.i('off'), gen_random_uuid(), pg_temp.i('company'), NULL, 'x.pdf', 10, NULL, 8, '1', '1', 'k')$q$, '42501');
SELECT pg_temp.expect('upload into the folder of another drive refused', $q$SELECT public.drive_server_start_upload(pg_temp.i('a'), gen_random_uuid(), pg_temp.i('team'), pg_temp.i('cf'), 'x.pdf', 10, NULL, 8, '1', '1', 'k')$q$, 'P0002');
SELECT pg_temp.expect('editor upload starts', $q$SELECT public.drive_server_start_upload(pg_temp.i('a'), pg_temp.i('u1'), pg_temp.i('team'), pg_temp.i('f3'), 'Budget.pdf', 20, 'application/pdf', 8, '1', '1', 'k')$q$, 'ok');
SELECT pg_temp.is_true('someone else cannot use the upload', $q$SELECT public.drive_server_get_upload(pg_temp.i('mgr'), pg_temp.i('u1')) IS NULL$q$);
SELECT pg_temp.is_true('chunk 0 advances', $q$SELECT public.drive_server_chunk_done(pg_temp.i('u1'), 0) = 1$q$);
SELECT pg_temp.is_true('repeated chunk does not advance', $q$SELECT public.drive_server_chunk_done(pg_temp.i('u1'), 0) = 1$q$);
SELECT pg_temp.is_true('skipped chunk refused', $q$SELECT public.drive_server_chunk_done(pg_temp.i('u1'), 5) IS NULL$q$);
SELECT pg_temp.expect('cannot finish before Telegram has it', $q$SELECT public.drive_server_finish_upload(pg_temp.i('a'), pg_temp.i('u1'))$q$, '22023');
SELECT public.drive_server_upload_sent(pg_temp.i('u1'), 900000000501);
INSERT INTO ids SELECT 'file', public.drive_server_finish_upload(pg_temp.i('a'), pg_temp.i('u1'));
SELECT pg_temp.is_true('finishing twice returns the same file', $q$SELECT public.drive_server_finish_upload(pg_temp.i('a'), pg_temp.i('u1')) = pg_temp.i('file')$q$);
SELECT pg_temp.is_true('member of the drive can open the file', $q$SELECT public.drive_server_open_file(pg_temp.i('mgr'), pg_temp.i('file')) ->> 'message_id' = '900000000501'$q$);
SELECT pg_temp.is_true('outsider cannot open the file', $q$SELECT public.drive_server_open_file(pg_temp.i('b'), pg_temp.i('file')) IS NULL$q$);
RESET ROLE;

-- ------------------------------------------------------------ browse, sizes, search
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
SELECT pg_temp.is_true('folder sizes are recursive', $q$SELECT size_bytes = 20 FROM public.drive_folder_sizes(pg_temp.i('team')) WHERE folder_id = pg_temp.i('f1')$q$);
SELECT pg_temp.is_true('search finds the file', $q$SELECT EXISTS (SELECT 1 FROM public.drive_search('budget') WHERE id = pg_temp.i('file'))$q$);
SELECT pg_temp.act('b');
SELECT pg_temp.is_true('outsider search finds nothing', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_search('budget') WHERE id = pg_temp.i('file'))$q$);
SELECT pg_temp.is_true('outsider sees no folder sizes', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_folder_sizes(pg_temp.i('team')))$q$);
SELECT pg_temp.expect('outsider cannot share', $q$SELECT public.drive_create_share(pg_temp.i('file'))$q$, '42501');
SELECT pg_temp.expect('outsider cannot trash', $q$SELECT public.drive_trash('file', pg_temp.i('file'))$q$, '42501');

-- ------------------------------------------------------------ shares
SELECT pg_temp.act('a');
INSERT INTO vals SELECT 'tok', public.drive_create_share(pg_temp.i('file'), now() + interval '1 day');
INSERT INTO ids SELECT 'share', id FROM public.drive_shares WHERE file_id = pg_temp.i('file');
SELECT pg_temp.expect('past expiry rejected', $q$SELECT public.drive_create_share(pg_temp.i('file'), now() - interval '1 day')$q$, '22023');
SELECT pg_temp.act('mgr');
INSERT INTO public.drive_members (drive_id, user_id, role) VALUES (pg_temp.i('team'), pg_temp.i('b'), 'viewer');
SELECT pg_temp.act('b');
SELECT pg_temp.is_true('viewer cannot list share links', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_shares WHERE file_id = pg_temp.i('file'))$q$);
SELECT pg_temp.expect('viewer cannot create share links', $q$SELECT public.drive_create_share(pg_temp.i('file'))$q$, '42501');
SELECT pg_temp.expect('viewer cannot revoke share links', $q$SELECT public.drive_revoke_share(pg_temp.i('share'))$q$, '42501');
SELECT pg_temp.is_true('viewer cannot read activity', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_activity)$q$);
RESET ROLE;
SELECT pg_temp.is_true('valid share opens', $q$SELECT public.drive_server_open_share(pg_temp.tok(), true) ->> 'name' = 'Budget.pdf'$q$);
SELECT pg_temp.is_true('share downloads are counted', $q$SELECT download_count = 1 FROM public.drive_shares WHERE id = pg_temp.i('share')$q$);
SELECT pg_temp.is_true('wrong token opens nothing', $q$SELECT public.drive_server_open_share('nope') IS NULL$q$);
UPDATE public.drive_shares SET expires_at = now() - interval '1 second' WHERE id = pg_temp.i('share');
SELECT pg_temp.is_true('expired share is closed', $q$SELECT public.drive_server_open_share(pg_temp.tok()) IS NULL$q$);
UPDATE public.drive_shares SET expires_at = NULL WHERE id = pg_temp.i('share');
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
SELECT public.drive_revoke_share(pg_temp.i('share'));
RESET ROLE;
SELECT pg_temp.is_true('revoked share is closed', $q$SELECT public.drive_server_open_share(pg_temp.tok()) IS NULL$q$);

-- ------------------------------------------------------------ notes
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
INSERT INTO public.drive_notes (drive_id, title, created_by, created_by_name) VALUES (pg_temp.i('team'), 'Note', auth.uid(), 'Someone else');
SELECT pg_temp.is_true('author name cannot be spoofed', $q$SELECT created_by_name IS NULL FROM public.drive_notes WHERE drive_id = pg_temp.i('team')$q$);
SELECT pg_temp.expect('cannot write a note as someone else', $q$INSERT INTO public.drive_notes (drive_id, title, created_by) VALUES (pg_temp.i('team'), 'x', pg_temp.i('mgr'))$q$, '42501');
SELECT pg_temp.act('b');
SELECT pg_temp.is_true('viewer reads notes', $q$SELECT count(*) = 1 FROM public.drive_notes WHERE drive_id = pg_temp.i('team')$q$);
SELECT pg_temp.expect('viewer cannot add notes', $q$INSERT INTO public.drive_notes (drive_id, title, created_by) VALUES (pg_temp.i('team'), 'x', auth.uid())$q$, '42501');

-- ------------------------------------------------------------ trash and restore
SELECT pg_temp.expect('viewer cannot trash', $q$SELECT public.drive_trash('folder', pg_temp.i('f1'))$q$, '42501');
SELECT pg_temp.act('a');
INSERT INTO ids SELECT 'f4', public.drive_create_folder(pg_temp.i('team'), pg_temp.i('f1'), 'Trashed earlier');
SELECT public.drive_trash('folder', pg_temp.i('f4'));
SELECT public.drive_trash('folder', pg_temp.i('f1'));
SELECT pg_temp.is_true('trashing a folder trashes everything inside', $q$SELECT deleted_at IS NOT NULL AND trash_id = pg_temp.i('f1') FROM public.drive_files WHERE id = pg_temp.i('file')$q$);
SELECT pg_temp.expect('cannot create inside a trashed folder', $q$SELECT public.drive_create_folder(pg_temp.i('team'), pg_temp.i('f2'), 'x')$q$, 'P0002');
SELECT pg_temp.expect('cannot share a trashed file', $q$SELECT public.drive_create_share(pg_temp.i('file'))$q$, '42501');
SELECT pg_temp.act('b');
SELECT pg_temp.is_true('viewer does not see trashed items', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_files WHERE id = pg_temp.i('file'))$q$);
RESET ROLE;
SELECT pg_temp.is_true('trashed file cannot be opened', $q$SELECT public.drive_server_open_file(pg_temp.i('mgr'), pg_temp.i('file')) IS NULL$q$);
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('mgr');
UPDATE public.drive_members SET role = 'editor' WHERE drive_id = pg_temp.i('team') AND user_id = pg_temp.i('b');
SELECT pg_temp.act('b');
SELECT pg_temp.expect('editor cannot restore what someone else trashed', $q$SELECT public.drive_restore('folder', pg_temp.i('f1'))$q$, '42501');
SELECT pg_temp.act('a');
SELECT pg_temp.expect('editor can undo their own delete', $q$SELECT public.drive_restore('folder', pg_temp.i('f1'))$q$, 'ok');
SELECT pg_temp.is_true('restore brings the contents back', $q$SELECT deleted_at IS NULL FROM public.drive_files WHERE id = pg_temp.i('file')$q$);
SELECT pg_temp.is_true('restore leaves earlier deletions in the trash', $q$SELECT deleted_at IS NOT NULL FROM public.drive_folders WHERE id = pg_temp.i('f4')$q$);
SELECT public.drive_trash('file', pg_temp.i('file'));
SELECT public.drive_trash('folder', pg_temp.i('f3'));
SELECT pg_temp.act('mgr');
SELECT public.drive_restore('file', pg_temp.i('file'));
SELECT pg_temp.is_true('file restored to the top when its folder is trashed', $q$SELECT folder_id IS NULL AND deleted_at IS NULL FROM public.drive_files WHERE id = pg_temp.i('file')$q$);
SELECT pg_temp.expect('drive with files cannot be deleted', $q$DELETE FROM public.drives WHERE id = pg_temp.i('team')$q$, '23001|23503');

-- ------------------------------------------------------------ removed access, purge
DELETE FROM public.drive_members WHERE drive_id = pg_temp.i('team') AND user_id = pg_temp.i('a');
RESET ROLE;
SELECT pg_temp.is_true('removed member loses the file at once', $q$SELECT public.drive_server_open_file(pg_temp.i('a'), pg_temp.i('file')) IS NULL$q$);
SELECT pg_temp.is_true('removed member loses their upload', $q$SELECT public.drive_server_get_upload(pg_temp.i('a'), pg_temp.i('u1')) IS NULL$q$);
UPDATE public.drive_files SET deleted_at = now() - interval '5 days', trash_id = id WHERE id = pg_temp.i('file');
SELECT pg_temp.is_true('not purged before the trash period ends', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_server_purge_list(30) WHERE file_id = pg_temp.i('file')) AND NOT public.drive_server_purge_claim(pg_temp.i('file'), 30)$q$);
UPDATE public.drive_files SET deleted_at = now() - interval '31 days' WHERE id = pg_temp.i('file');
SELECT pg_temp.is_true('purge claims an overdue file', $q$SELECT public.drive_server_purge_claim(pg_temp.i('file'), 30)$q$);
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('mgr');
SELECT pg_temp.expect('a claimed file cannot be restored', $q$SELECT public.drive_restore('file', pg_temp.i('file'))$q$, '42501');
RESET ROLE;
SELECT public.drive_server_purge_file(pg_temp.i('file'));
SELECT pg_temp.is_true('purge removes file and location', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_files WHERE id = pg_temp.i('file')) AND NOT EXISTS (SELECT 1 FROM private.drive_file_locations WHERE message_id = 900000000501)$q$);
UPDATE public.drive_folders SET deleted_at = now() - interval '31 days', trash_id = pg_temp.i('f1') WHERE drive_id = pg_temp.i('team');
SELECT public.drive_server_cleanup(30);
SELECT pg_temp.is_true('old trashed folders are removed, deepest first', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_folders WHERE drive_id = pg_temp.i('team'))$q$);

-- ------------------------------------------------------------ import
INSERT INTO ids VALUES ('imp', gen_random_uuid());
SELECT pg_temp.is_true('import adds a file once', $q$SELECT public.drive_server_import_file(pg_temp.i('imp'), pg_temp.i('company'), NULL, 'Old.pdf', 5, NULL, NULL, 'Ali', now(), 900000000077)$q$);
SELECT pg_temp.is_true('importing again changes nothing', $q$SELECT NOT public.drive_server_import_file(pg_temp.i('imp'), pg_temp.i('company'), NULL, 'Old.pdf', 5, NULL, NULL, 'Ali', now(), 900000000077)$q$);

SELECT CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END AS result, check_name FROM r ORDER BY n;
ROLLBACK;
