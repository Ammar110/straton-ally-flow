-- Checks for 20261201235910_department_drives.sql. Every line must say PASS.
-- Rolls itself back, but never run it on production.
BEGIN;
CREATE TEMP TABLE r (n serial, check_name text, passed boolean);
CREATE TEMP TABLE ids (k text PRIMARY KEY, v uuid DEFAULT gen_random_uuid());
GRANT ALL ON r, ids TO authenticated, anon, service_role;
GRANT ALL ON SEQUENCE r_n_seq TO authenticated, anon, service_role;

INSERT INTO ids (k) VALUES ('adm'), ('mgr'), ('a'), ('b'), ('off'), ('sales'), ('tech');
INSERT INTO auth.users (id, email) SELECT v, k || '-dept@example.test' FROM ids WHERE k NOT IN ('sales', 'tech');
INSERT INTO public.profiles (id, email, full_name) SELECT v, k || '-dept@example.test', k FROM ids WHERE k NOT IN ('sales', 'tech') ON CONFLICT (id) DO NOTHING;
UPDATE public.profiles SET status = 'inactive' WHERE id = (SELECT v FROM ids WHERE k = 'off');
INSERT INTO public.user_roles (user_id, role) SELECT v, 'admin' FROM ids WHERE k = 'adm' ON CONFLICT DO NOTHING;
INSERT INTO public.user_roles (user_id, role) SELECT v, 'manager' FROM ids WHERE k = 'mgr' ON CONFLICT DO NOTHING;

