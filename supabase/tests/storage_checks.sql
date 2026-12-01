-- Access checks for files uploaded outside Drive (chat, tasks, photos, logos).
-- Run against a COPY of the database, never production. Plain SQL; rolled back.
-- The last SELECT prints PASS/FAIL per check.
BEGIN;

CREATE TEMP TABLE r (n serial, check_name text, passed boolean);
CREATE TEMP TABLE ids (k text PRIMARY KEY, v uuid);
GRANT ALL ON r, ids TO authenticated, anon, service_role;
GRANT ALL ON SEQUENCE r_n_seq TO authenticated, anon, service_role;

INSERT INTO ids SELECT k, gen_random_uuid() FROM unnest(ARRAY['adm','a','b','c','off']) k;
INSERT INTO auth.users (id, email) SELECT v, k || '-storecheck@stratonally.com' FROM ids;
INSERT INTO public.profiles (id, email, full_name)
  SELECT v, k || '-storecheck@stratonally.com', k FROM ids ON CONFLICT (id) DO NOTHING;
UPDATE public.profiles SET status = 'inactive' WHERE id = (SELECT v FROM ids WHERE k = 'off');
INSERT INTO public.user_roles (user_id, role) SELECT v, 'admin' FROM ids WHERE k = 'adm' ON CONFLICT DO NOTHING;
INSERT INTO ids SELECT k, gen_random_uuid() FROM unnest(ARRAY['pub','priv','news','proj','proj2','task','team','room','wproj','wtask','m1','m2','att1','att2']) k;

