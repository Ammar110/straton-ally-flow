-- Checks for 20261202235900_jam_status_public_channels.sql. Every line must say PASS.
-- Rolls itself back, but never run it on production.
BEGIN;
CREATE TEMP TABLE r (n serial, check_name text, passed boolean);
CREATE TEMP TABLE ids (k text PRIMARY KEY, v uuid DEFAULT gen_random_uuid());
GRANT ALL ON r, ids TO authenticated, anon;
GRANT ALL ON SEQUENCE r_n_seq TO authenticated, anon;
INSERT INTO ids (k) VALUES ('a'), ('b'), ('c'), ('off'), ('new'), ('pub'), ('priv'), ('dm');
INSERT INTO auth.users (id, email) SELECT v, k || '-jam@example.test' FROM ids WHERE k IN ('a', 'b', 'c', 'off', 'new');
INSERT INTO public.profiles (id, email, full_name) SELECT v, k || '-jam@example.test', 'Person ' || k FROM ids WHERE k IN ('a', 'b', 'c', 'off', 'new') ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name;
UPDATE public.profiles SET status = 'inactive' WHERE id = (SELECT v FROM ids WHERE k = 'off');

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

-- ------------------------------------------------------------ public channels
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
SELECT pg_temp.expect('somebody creates a public channel', $q$INSERT INTO public.channels (id, kind, name, created_by) VALUES (pg_temp.i('pub'), 'public', 'jam-check-public', auth.uid())$q$, 'ok');
SELECT pg_temp.expect('and a private one', $q$INSERT INTO public.channels (id, kind, name, created_by) VALUES (pg_temp.i('priv'), 'private', 'jam-check-private', auth.uid())$q$, 'ok');
RESET ROLE;
SELECT pg_temp.is_true('everyone active is in the public one', $q$SELECT NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.status = 'active' AND NOT EXISTS (SELECT 1 FROM public.channel_members m WHERE m.channel_id = pg_temp.i('pub') AND m.user_id = p.id))$q$);
SELECT pg_temp.is_true('deactivated people are not', $q$SELECT NOT EXISTS (SELECT 1 FROM public.channel_members WHERE channel_id = pg_temp.i('pub') AND user_id = pg_temp.i('off'))$q$);
SELECT pg_temp.is_true('its creator owns it, the others do not', $q$SELECT bool_and((role = 'owner') = (user_id = pg_temp.i('a'))) FROM public.channel_members WHERE channel_id = pg_temp.i('pub')$q$);
SELECT pg_temp.is_true('the private one has only its creator', $q$SELECT count(*) = 1 FROM public.channel_members WHERE channel_id = pg_temp.i('priv')$q$);
SELECT pg_temp.is_true('nobody sees old messages as unread', $q$SELECT bool_and(last_read_at >= now()) FROM public.channel_members WHERE channel_id = pg_temp.i('pub')$q$);
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('b');
DELETE FROM public.channel_members WHERE channel_id = pg_temp.i('pub') AND user_id = auth.uid();
SELECT pg_temp.act('a');
UPDATE public.channels SET topic = 'changed', name = 'jam-check-renamed' WHERE id = pg_temp.i('pub');
RESET ROLE;
SELECT pg_temp.is_true('who leaves is not added again by a change', $q$SELECT NOT EXISTS (SELECT 1 FROM public.channel_members WHERE channel_id = pg_temp.i('pub') AND user_id = pg_temp.i('b'))$q$);
UPDATE public.channels SET kind = 'public' WHERE id = pg_temp.i('priv');
SELECT pg_temp.is_true('a private channel made public gets everyone', $q$SELECT EXISTS (SELECT 1 FROM public.channel_members WHERE channel_id = pg_temp.i('priv') AND user_id = pg_temp.i('c'))$q$);
DELETE FROM public.channel_members WHERE user_id = pg_temp.i('new');
INSERT INTO public.employees (user_id, employee_id, designation, joining_date) VALUES (pg_temp.i('new'), 'JAMCHK-1', 'Tester', current_date);
SELECT pg_temp.is_true('a new employee joins every public channel', $q$SELECT NOT EXISTS (SELECT 1 FROM public.channels c WHERE c.kind = 'public' AND c.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM public.channel_members m WHERE m.channel_id = c.id AND m.user_id = pg_temp.i('new')))$q$);