CREATE FUNCTION pg_temp.i(_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM ids WHERE k = _k $$;
CREATE FUNCTION pg_temp.act(_k text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN pg_temp.i(_k) IS NOT NULL THEN json_build_object('sub', pg_temp.i(_k), 'role', 'authenticated')::text ELSE '{}' END, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(pg_temp.i(_k)::text, ''), true);
END $$;
CREATE FUNCTION pg_temp.expect(_name text, _sql text, _state text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE got text := 'ok'; msg text := '';
BEGIN
  BEGIN EXECUTE _sql; EXCEPTION WHEN OTHERS THEN got := SQLSTATE; msg := SQLERRM; END;
  INSERT INTO r (check_name, passed) VALUES (_name || CASE WHEN got = _state THEN '' ELSE ' [got ' || got || ' ' || msg || ']' END, got = _state);
END $$;
CREATE FUNCTION pg_temp.is_true(_name text, _sql text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  EXECUTE _sql INTO ok;
  INSERT INTO r (check_name, passed) VALUES (_name, COALESCE(ok, false));
EXCEPTION WHEN OTHERS THEN INSERT INTO r (check_name, passed) VALUES (_name || ' [' || SQLERRM || ']', false);
END $$;
CREATE FUNCTION pg_temp.role(_who text, _drive text DEFAULT 'd_sales') RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = pg_temp, public AS
  $$ SELECT COALESCE(private.drive_role_for(pg_temp.i(_drive), pg_temp.i(_who)), 'none') $$;

-- ------------------------------------------------------------ existing departments
SELECT pg_temp.is_true('every department that exists has one drive', $q$SELECT NOT EXISTS (SELECT 1 FROM public.departments d WHERE (SELECT count(*) FROM public.drives x WHERE x.department_id = d.id) <> 1)$q$);

-- ------------------------------------------------------------ creating
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('adm');
SELECT pg_temp.expect('an admin creates a department', $q$INSERT INTO public.departments (id, name) VALUES (pg_temp.i('sales'), '  Sales check '), (pg_temp.i('tech'), 'Tech check')$q$, 'ok');
RESET ROLE;
INSERT INTO ids SELECT 'd_sales', id FROM public.drives WHERE department_id = pg_temp.i('sales');
INSERT INTO ids SELECT 'd_tech', id FROM public.drives WHERE department_id = pg_temp.i('tech');
SELECT pg_temp.is_true('its drive is there, with its name and no general access', $q$SELECT name = 'Sales check' AND default_role = 'none' AND NOT is_company FROM public.drives WHERE id = pg_temp.i('d_sales')$q$);
SELECT pg_temp.act('nobody');
INSERT INTO public.employees (user_id, employee_id, designation, joining_date, department_id)
  SELECT v, 'DEPTCHK-' || k, 'Tester', current_date, CASE WHEN k IN ('a', 'off') THEN pg_temp.i('sales') ELSE pg_temp.i('tech') END FROM ids WHERE k IN ('adm', 'mgr', 'a', 'b', 'off');

-- ------------------------------------------------------------ default access
SELECT pg_temp.is_true('people in the department can edit', $q$SELECT pg_temp.role('a') = 'editor'$q$);
SELECT pg_temp.is_true('people in other departments have no access', $q$SELECT pg_temp.role('b') = 'none' AND pg_temp.role('a', 'd_tech') = 'none'$q$);
SELECT pg_temp.is_true('nor do managers of other departments', $q$SELECT pg_temp.role('mgr') = 'none' AND pg_temp.role('mgr', 'd_tech') = 'editor'$q$);
SELECT pg_temp.is_true('admins manage every one', $q$SELECT pg_temp.role('adm') = 'manager' AND pg_temp.role('adm', 'd_tech') = 'manager'$q$);
SELECT pg_temp.is_true('deactivated people have none', $q$SELECT pg_temp.role('off') = 'none'$q$);
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
SELECT pg_temp.is_true('it is in their list', $q$SELECT EXISTS (SELECT 1 FROM public.get_my_drives() WHERE id = pg_temp.i('d_sales') AND my_role = 'editor' AND department_id = pg_temp.i('sales') AND NOT locked)$q$);
SELECT pg_temp.is_true('and no other department is', $q$SELECT count(*) = 1 FROM public.get_my_drives() WHERE department_id IS NOT NULL$q$);
SELECT pg_temp.expect('they can create a folder', $q$SELECT public.drive_create_folder(pg_temp.i('d_sales'), NULL, 'Plans')$q$, 'ok');
SELECT pg_temp.expect('but not in another department', $q$SELECT public.drive_create_folder(pg_temp.i('d_tech'), NULL, 'x')$q$, '42501');
SELECT pg_temp.expect('nor move themselves to another department', $q$UPDATE public.employees SET department_id = pg_temp.i('tech') WHERE user_id = auth.uid()$q$, '42501');
UPDATE public.drives SET default_role = 'editor' WHERE id = pg_temp.i('d_sales');
SELECT pg_temp.is_true('nor change its settings', $q$SELECT default_role = 'none' FROM public.drives WHERE id = pg_temp.i('d_sales')$q$);
SELECT pg_temp.expect('nor make a department drive', $q$INSERT INTO public.drives (name, created_by, department_id) VALUES ('x', auth.uid(), pg_temp.i('tech'))$q$, '42501');

SELECT pg_temp.act('adm');
SELECT pg_temp.expect('permissions work as before: a member role wins', $q$INSERT INTO public.drive_members (drive_id, user_id, role) VALUES (pg_temp.i('d_sales'), pg_temp.i('a'), 'viewer'), (pg_temp.i('d_sales'), pg_temp.i('b'), 'manager')$q$, 'ok');
SELECT pg_temp.is_true('also to give less than the default', $q$SELECT pg_temp.role('a') = 'viewer' AND pg_temp.role('b') = 'manager'$q$);
DELETE FROM public.drive_members WHERE drive_id = pg_temp.i('d_sales');
SELECT pg_temp.is_true('removing it brings the default back', $q$SELECT pg_temp.role('a') = 'editor' AND pg_temp.role('b') = 'none'$q$);
UPDATE public.drives SET default_role = 'viewer' WHERE id = pg_temp.i('d_sales');
SELECT pg_temp.is_true('general access works too', $q$SELECT pg_temp.role('b') = 'viewer' AND pg_temp.role('a') = 'editor'$q$);
UPDATE public.drives SET default_role = 'none' WHERE id = pg_temp.i('d_sales');
UPDATE public.employees SET department_id = pg_temp.i('tech') WHERE user_id = pg_temp.i('a');
SELECT pg_temp.is_true('moving somebody moves their access', $q$SELECT pg_temp.role('a') = 'none' AND pg_temp.role('a', 'd_tech') = 'editor'$q$);
UPDATE public.employees SET department_id = pg_temp.i('sales') WHERE user_id = pg_temp.i('a');
UPDATE public.departments SET name = 'Sales & Growth' WHERE id = pg_temp.i('sales');
SELECT pg_temp.is_true('renaming the department renames the drive', $q$SELECT name = 'Sales & Growth' FROM public.drives WHERE id = pg_temp.i('d_sales')$q$);
UPDATE public.drives SET name = 'Other', department_id = NULL WHERE id = pg_temp.i('d_sales');
SELECT pg_temp.is_true('the drive itself keeps its name and department', $q$SELECT name = 'Sales & Growth' AND department_id = pg_temp.i('sales') FROM public.drives WHERE id = pg_temp.i('d_sales')$q$);
DELETE FROM public.drives WHERE id = pg_temp.i('d_tech');
SELECT pg_temp.is_true('not even an admin deletes the drive alone', $q$SELECT EXISTS (SELECT 1 FROM public.drives WHERE id = pg_temp.i('d_tech'))$q$);
UPDATE public.departments SET name = repeat('x', 200) WHERE id = pg_temp.i('tech');
SELECT pg_temp.is_true('a very long name is shortened', $q$SELECT length(name) = 80 FROM public.drives WHERE id = pg_temp.i('d_tech')$q$);

-- ------------------------------------------------------------ deleting
SELECT pg_temp.expect('a department whose drive has a folder stays', $q$DELETE FROM public.departments WHERE id = pg_temp.i('sales')$q$, '23503');
INSERT INTO ids SELECT 'f_plans', id FROM public.drive_folders WHERE drive_id = pg_temp.i('d_sales');
SELECT public.drive_trash('folder', pg_temp.i('f_plans'));
SELECT pg_temp.expect('also when it is only in the trash', $q$DELETE FROM public.departments WHERE id = pg_temp.i('sales')$q$, '23503');
RESET ROLE;
SELECT pg_temp.expect('only admins empty the trash', $q$SELECT public.drive_server_empty_trash(pg_temp.i('a'), pg_temp.i('d_sales'))$q$, '42501');
SELECT pg_temp.is_true('an admin does', $q$SELECT public.drive_server_empty_trash(pg_temp.i('adm'), pg_temp.i('d_sales')) = 1$q$);
SELECT public.drive_server_cleanup(30);
SELECT pg_temp.is_true('and it is gone', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_folders WHERE drive_id = pg_temp.i('d_sales'))$q$);
INSERT INTO public.drive_files (drive_id, name, size_bytes) VALUES (pg_temp.i('d_sales'), 'f.pdf', 1);
INSERT INTO ids SELECT 'f1', id FROM public.drive_files WHERE drive_id = pg_temp.i('d_sales');
INSERT INTO private.drive_file_locations (file_id, peer, message_id) VALUES (pg_temp.i('f1'), 'self', 987650000001);
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect('a department whose drive has a file stays', $q$DELETE FROM public.departments WHERE id = pg_temp.i('sales')$q$, '23503');
SELECT public.drive_trash('file', pg_temp.i('f1'));
RESET ROLE;
SELECT public.drive_server_empty_trash(pg_temp.i('adm'), pg_temp.i('d_sales'));
SELECT pg_temp.is_true('an emptied file is due for removal', $q$SELECT EXISTS (SELECT 1 FROM public.drive_server_purge_list(30, 500) WHERE file_id = pg_temp.i('f1')) AND public.drive_server_purge_claim(pg_temp.i('f1'), 30)$q$);
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect('and can no longer be restored', $q$SELECT public.drive_restore('file', pg_temp.i('f1'))$q$, '42501');
RESET ROLE;
SELECT public.drive_server_purge_file(pg_temp.i('f1'));
INSERT INTO public.drive_notes (id, drive_id, title) VALUES (pg_temp.i('f1'), pg_temp.i('d_sales'), 'n');
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect('a note counts as well', $q$DELETE FROM public.departments WHERE id = pg_temp.i('sales')$q$, '23503');
DELETE FROM public.drive_notes WHERE drive_id = pg_temp.i('d_sales');
SELECT pg_temp.expect('so do people', $q$DELETE FROM public.departments WHERE id = pg_temp.i('sales')$q$, '23503');
SELECT pg_temp.is_true('a refused delete leaves the drive', $q$SELECT EXISTS (SELECT 1 FROM public.drives WHERE id = pg_temp.i('d_sales'))$q$);
RESET ROLE;

-- ------------------------------------------------------------ passwords
SELECT pg_temp.expect('a manager can''t set a password', $q$SELECT public.drive_server_set_password(pg_temp.i('mgr'), pg_temp.i('d_tech'), 'h1', 'open')$q$, '42501');
SELECT pg_temp.expect('nor an editor', $q$SELECT public.drive_server_set_password(pg_temp.i('a'), pg_temp.i('d_sales'), 'h1', 'open')$q$, '42501');
INSERT INTO public.drive_members (drive_id, user_id, role) VALUES (pg_temp.i('d_sales'), pg_temp.i('b'), 'manager');
SELECT pg_temp.expect('nor a manager of the drive', $q$SELECT public.drive_server_set_password(pg_temp.i('b'), pg_temp.i('d_sales'), 'h1', 'open')$q$, '42501');
SELECT pg_temp.expect('only on department drives', $q$SELECT public.drive_server_set_password(pg_temp.i('adm'), (SELECT id FROM public.drives WHERE is_company), 'h1', 'open')$q$, '22023');
SELECT pg_temp.expect('an unknown kind is refused', $q$SELECT public.drive_server_set_password(pg_temp.i('adm'), pg_temp.i('d_sales'), 'h1', 'x')$q$, '23514');
INSERT INTO public.drive_files (id, drive_id, name, size_bytes) VALUES (pg_temp.i('f1'), pg_temp.i('d_sales'), 'secret.pdf', 1);
INSERT INTO private.drive_file_locations (file_id, peer, message_id) VALUES (pg_temp.i('f1'), 'self', 987650000001);
SELECT pg_temp.expect('an admin sets one for changes', $q$SELECT public.drive_server_set_password(pg_temp.i('adm'), pg_temp.i('d_sales'), 'h1', 'edit')$q$, 'ok');
SELECT pg_temp.is_true('editors can only view then', $q$SELECT pg_temp.role('a') = 'viewer'$q$);
SELECT pg_temp.is_true('managers of the drive too', $q$SELECT pg_temp.role('b') = 'viewer'$q$);
SELECT pg_temp.is_true('admins are not asked', $q$SELECT pg_temp.role('adm') = 'manager'$q$);
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
SELECT pg_temp.expect('changes are refused', $q$SELECT public.drive_create_folder(pg_temp.i('d_sales'), NULL, 'x')$q$, '42501');
SELECT pg_temp.is_true('reading works', $q$SELECT EXISTS (SELECT 1 FROM public.drive_files WHERE id = pg_temp.i('f1'))$q$);
SELECT pg_temp.is_true('the list says why', $q$SELECT locked AND password_scope = 'edit' AND my_role = 'viewer' FROM public.get_my_drives() WHERE id = pg_temp.i('d_sales')$q$);
SELECT pg_temp.expect('the hash is out of reach', $q$SELECT * FROM private.drive_passwords$q$, '42501');
SELECT pg_temp.expect('and nobody unlocks themselves', $q$SELECT public.drive_server_unlock(auth.uid(), pg_temp.i('d_sales'), 'h1')$q$, '42501');
SELECT pg_temp.expect('or removes the password', $q$SELECT public.drive_server_set_password(auth.uid(), pg_temp.i('d_sales'), NULL, NULL)$q$, '42501');
RESET ROLE;
SELECT public.drive_server_set_password(pg_temp.i('adm'), pg_temp.i('d_sales'), 'h2', 'open');
SELECT pg_temp.is_true('with a password to open, nothing is readable', $q$SELECT pg_temp.role('a') = 'none' AND public.drive_server_open_file(pg_temp.i('a'), pg_temp.i('f1')) IS NULL$q$);
SET LOCAL ROLE authenticated;
SELECT pg_temp.is_true('not the files', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_files WHERE id = pg_temp.i('f1'))$q$);
SELECT pg_temp.is_true('not by searching', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_search('secret'))$q$);
SELECT pg_temp.is_true('the drive is still listed, without its contents', $q$SELECT locked AND my_role IS NULL AND file_count = 0 FROM public.get_my_drives() WHERE id = pg_temp.i('d_sales')$q$);
RESET ROLE;
SELECT pg_temp.is_true('somebody without access can''t try', $q$SELECT public.drive_server_begin_unlock(pg_temp.i('mgr'), pg_temp.i('d_sales')) IS NULL$q$);
SELECT pg_temp.is_true('the server gets the hash to compare', $q$SELECT public.drive_server_begin_unlock(pg_temp.i('a'), pg_temp.i('d_sales')) = 'h2'$q$);
SELECT pg_temp.is_true('an old password does not unlock', $q$SELECT public.drive_server_unlock(pg_temp.i('a'), pg_temp.i('d_sales'), 'h1') IS NULL AND pg_temp.role('a') = 'none'$q$);
SELECT pg_temp.is_true('the right one does, for 8 hours', $q$SELECT public.drive_server_unlock(pg_temp.i('a'), pg_temp.i('d_sales'), 'h2') = now() + interval '8 hours'$q$);
SELECT pg_temp.is_true('with the usual role', $q$SELECT pg_temp.role('a') = 'editor'$q$);
SELECT pg_temp.is_true('for that person only', $q$SELECT pg_temp.role('b') = 'none'$q$);
SELECT pg_temp.is_true('unlocking gives nobody else access', $q$SELECT public.drive_server_unlock(pg_temp.i('mgr'), pg_temp.i('d_sales'), 'h2') IS NULL AND pg_temp.role('mgr') = 'none'$q$);
UPDATE private.drive_unlocks SET expires_at = now() - interval '1 second';
SELECT pg_temp.is_true('it ends by itself', $q$SELECT pg_temp.role('a') = 'none'$q$);
SELECT public.drive_server_unlock(pg_temp.i('a'), pg_temp.i('d_sales'), 'h2');
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
SELECT public.drive_lock(pg_temp.i('d_sales'));
RESET ROLE;
SELECT pg_temp.is_true('or when they lock it', $q$SELECT pg_temp.role('a') = 'none'$q$);
SELECT public.drive_server_unlock(pg_temp.i('a'), pg_temp.i('d_sales'), 'h2');
SELECT public.drive_server_set_password(pg_temp.i('adm'), pg_temp.i('d_sales'), 'h3', 'open');
SELECT pg_temp.is_true('or when the password changes', $q$SELECT pg_temp.role('a') = 'none'$q$);
SELECT public.drive_server_begin_unlock(pg_temp.i('a'), pg_temp.i('d_sales')) FROM generate_series(1, 8);
SELECT pg_temp.is_true('guessing is stopped after 8 tries', $q$SELECT public.drive_server_begin_unlock(pg_temp.i('a'), pg_temp.i('d_sales')) = 'too many'$q$);
SELECT pg_temp.is_true('for that person only, too', $q$SELECT public.drive_server_begin_unlock(pg_temp.i('b'), pg_temp.i('d_sales')) = 'h3'$q$);
UPDATE private.drive_password_tries SET since = now() - interval '16 minutes';
SELECT pg_temp.is_true('and allowed again after 15 minutes', $q$SELECT public.drive_server_begin_unlock(pg_temp.i('a'), pg_temp.i('d_sales')) = 'h3'$q$);
SELECT public.drive_server_set_password(pg_temp.i('adm'), pg_temp.i('d_sales'), NULL, NULL);
SELECT pg_temp.is_true('without a password everything is as before', $q$SELECT pg_temp.role('a') = 'editor' AND pg_temp.role('b') = 'manager' AND NOT EXISTS (SELECT 1 FROM private.drive_unlocks)$q$);
DELETE FROM public.drive_members WHERE drive_id = pg_temp.i('d_sales');