CREATE FUNCTION pg_temp.i(_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM ids WHERE k = _k $$;
CREATE FUNCTION pg_temp.act(_k text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN EXISTS (SELECT 1 FROM ids WHERE k = _k)
    THEN json_build_object('sub', pg_temp.i(_k), 'role', 'authenticated')::text ELSE '{}' END, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(pg_temp.i(_k)::text, ''), true);
END $$;
CREATE FUNCTION pg_temp.expect(_name text, _sql text, _state text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE got text := 'ok'; msg text := '';
BEGIN
  BEGIN EXECUTE _sql; EXCEPTION WHEN OTHERS THEN got := SQLSTATE; msg := SQLERRM; END;
  INSERT INTO r (check_name, passed)
  VALUES (_name || CASE WHEN got = ANY (string_to_array(_state, '|')) THEN '' ELSE ' [got ' || got || ' ' || msg || ']' END, got = ANY (string_to_array(_state, '|')));
END $$;
CREATE FUNCTION pg_temp.is_true(_name text, _sql text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE ok boolean;
BEGIN
  EXECUTE _sql INTO ok;
  INSERT INTO r (check_name, passed) VALUES (_name, COALESCE(ok, false));
EXCEPTION WHEN OTHERS THEN
  INSERT INTO r (check_name, passed) VALUES (_name || ' [' || SQLERRM || ']', false);
END $$;

SELECT pg_temp.act('nobody');
INSERT INTO public.channels (id, kind, name, posting_policy) VALUES
  (pg_temp.i('pub'), 'public', 'storecheck-pub', 'everyone'), (pg_temp.i('priv'), 'private', 'storecheck-priv', 'everyone'), (pg_temp.i('news'), 'public', 'storecheck-news', 'managers');
INSERT INTO public.channel_members (channel_id, user_id) VALUES
  (pg_temp.i('pub'), pg_temp.i('a')), (pg_temp.i('pub'), pg_temp.i('b')), (pg_temp.i('pub'), pg_temp.i('off')),
  (pg_temp.i('priv'), pg_temp.i('a')), (pg_temp.i('priv'), pg_temp.i('b')), (pg_temp.i('news'), pg_temp.i('a')) ON CONFLICT DO NOTHING;
INSERT INTO public.projects (id, key, name) VALUES (pg_temp.i('proj'), 'SCHKA', 'Store check'), (pg_temp.i('proj2'), 'SCHKB', 'Store check 2');
INSERT INTO public.project_members (project_id, user_id, role) VALUES
  (pg_temp.i('proj'), pg_temp.i('a'), 'member'), (pg_temp.i('proj'), pg_temp.i('b'), 'viewer'), (pg_temp.i('proj2'), pg_temp.i('a'), 'member');
INSERT INTO public.tasks (id, project_id, title) VALUES (pg_temp.i('task'), pg_temp.i('proj'), 't');
INSERT INTO public.work_teams (id, name) VALUES (pg_temp.i('team'), 'Store check');
INSERT INTO public.work_team_members (team_id, user_id) VALUES (pg_temp.i('team'), pg_temp.i('a'));
INSERT INTO public.work_chat_rooms (id, team_id, name) VALUES (pg_temp.i('room'), pg_temp.i('team'), 'r');
INSERT INTO public.work_projects (id, team_id, name) VALUES (pg_temp.i('wproj'), pg_temp.i('team'), 'p');
INSERT INTO public.work_tasks_v2 (id, project_id, title) VALUES (pg_temp.i('wtask'), pg_temp.i('wproj'), 't');

-- Uploads a file as the server does; remembers its id under _key.
CREATE FUNCTION pg_temp.up(_key text, _user text, _kind text, _scope text, _mime text DEFAULT 'application/pdf', _size bigint DEFAULT 10) RETURNS void LANGUAGE plpgsql AS $$
DECLARE u uuid := gen_random_uuid();
BEGIN
  PERFORM public.drive_server_start_attachment(pg_temp.i(_user), u, _kind, pg_temp.i(_scope), 'f.pdf', _size, _mime, 8, '1', '1', 'k');
  PERFORM public.drive_server_upload_sent(u, (random() * 1e14)::bigint);
  INSERT INTO ids VALUES (_key, public.drive_server_finish_upload(pg_temp.i(_user), u));
END $$;
CREATE FUNCTION pg_temp.path(_scope text, _file text) RETURNS text LANGUAGE sql AS $$ SELECT pg_temp.i(_scope) || '/drive/' || pg_temp.i(_file) $$;
CREATE FUNCTION pg_temp.can(_user text, _file text) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.drive_server_open_attachment(pg_temp.i(_user), pg_temp.i(_file)) IS NOT NULL $$;

-- ------------------------------------------------------------ who may upload where
SELECT pg_temp.expect('member attaches in a channel', $q$SELECT pg_temp.up('f1', 'a', 'chat', 'priv')$q$, 'ok');
SELECT pg_temp.expect('non-member cannot attach in a private channel', $q$SELECT pg_temp.up('x', 'c', 'chat', 'priv')$q$, '42501');
SELECT pg_temp.expect('admin cannot attach in a private channel they are not in', $q$SELECT pg_temp.up('x', 'adm', 'chat', 'priv')$q$, '42501');
SELECT pg_temp.expect('posting policy applies to files', $q$SELECT pg_temp.up('x', 'a', 'chat', 'news')$q$, '42501');
SELECT pg_temp.expect('deactivated person cannot attach', $q$SELECT pg_temp.up('x', 'off', 'chat', 'pub')$q$, '42501');
SELECT pg_temp.expect('project member attaches', $q$SELECT pg_temp.up('t1', 'a', 'task', 'proj')$q$, 'ok');
SELECT pg_temp.expect('project viewer cannot attach', $q$SELECT pg_temp.up('x', 'b', 'task', 'proj')$q$, '42501');
SELECT pg_temp.expect('non-member cannot attach to a project', $q$SELECT pg_temp.up('x', 'c', 'task', 'proj')$q$, '42501');
SELECT pg_temp.expect('work team member attaches in room', $q$SELECT pg_temp.up('w1', 'a', 'work_chat', 'room')$q$, 'ok');
SELECT pg_temp.expect('outsider cannot attach in room', $q$SELECT pg_temp.up('x', 'b', 'work_chat', 'room')$q$, '42501');
SELECT pg_temp.expect('work team member attaches to work task', $q$SELECT pg_temp.up('w2', 'a', 'work_task', 'wtask')$q$, 'ok');
SELECT pg_temp.expect('own profile photo', $q$SELECT pg_temp.up('p1', 'a', 'avatar', 'a', 'image/jpeg')$q$, 'ok');
SELECT pg_temp.expect('cannot upload a photo for someone else', $q$SELECT pg_temp.up('x', 'a', 'avatar', 'b', 'image/jpeg')$q$, '42501');
SELECT pg_temp.expect('photo must be an image', $q$SELECT pg_temp.up('x', 'a', 'avatar', 'a', 'text/html')$q$, '22023');
SELECT pg_temp.expect('photo cannot be SVG', $q$SELECT pg_temp.up('x', 'a', 'avatar', 'a', 'image/svg+xml')$q$, '22023');
SELECT pg_temp.expect('admin uploads a logo', $q$SELECT pg_temp.up('l1', 'adm', 'logo', 'adm', 'image/png')$q$, 'ok');
SELECT pg_temp.expect('member cannot upload a logo', $q$SELECT pg_temp.up('x', 'a', 'logo', 'a', 'image/png')$q$, '42501');
SELECT pg_temp.expect('unknown kind refused', $q$SELECT pg_temp.up('x', 'adm', 'nope', 'adm')$q$, '42501');
SELECT pg_temp.expect('drive kind cannot be started here', $q$SELECT pg_temp.up('x', 'adm', 'drive', 'adm')$q$, '42501');
SELECT pg_temp.expect('chat files above 25 MB are allowed', $q$SELECT pg_temp.up('f_big', 'a', 'chat', 'priv', 'application/pdf', 26214401)$q$, 'ok');
SELECT pg_temp.expect('task size limit still applies', $q$SELECT pg_temp.up('x', 'a', 'task', 'proj', 'application/pdf', 26214401)$q$, '22023');

-- ------------------------------------------------------------ nothing reachable from the browser
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
SELECT pg_temp.expect('browser cannot read stored files', $q$SELECT * FROM private.stored_files$q$, '42501');
SELECT pg_temp.expect('browser cannot call server functions', $q$SELECT public.drive_server_open_attachment(auth.uid(), gen_random_uuid())$q$, '42501');
SELECT pg_temp.expect('browser cannot import files', $q$SELECT public.drive_server_import_stored('chat', gen_random_uuid(), auth.uid(), 'x', 1, 'x', 1, 'k', 's')$q$, '42501');
RESET ROLE;
SELECT pg_temp.act('nobody');

-- ------------------------------------------------------------ before it is posted
SELECT pg_temp.is_true('uploader can read before posting', $q$SELECT pg_temp.can('a', 'f1')$q$);
SELECT pg_temp.is_true('nobody else can read before posting', $q$SELECT NOT pg_temp.can('b', 'f1')$q$);

-- ------------------------------------------------------------ chat
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
INSERT INTO public.messages (id, channel_id, user_id, body) VALUES (pg_temp.i('m1'), pg_temp.i('priv'), auth.uid(), 'x'), (pg_temp.i('m2'), pg_temp.i('pub'), auth.uid(), 'y');
SELECT pg_temp.expect('a private file cannot be posted in another channel', $q$INSERT INTO public.message_attachments (message_id, channel_id, uploader_id, storage_path, file_name) VALUES (pg_temp.i('m2'), pg_temp.i('pub'), auth.uid(), pg_temp.path('pub', 'f1'), 'f')$q$, '42501');
SELECT pg_temp.expect('a task file cannot be posted in chat', $q$INSERT INTO public.message_attachments (message_id, channel_id, uploader_id, storage_path, file_name) VALUES (pg_temp.i('m1'), pg_temp.i('priv'), auth.uid(), pg_temp.path('priv', 't1'), 'f')$q$, '42501');
SELECT pg_temp.expect('an unknown file cannot be posted', $q$INSERT INTO public.message_attachments (message_id, channel_id, uploader_id, storage_path, file_name) VALUES (pg_temp.i('m1'), pg_temp.i('priv'), auth.uid(), pg_temp.i('priv') || '/drive/' || gen_random_uuid(), 'f')$q$, '42501');
SELECT pg_temp.expect('the uploader posts the file', $q$INSERT INTO public.message_attachments (id, message_id, channel_id, uploader_id, storage_path, file_name) VALUES (pg_temp.i('att1'), pg_temp.i('m1'), pg_temp.i('priv'), auth.uid(), pg_temp.path('priv', 'f1'), 'f')$q$, 'ok');
SELECT pg_temp.expect('a file can be posted only once', $q$INSERT INTO public.message_attachments (message_id, channel_id, uploader_id, storage_path, file_name) VALUES (pg_temp.i('m1'), pg_temp.i('priv'), auth.uid(), pg_temp.path('priv', 'f1'), 'f')$q$, '42501');
SELECT pg_temp.act('b');
INSERT INTO ids VALUES ('mb', gen_random_uuid());
INSERT INTO public.messages (id, channel_id, user_id, body) VALUES (pg_temp.i('mb'), pg_temp.i('priv'), auth.uid(), 'x');
RESET ROLE;
SELECT pg_temp.act('nobody');
SELECT pg_temp.up('f2', 'a', 'chat', 'priv');
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('b');
SELECT pg_temp.expect('someone else''s upload cannot be posted', $q$INSERT INTO public.message_attachments (message_id, channel_id, uploader_id, storage_path, file_name) VALUES (pg_temp.i('mb'), pg_temp.i('priv'), auth.uid(), pg_temp.path('priv', 'f2'), 'f')$q$, '42501');
RESET ROLE;
SELECT pg_temp.act('nobody');
SELECT pg_temp.is_true('channel member opens the file', $q$SELECT pg_temp.can('b', 'f1')$q$);
SELECT pg_temp.is_true('non-member cannot', $q$SELECT NOT pg_temp.can('c', 'f1')$q$);
SELECT pg_temp.is_true('admin cannot open files of a private channel they are not in', $q$SELECT NOT pg_temp.can('adm', 'f1')$q$);
SELECT pg_temp.is_true('list returns only readable files', $q$SELECT count(*) = 1 FROM public.drive_server_list_attachments(pg_temp.i('b'), ARRAY[pg_temp.i('f1'), pg_temp.i('f2'), pg_temp.i('t1'), gen_random_uuid()])$q$);
SELECT pg_temp.is_true('chat files are not public', $q$SELECT public.drive_server_open_public(pg_temp.i('f1')) IS NULL$q$);
SELECT pg_temp.is_true('chat files do not appear in any drive', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_files WHERE id = pg_temp.i('f1'))$q$);
DELETE FROM public.channel_members WHERE channel_id = pg_temp.i('priv') AND user_id = pg_temp.i('b');
SELECT pg_temp.is_true('leaving the channel ends access at once', $q$SELECT NOT pg_temp.can('b', 'f1')$q$);
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
UPDATE public.messages SET deleted_at = now() WHERE id = pg_temp.i('m1');
RESET ROLE;
SELECT pg_temp.act('nobody');
SELECT pg_temp.is_true('deleting the message closes the file for everyone', $q$SELECT NOT pg_temp.can('a', 'f1')$q$);
SELECT pg_temp.is_true('and queues it for removal', $q$SELECT EXISTS (SELECT 1 FROM public.drive_server_stored_purge_list(500) WHERE id = pg_temp.i('f1'))$q$);

-- ------------------------------------------------------------ tasks
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
SELECT pg_temp.expect('a file cannot move to another project', $q$INSERT INTO public.task_attachments (task_id, project_id, uploader_id, storage_path, file_name) VALUES (pg_temp.i('task'), pg_temp.i('proj2'), auth.uid(), pg_temp.path('proj2', 't1'), 'f')$q$, '42501');
SELECT pg_temp.expect('attach to the task', $q$INSERT INTO public.task_attachments (id, task_id, project_id, uploader_id, storage_path, file_name) VALUES (pg_temp.i('att2'), pg_temp.i('task'), pg_temp.i('proj'), auth.uid(), pg_temp.path('proj', 't1'), 'f')$q$, 'ok');
RESET ROLE;
SELECT pg_temp.act('nobody');
SELECT pg_temp.is_true('project viewer opens it', $q$SELECT pg_temp.can('b', 't1')$q$);
SELECT pg_temp.is_true('outsider cannot', $q$SELECT NOT pg_temp.can('c', 't1')$q$);
SELECT pg_temp.is_true('admin opens it', $q$SELECT pg_temp.can('adm', 't1')$q$);
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
DELETE FROM public.task_attachments WHERE id = pg_temp.i('att2');
RESET ROLE;
SELECT pg_temp.act('nobody');
SELECT pg_temp.is_true('removing the attachment closes the file', $q$SELECT NOT pg_temp.can('a', 't1')$q$);
SELECT pg_temp.up('t2', 'a', 'task', 'proj');
INSERT INTO public.task_attachments (task_id, project_id, uploader_id, storage_path, file_name) VALUES (pg_temp.i('task'), pg_temp.i('proj'), pg_temp.i('a'), pg_temp.path('proj', 't2'), 'f');
DELETE FROM public.tasks WHERE id = pg_temp.i('task');
SELECT pg_temp.is_true('deleting the task deletes its files', $q$SELECT NOT pg_temp.can('a', 't2')$q$);

-- ------------------------------------------------------------ old work module
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
INSERT INTO ids VALUES ('wm', gen_random_uuid());
SELECT pg_temp.expect('post in the old work chat', $q$INSERT INTO public.work_chat_messages (id, room_id, user_id, content, attachments) VALUES (pg_temp.i('wm'), pg_temp.i('room'), auth.uid(), 'x', jsonb_build_array(jsonb_build_object('name', 'f', 'path', pg_temp.path('room', 'w1'))))$q$, 'ok');
SELECT pg_temp.expect('a foreign file cannot be posted there', $q$INSERT INTO public.work_chat_messages (room_id, user_id, content, attachments) VALUES (pg_temp.i('room'), auth.uid(), 'x', jsonb_build_array(jsonb_build_object('name', 'f', 'path', pg_temp.path('room', 'f2'))))$q$, '42501');
SELECT pg_temp.expect('attach to an old work task', $q$INSERT INTO public.work_task_attachments (task_id, user_id, name, path) VALUES (pg_temp.i('wtask'), auth.uid(), 'f', pg_temp.path('wtask', 'w2'))$q$, 'ok');
DELETE FROM public.work_chat_messages WHERE id = pg_temp.i('wm');
RESET ROLE;
SELECT pg_temp.act('nobody');
SELECT pg_temp.is_true('deleting the work message closes its file', $q$SELECT NOT pg_temp.can('a', 'w1')$q$);
SELECT pg_temp.is_true('work task file: uploader and admin only', $q$SELECT pg_temp.can('a', 'w2') AND pg_temp.can('adm', 'w2') AND NOT pg_temp.can('b', 'w2')$q$);

-- ------------------------------------------------------------ photos and logos
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
UPDATE public.profiles SET avatar_url = '/api/drive/public/' || pg_temp.i('p1') WHERE id = auth.uid();
SELECT pg_temp.act('b');
UPDATE public.profiles SET avatar_url = '/api/drive/public/' || pg_temp.i('p1') WHERE id = auth.uid();
UPDATE public.profiles SET avatar_url = NULL WHERE id = auth.uid();
RESET ROLE;
SELECT pg_temp.act('nobody');
SELECT pg_temp.is_true('photo is public', $q$SELECT public.drive_server_open_public(pg_temp.i('p1')) IS NOT NULL$q$);
SELECT pg_temp.is_true('someone else pointing at a photo cannot delete it', $q$SELECT deleted_at IS NULL AND linked_at IS NOT NULL FROM private.stored_files WHERE id = pg_temp.i('p1')$q$);
SELECT pg_temp.up('p2', 'a', 'avatar', 'a', 'image/png');
UPDATE public.profiles SET avatar_url = '/api/drive/public/' || pg_temp.i('p2') WHERE id = pg_temp.i('a');
SELECT pg_temp.is_true('replacing a photo drops the old one', $q$SELECT public.drive_server_open_public(pg_temp.i('p1')) IS NULL AND public.drive_server_open_public(pg_temp.i('p2')) IS NOT NULL$q$);
INSERT INTO ids VALUES ('co', gen_random_uuid());
INSERT INTO public.managepay_companies (id, name, email, logo_url) VALUES (pg_temp.i('co'), 'Store check', 'x@y.z', 'https://flow.example/api/drive/public/' || pg_temp.i('l1'));
UPDATE public.managepay_companies SET logo_url = NULL WHERE id = pg_temp.i('co');
SELECT pg_temp.is_true('old invoices keep their logo', $q$SELECT public.drive_server_open_public(pg_temp.i('l1')) IS NOT NULL$q$);

-- ------------------------------------------------------------ purge
SELECT pg_temp.is_true('a fresh unposted upload is not purged', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_server_stored_purge_list(500) WHERE id = pg_temp.i('f2')) AND NOT public.drive_server_stored_purge_claim(pg_temp.i('f2'))$q$);
UPDATE private.stored_files SET created_at = now() - interval '3 days' WHERE id = pg_temp.i('f2');
SELECT pg_temp.is_true('an abandoned one is claimed', $q$SELECT public.drive_server_stored_purge_claim(pg_temp.i('f2'))$q$);
INSERT INTO ids VALUES ('m3', gen_random_uuid());
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
INSERT INTO public.messages (id, channel_id, user_id, body) VALUES (pg_temp.i('m3'), pg_temp.i('priv'), auth.uid(), 'x');
SELECT pg_temp.expect('a claimed file can no longer be posted', $q$INSERT INTO public.message_attachments (message_id, channel_id, uploader_id, storage_path, file_name) VALUES (pg_temp.i('m3'), pg_temp.i('priv'), auth.uid(), pg_temp.path('priv', 'f2'), 'f')$q$, '42501');
RESET ROLE;
SELECT pg_temp.act('nobody');
SELECT public.drive_server_stored_purge('stored', pg_temp.i('f2'));
SELECT public.drive_server_stored_purge('stored', pg_temp.i('p2'));
SELECT pg_temp.is_true('purge removes only released files', $q$SELECT NOT EXISTS (SELECT 1 FROM private.stored_files WHERE id = pg_temp.i('f2')) AND EXISTS (SELECT 1 FROM private.stored_files WHERE id = pg_temp.i('p2'))$q$);
SELECT pg_temp.is_true('a linked file is never claimed', $q$SELECT NOT public.drive_server_stored_purge_claim(pg_temp.i('p2'))$q$);

-- ------------------------------------------------------------ older files and the mover
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
INSERT INTO ids VALUES ('att3', gen_random_uuid());
SELECT pg_temp.expect('rows with an old path keep working', $q$INSERT INTO public.message_attachments (id, message_id, channel_id, uploader_id, storage_path, file_name) VALUES (pg_temp.i('att3'), pg_temp.i('m3'), pg_temp.i('priv'), auth.uid(), pg_temp.i('priv') || '/abc/report.pdf', 'f')$q$, 'ok');
RESET ROLE;
SELECT pg_temp.act('nobody');
INSERT INTO ids SELECT 'mv', public.drive_server_import_stored('chat', pg_temp.i('priv'), pg_temp.i('a'), 'report.pdf', 5, 'application/pdf', 987654321012, 'k', 'chat-files/x');
UPDATE public.message_attachments SET storage_path = pg_temp.path('priv', 'mv') WHERE id = pg_temp.i('att3');
SELECT pg_temp.is_true('a moved file opens with the same rules', $q$SELECT pg_temp.can('a', 'mv') AND NOT pg_temp.can('c', 'mv') AND NOT pg_temp.can('adm', 'mv')$q$);
SELECT pg_temp.is_true('and is listed until the original is removed', $q$SELECT EXISTS (SELECT 1 FROM public.drive_server_moved_list() WHERE id = pg_temp.i('mv') AND source = 'chat-files/x')$q$);
SELECT public.drive_server_moved_done(pg_temp.i('mv'));
SELECT pg_temp.is_true('then no longer', $q$SELECT NOT EXISTS (SELECT 1 FROM public.drive_server_moved_list() WHERE id = pg_temp.i('mv'))$q$);

-- ------------------------------------------------------------ drive uploads still work
INSERT INTO ids SELECT 'company', id FROM public.drives WHERE is_company;
INSERT INTO ids VALUES ('du', gen_random_uuid());
SELECT public.drive_server_start_upload(pg_temp.i('adm'), pg_temp.i('du'), pg_temp.i('company'), NULL, 'd.pdf', 10, NULL, 8, '1', '1', 'k');
SELECT public.drive_server_upload_sent(pg_temp.i('du'), 987654321013);
INSERT INTO ids SELECT 'df', public.drive_server_finish_upload(pg_temp.i('adm'), pg_temp.i('du'));
SELECT pg_temp.is_true('drive upload still creates a drive file', $q$SELECT EXISTS (SELECT 1 FROM public.drive_files WHERE id = pg_temp.i('df'))$q$);

SELECT CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END AS result, check_name FROM r ORDER BY n;
ROLLBACK;
