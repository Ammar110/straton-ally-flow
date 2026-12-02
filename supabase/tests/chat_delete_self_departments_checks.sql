-- Checks for 20261204000001_chat_delete_self_departments.sql. Every line must say PASS.
-- Rolls itself back, but never run it on production.
BEGIN;
CREATE TEMP TABLE r (n serial, check_name text, passed boolean);
CREATE TEMP TABLE ids (k text PRIMARY KEY, v uuid DEFAULT gen_random_uuid());
GRANT ALL ON r, ids TO authenticated, anon;
GRANT ALL ON SEQUENCE r_n_seq TO authenticated, anon;
INSERT INTO ids (k) VALUES ('admin'), ('a'), ('b'), ('dept'), ('pub'), ('priv'), ('def'), ('dm'), ('msg');
INSERT INTO auth.users (id, email) SELECT v, k || '-del@example.test' FROM ids WHERE k IN ('admin', 'a', 'b');
INSERT INTO public.profiles (id, email, full_name) SELECT v, k || '-del@example.test', 'Person ' || k FROM ids WHERE k IN ('admin', 'a', 'b') ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
INSERT INTO public.user_roles (user_id, role) VALUES ((SELECT v FROM ids WHERE k = 'admin'), 'admin') ON CONFLICT DO NOTHING;
INSERT INTO public.departments (id, name) VALUES ((SELECT v FROM ids WHERE k = 'dept'), 'Delete-check design');
INSERT INTO public.employees (user_id, employee_id, designation, joining_date, department_id)
  VALUES ((SELECT v FROM ids WHERE k = 'a'), 'DELCHK-1', 'Designer', current_date, (SELECT v FROM ids WHERE k = 'dept'));

CREATE FUNCTION pg_temp.i(_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM ids WHERE k = _k $$;
CREATE FUNCTION pg_temp.act(_k text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.i(_k), 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', pg_temp.i(_k)::text, true);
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

INSERT INTO public.channels (id, kind, name, created_by) VALUES (pg_temp.i('priv'), 'private', 'delete-check-private', pg_temp.i('a'));
INSERT INTO public.channel_members (channel_id, user_id) VALUES (pg_temp.i('priv'), pg_temp.i('b'));
INSERT INTO public.messages (id, channel_id, user_id, body) VALUES (pg_temp.i('msg'), pg_temp.i('priv'), pg_temp.i('a'), 'to be deleted');
INSERT INTO public.work_notifications (user_id, type, title, metadata) VALUES (pg_temp.i('b'), 'message', 'x', jsonb_build_object('chat_channel_id', pg_temp.i('priv')));
INSERT INTO public.channels (id, kind, name, created_by, is_default) VALUES (pg_temp.i('def'), 'public', 'delete-check-default', pg_temp.i('a'), true);

-- ------------------------------------------------------------ deleting a channel
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
SELECT pg_temp.expect('its owner, not an admin, can''t delete it', $q$SELECT public.delete_channel(pg_temp.i('priv'))$q$, '42501');
SELECT pg_temp.act('admin');
SELECT pg_temp.expect('nor can an admin delete a default channel', $q$SELECT public.delete_channel(pg_temp.i('def'))$q$, '42501');
SELECT pg_temp.expect('an admin deletes a channel they are not in', $q$SELECT public.delete_channel(pg_temp.i('priv'))$q$, 'ok');
SELECT pg_temp.expect('a second time says it is gone', $q$SELECT public.delete_channel(pg_temp.i('priv'))$q$, 'P0002');
RESET ROLE;
SELECT pg_temp.is_true('the channel, its members and messages are gone', $q$SELECT NOT EXISTS (SELECT 1 FROM public.channels WHERE id = pg_temp.i('priv')) AND NOT EXISTS (SELECT 1 FROM public.channel_members WHERE channel_id = pg_temp.i('priv')) AND NOT EXISTS (SELECT 1 FROM public.messages WHERE id = pg_temp.i('msg'))$q$);
SELECT pg_temp.is_true('and so are notifications that led there', $q$SELECT NOT EXISTS (SELECT 1 FROM public.work_notifications WHERE metadata->>'chat_channel_id' = pg_temp.i('priv')::text)$q$);
SELECT pg_temp.is_true('the browser can call it, nobody signed out can', $q$SELECT has_function_privilege('authenticated', 'public.delete_channel(uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.delete_channel(uuid)', 'EXECUTE')$q$);

-- ------------------------------------------------------------ yourself
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
CREATE TEMP TABLE got (k text, v uuid);
GRANT ALL ON got TO authenticated;
INSERT INTO got SELECT 'self', public.get_or_create_dm('{}');
INSERT INTO got SELECT 'again', public.get_or_create_dm(ARRAY[auth.uid()]);
INSERT INTO got SELECT 'pair', public.get_or_create_dm(ARRAY[pg_temp.i('b')]);
SELECT pg_temp.is_true('nobody chosen opens the conversation with yourself, the same one each time', $q$SELECT (SELECT v FROM got WHERE k = 'self') = (SELECT v FROM got WHERE k = 'again') AND (SELECT v FROM got WHERE k = 'self') <> (SELECT v FROM got WHERE k = 'pair')$q$);
SELECT pg_temp.is_true('only you are in it', $q$SELECT array_agg(user_id) = ARRAY[auth.uid()] FROM public.channel_members WHERE channel_id = (SELECT v FROM got WHERE k = 'self')$q$);
SELECT pg_temp.is_true('it is in your list, with nobody else', $q$SELECT dm_user_ids = '{}' FROM public.get_my_channels() WHERE id = (SELECT v FROM got WHERE k = 'self')$q$);
SELECT pg_temp.expect('you can write in it', $q$INSERT INTO public.messages (channel_id, user_id, body) VALUES ((SELECT v FROM got WHERE k = 'self'), auth.uid(), 'note to self')$q$, 'ok');
SELECT pg_temp.is_true('without it counting as unread or notifying anybody', $q$SELECT unread_count = 0 FROM public.get_my_channels() WHERE id = (SELECT v FROM got WHERE k = 'self')$q$);
SELECT pg_temp.act('b');
SELECT pg_temp.is_true('nobody else can see it', $q$SELECT NOT EXISTS (SELECT 1 FROM public.messages WHERE channel_id = (SELECT v FROM got WHERE k = 'self'))$q$);
SELECT pg_temp.expect('a conversation with too many is still refused', $q$SELECT public.get_or_create_dm(ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 9)))$q$, 'P0001');
RESET ROLE;
SELECT pg_temp.is_true('nobody was notified of a note to self', $q$SELECT NOT EXISTS (SELECT 1 FROM public.work_notifications WHERE body LIKE '%note to self%')$q$);

-- ------------------------------------------------------------ departments
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('b');
SELECT pg_temp.is_true('the people list says who is in which department', $q$SELECT department = 'Delete-check design' AND department_id = pg_temp.i('dept') FROM public.get_chat_directory() WHERE user_id = pg_temp.i('a')$q$);
SELECT pg_temp.is_true('and leaves it empty for those without one', $q$SELECT department IS NULL FROM public.get_chat_directory() WHERE user_id = pg_temp.i('b')$q$);
RESET ROLE;

SELECT CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END AS result, check_name FROM r ORDER BY n;
ROLLBACK;