-- ------------------------------------------------------------ statuses
SET LOCAL ROLE authenticated;
SELECT pg_temp.act('a');
SELECT pg_temp.expect('people set their own status', $q$INSERT INTO public.user_statuses (user_id, emoji, text, clears_at) VALUES (auth.uid(), '📅', '  In a meeting ', now() + interval '1 hour')$q$, 'ok');
SELECT pg_temp.expect('but nobody else''s', $q$INSERT INTO public.user_statuses (user_id, text) VALUES (pg_temp.i('b'), 'x')$q$, '42501');
SELECT pg_temp.expect('a long text is refused', $q$UPDATE public.user_statuses SET text = repeat('x', 101) WHERE user_id = auth.uid()$q$, '23514');
SELECT pg_temp.expect('several lines are refused', $q$UPDATE public.user_statuses SET text = E'a\nb' WHERE user_id = auth.uid()$q$, '23514');
SELECT pg_temp.act('b');
SELECT pg_temp.is_true('everyone sees it, trimmed', $q$SELECT emoji = '📅' AND text = 'In a meeting' FROM public.user_statuses WHERE user_id = pg_temp.i('a')$q$);
UPDATE public.user_statuses SET text = 'hacked' WHERE user_id = pg_temp.i('a');
SELECT pg_temp.is_true('nobody else changes it', $q$SELECT text = 'In a meeting' FROM public.user_statuses WHERE user_id = pg_temp.i('a')$q$);
SELECT pg_temp.expect('or removes it', $q$DELETE FROM public.user_statuses WHERE user_id = pg_temp.i('a')$q$, '42501');
SELECT pg_temp.expect('or moves it to somebody else', $q$INSERT INTO public.user_statuses (user_id) VALUES (auth.uid()); UPDATE public.user_statuses SET user_id = pg_temp.i('c') WHERE user_id = auth.uid()$q$, '42501');
SELECT pg_temp.act('off');
SELECT pg_temp.is_true('deactivated people see none', $q$SELECT NOT EXISTS (SELECT 1 FROM public.user_statuses)$q$);
SELECT pg_temp.expect('and set none', $q$INSERT INTO public.user_statuses (user_id) VALUES (auth.uid())$q$, '42501');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.expect('visitors see none', $q$SELECT * FROM public.user_statuses$q$, '42501');
RESET ROLE;
SELECT pg_temp.is_true('pausing lasts until its time', $q$SELECT NOT private.notifications_paused(pg_temp.i('a'))$q$);
UPDATE public.user_statuses SET dnd_until = now() + interval '1 minute', focus = true WHERE user_id = pg_temp.i('a');
SELECT pg_temp.is_true('then it is on', $q$SELECT private.notifications_paused(pg_temp.i('a'))$q$);
UPDATE public.user_statuses SET dnd_until = now() - interval '1 minute' WHERE user_id = pg_temp.i('a');
SELECT pg_temp.is_true('and off by itself', $q$SELECT NOT private.notifications_paused(pg_temp.i('a'))$q$);

-- ------------------------------------------------------------ Jam
INSERT INTO public.channels (id, kind, created_by) VALUES (pg_temp.i('dm'), 'dm', pg_temp.i('a'));
INSERT INTO public.channel_members (channel_id, user_id) VALUES (pg_temp.i('dm'), pg_temp.i('a')), (pg_temp.i('dm'), pg_temp.i('b')), (pg_temp.i('dm'), pg_temp.i('c')), (pg_temp.i('dm'), pg_temp.i('off')) ON CONFLICT DO NOTHING;
UPDATE public.channel_members SET muted = true WHERE channel_id = pg_temp.i('dm') AND user_id = pg_temp.i('c');
SELECT pg_temp.is_true('a Jam in a direct conversation is announced', $q$SELECT public.announce_chat_huddle(pg_temp.i('dm'), 'RM_jamcheck1', pg_temp.i('a'), 'ignored')$q$);
SELECT pg_temp.is_true('it rings for the other person, naming the caller', $q$SELECT title = 'Person a is calling' AND (metadata->>'ring')::boolean AND metadata->>'caller_id' = pg_temp.i('a')::text AND action_url LIKE '/chat/%room=RM_jamcheck1' FROM public.work_notifications WHERE user_id = pg_temp.i('b') AND metadata->>'huddle_room_sid' = 'RM_jamcheck1'$q$);
SELECT pg_temp.is_true('not for the caller, who muted it, or who left Flow', $q$SELECT count(*) = 1 FROM public.work_notifications WHERE metadata->>'huddle_room_sid' = 'RM_jamcheck1'$q$);
SELECT pg_temp.is_true('and only once', $q$SELECT NOT public.announce_chat_huddle(pg_temp.i('dm'), 'RM_jamcheck1', pg_temp.i('b'), 'x')$q$);
SELECT pg_temp.is_true('in a channel it does not ring', $q$SELECT public.announce_chat_huddle(pg_temp.i('pub'), 'RM_jamcheck2', pg_temp.i('a'), 'x')$q$);
SELECT pg_temp.is_true('and says where', $q$SELECT bool_and(title = 'Jam in #jam-check-renamed' AND body = 'Person a started a Jam.' AND NOT (metadata->>'ring')::boolean) FROM public.work_notifications WHERE metadata->>'huddle_room_sid' = 'RM_jamcheck2'$q$);
SELECT pg_temp.expect('only members start one', $q$SELECT public.announce_chat_huddle(pg_temp.i('dm'), 'RM_jamcheck3', pg_temp.i('new'), 'x')$q$, 'P0001');
SELECT pg_temp.is_true('no old name is left', $q$SELECT NOT EXISTS (SELECT 1 FROM public.work_notifications WHERE title ILIKE '%huddle%' OR body ILIKE '%huddle%')$q$);
SELECT pg_temp.is_true('the browser can''t announce', $q$SELECT NOT has_function_privilege('authenticated', 'public.announce_chat_huddle(uuid,text,uuid,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'private.notifications_paused(uuid)', 'EXECUTE')$q$);

SELECT CASE WHEN passed THEN 'PASS' ELSE 'FAIL' END AS result, check_name FROM r ORDER BY n;
ROLLBACK;