-- ------------------------------------------------------------ importing
INSERT INTO ids (k) VALUES ('o1'), ('o2'), ('o3'), ('fo'), ('fo2'), ('note');
SELECT pg_temp.expect('only admins import', $q$SELECT public.drive_server_import_root(pg_temp.i('a'), pg_temp.i('d_sales'))$q$, '42501');
INSERT INTO ids SELECT 'root', public.drive_server_import_root(pg_temp.i('adm'), pg_temp.i('d_sales'));
SELECT pg_temp.is_true('the import folder is made once', $q$SELECT public.drive_server_import_root(pg_temp.i('adm'), pg_temp.i('d_sales')) = pg_temp.i('root')$q$);
CREATE FUNCTION pg_temp.file(_k text, _m bigint, _folder text, _name text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', pg_temp.i(_k), 'folder_id', pg_temp.i(_folder), 'name', _name, 'size', 7, 'mime_type', NULL, 'uploaded_by', 'Owner', 'created_at', '2026-01-01T00:00:00Z', 'message_id', _m) $$;
SELECT pg_temp.is_true('files are added', $q$SELECT public.drive_server_import(pg_temp.i('adm'), pg_temp.i('d_sales'), pg_temp.i('root'), '[]', jsonb_build_array(pg_temp.file('o1', 987650000011, NULL, 'one.pdf'), pg_temp.file('o2', 987650000012, NULL, 'two.pdf')), '[]')->>'added' = '2'$q$);
SELECT pg_temp.is_true('into the import folder, with their date', $q$SELECT folder_id = pg_temp.i('root') AND created_at = '2026-01-01T00:00:00Z' AND uploaded_by_name = 'Owner' FROM public.drive_files WHERE id = pg_temp.i('o1')$q$);
SELECT pg_temp.is_true('importing again adds nothing', $q$SELECT public.drive_server_import(pg_temp.i('adm'), pg_temp.i('d_sales'), pg_temp.i('root'), '[]', jsonb_build_array(pg_temp.file('o3', 987650000011, NULL, 'one.pdf')), '[]')->>'added' = '0'$q$);
SELECT pg_temp.is_true('what is known is known', $q$SELECT public.drive_server_import_known(ARRAY[987650000011, 5]::bigint[]) = ARRAY[987650000011]::bigint[]$q$);
UPDATE public.drive_files SET folder_id = NULL WHERE id = pg_temp.i('o2');
SELECT pg_temp.is_true('the old database adds folders, notes and names', $q$SELECT public.drive_server_import(pg_temp.i('adm'), pg_temp.i('d_sales'), pg_temp.i('root'),
  jsonb_build_array(jsonb_build_object('id', pg_temp.i('fo'), 'parent_id', NULL, 'name', 'Reports', 'created_at', '2026-01-01T00:00:00Z'), jsonb_build_object('id', pg_temp.i('fo2'), 'parent_id', pg_temp.i('fo'), 'name', '2026', 'created_at', '2026-01-01T00:00:00Z')),
  jsonb_build_array(pg_temp.file('o3', 987650000011, 'fo2', 'One (final).pdf'), pg_temp.file('o3', 987650000012, 'fo2', 'x.pdf')),
  jsonb_build_array(jsonb_build_object('id', pg_temp.i('note'), 'title', 't', 'body', 'b', 'color', 'blue', 'author', 'Owner', 'created_at', '2026-01-01T00:00:00Z', 'updated_at', '2026-01-01T00:00:00Z'))) = '{"added":0,"moved":1,"notes":1}'::jsonb$q$);
SELECT pg_temp.is_true('a file still in the import folder moves to its own', $q$SELECT folder_id = pg_temp.i('fo2') AND name = 'One (final).pdf' FROM public.drive_files WHERE id = pg_temp.i('o1')$q$);
SELECT pg_temp.is_true('one somebody has moved stays', $q$SELECT folder_id IS NULL AND name = 'two.pdf' FROM public.drive_files WHERE id = pg_temp.i('o2')$q$);
SELECT pg_temp.is_true('an imported file opens, unencrypted, for the department', $q$SELECT f->>'peer' = 'self' AND f->>'wrapped_key' IS NULL FROM public.drive_server_open_file(pg_temp.i('a'), pg_temp.i('o1')) f$q$);
SELECT pg_temp.is_true('and for nobody else', $q$SELECT public.drive_server_open_file(pg_temp.i('b'), pg_temp.i('o1')) IS NULL$q$);
SELECT pg_temp.is_true('the CLI importer skips a message already imported in the UI', $q$SELECT NOT public.drive_server_import_file(pg_temp.i('o3'), pg_temp.i('d_sales'), pg_temp.i('fo'), 'one-cli.pdf', 7, 'application/pdf', pg_temp.i('a'), 'Alice', '2026-01-01T00:00:00Z', 987650000011)$q$);

-- ------------------------------------------------------------ an empty department
SELECT pg_temp.act('nobody');
UPDATE public.employees SET department_id = pg_temp.i('sales') WHERE department_id = pg_temp.i('tech');
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('adm');
SELECT pg_temp.expect('an empty department is deleted', $q$DELETE FROM public.departments WHERE id = pg_temp.i('tech')$q$, 'ok');
RESET ROLE;
SELECT pg_temp.is_true('together with its drive', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drives WHERE id = pg_temp.i('d_tech'))$q$);

-- ------------------------------------------------------------ privileges
SELECT pg_temp.is_true(role || ' can''t use ' || p.oid::regprocedure::text, format('SELECT NOT has_function_privilege(%L, %s, ''EXECUTE'')', role, p.oid))
FROM unnest(ARRAY['anon', 'authenticated']) role, pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE p.proname LIKE 'drive\_server\_%' OR (n.nspname = 'private' AND p.proname LIKE 'drive\_%');
SELECT pg_temp.is_true('visitors can''t list drives', $q$SELECT NOT has_function_privilege('anon', 'public.get_my_drives()', 'EXECUTE') AND has_function_privilege('authenticated', 'public.get_my_drives()', 'EXECUTE')$q$);
SELECT pg_temp.is_true('nobody reads ' || t, format('SELECT NOT has_table_privilege(''authenticated'', %L, ''SELECT,INSERT,UPDATE,DELETE'') AND (SELECT relrowsecurity FROM pg_class WHERE oid = %L::regclass)', t, t))
FROM unnest(ARRAY['private.drive_passwords', 'private.drive_unlocks', 'private.drive_password_tries']) t;

SELECT CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END AS result, check_name FROM r ORDER BY n;
ROLLBACK;
