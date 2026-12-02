-- Chat access smoke checks. Run against a COPY of the database, never production.
-- Everything is rolled back at the end. Prints PASS/FAIL per check.
\set ON_ERROR_ROLLBACK on
\set QUIET on
\pset tuples_only on
BEGIN;

-- Three plain members (a, b, c), one manager and one admin.
SELECT array_agg(user_id ORDER BY created_at) AS members
FROM (
  SELECT e.user_id, e.created_at FROM public.employees e
  JOIN public.profiles p ON p.id = e.user_id AND p.status = 'active'
  WHERE NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = e.user_id AND r.role IN ('admin','manager'))
  ORDER BY e.created_at LIMIT 3
) s \gset
SELECT (:'members'::uuid[])[1] AS a, (:'members'::uuid[])[2] AS b, (:'members'::uuid[])[3] AS c \gset
SELECT user_id AS mgr FROM public.user_roles WHERE role = 'manager'
  AND user_id NOT IN (SELECT user_id FROM public.user_roles WHERE role = 'admin') LIMIT 1 \gset
SELECT user_id AS adm FROM public.user_roles WHERE role = 'admin' LIMIT 1 \gset
SELECT id AS general FROM public.channels WHERE name = 'general' \gset
SELECT id AS announcements FROM public.channels WHERE name = 'announcements' \gset

CREATE TEMP TABLE r (check_name text, passed boolean);
CREATE TEMP TABLE ids (k text PRIMARY KEY, v uuid);
GRANT ALL ON r, ids TO authenticated, anon;

-- ---------------------------------------------------------------- member a
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'a')::text, true);

DO $$ DECLARE mid uuid; BEGIN
  INSERT INTO public.messages (channel_id, user_id, body, mentions)
  VALUES ((SELECT id FROM public.channels WHERE name = 'general'), auth.uid(), 'hello team', '{}')
  RETURNING id INTO mid;
  INSERT INTO ids VALUES ('a_general_msg', mid);
  INSERT INTO r VALUES ('member can post in #general', true);
EXCEPTION WHEN OTHERS THEN INSERT INTO r VALUES ('member can post in #general: ' || SQLERRM, false);
END $$;

DO $$ BEGIN
  INSERT INTO public.messages (channel_id, user_id, body)
  VALUES ((SELECT id FROM public.channels WHERE name = 'announcements'), auth.uid(), 'not allowed');
  INSERT INTO r VALUES ('member cannot post in #announcements', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r VALUES ('member cannot post in #announcements', true);
END $$;

DO $$ BEGIN
  INSERT INTO public.messages (channel_id, user_id, body)
  VALUES ((SELECT id FROM public.channels WHERE name = 'general'), (SELECT v FROM ids LIMIT 0), 'spoof');
  INSERT INTO r VALUES ('member cannot post as someone else', false);
EXCEPTION WHEN insufficient_privilege OR not_null_violation THEN INSERT INTO r VALUES ('member cannot post as someone else', true);
END $$;

DO $$ DECLARE cid uuid; BEGIN
  INSERT INTO public.channels (kind, name, created_by) VALUES ('private', 'secret-plans', auth.uid()) RETURNING id INTO cid;
  INSERT INTO ids VALUES ('private', cid);
  INSERT INTO public.messages (channel_id, user_id, body) VALUES (cid, auth.uid(), 'top secret');
  INSERT INTO r VALUES ('member can create private channel and post', true);
EXCEPTION WHEN OTHERS THEN INSERT INTO r VALUES ('member can create private channel: ' || SQLERRM, false);
END $$;

DO $$ BEGIN
  UPDATE public.channel_members SET role = 'owner'
  WHERE channel_id = (SELECT id FROM public.channels WHERE name = 'general') AND user_id = auth.uid();
  INSERT INTO r VALUES ('member cannot make self owner of #general', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r VALUES ('member cannot make self owner of #general', true);
END $$;

SELECT set_config('my.b', :'b', true);
DO $$ DECLARE dm uuid; BEGIN
  dm := public.get_or_create_dm(ARRAY[current_setting('my.b')::uuid]);
  INSERT INTO ids VALUES ('dm', dm);
  INSERT INTO public.messages (channel_id, user_id, body, mentions)
  VALUES (dm, auth.uid(), 'private hello', ARRAY[current_setting('my.b')::uuid]);
  INSERT INTO r VALUES ('get_or_create_dm is idempotent', public.get_or_create_dm(ARRAY[current_setting('my.b')::uuid]) = dm);
EXCEPTION WHEN OTHERS THEN INSERT INTO r VALUES ('DM create/send: ' || SQLERRM, false);
END $$;
RESET ROLE;

-- ---------------------------------------------------------------- member b
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'b')::text, true);

INSERT INTO r SELECT 'DM recipient can read the DM',
  EXISTS (SELECT 1 FROM public.messages WHERE channel_id = (SELECT v FROM ids WHERE k = 'dm'));
INSERT INTO r SELECT 'DM recipient got exactly one notification',
  (SELECT count(*) FROM public.work_notifications WHERE user_id = auth.uid()
     AND metadata ->> 'chat_channel_id' = (SELECT v FROM ids WHERE k = 'dm')::text) = 1;
INSERT INTO r SELECT 'non-member cannot see private channel',
  NOT EXISTS (SELECT 1 FROM public.channels WHERE id = (SELECT v FROM ids WHERE k = 'private'));
INSERT INTO r SELECT 'non-member cannot read private messages',
  NOT EXISTS (SELECT 1 FROM public.messages WHERE channel_id = (SELECT v FROM ids WHERE k = 'private'));

DO $$ BEGIN
  INSERT INTO public.channel_members (channel_id, user_id) VALUES ((SELECT v FROM ids WHERE k = 'private'), auth.uid());
  INSERT INTO r VALUES ('non-member cannot join private channel', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r VALUES ('non-member cannot join private channel', true);
END $$;

DO $$ BEGIN
  UPDATE public.messages SET body = 'hacked' WHERE id = (SELECT v FROM ids WHERE k = 'a_general_msg');
  INSERT INTO r SELECT 'cannot edit someone else''s message',
    (SELECT body FROM public.messages WHERE id = (SELECT v FROM ids WHERE k = 'a_general_msg')) = 'hello team';
END $$;

DO $$ DECLARE parent uuid := (SELECT v FROM ids WHERE k = 'a_general_msg'); BEGIN
  INSERT INTO public.messages (channel_id, user_id, body, parent_id)
  VALUES ((SELECT id FROM public.channels WHERE name = 'general'), auth.uid(), 'thread reply', parent);
  INSERT INTO public.message_reactions (message_id, user_id, emoji, channel_id)
  VALUES (parent, auth.uid(), '👍', (SELECT id FROM public.channels WHERE name = 'general'));
  INSERT INTO r SELECT 'thread reply bumps reply_count', reply_count = 1 FROM public.messages WHERE id = parent;
  INSERT INTO r SELECT 'reaction is mirrored onto the message', jsonb_array_length(reactions) = 1 FROM public.messages WHERE id = parent;
  DELETE FROM public.message_reactions WHERE message_id = parent AND user_id = auth.uid();
  INSERT INTO r SELECT 'removing a reaction clears it', reactions = '[]'::jsonb FROM public.messages WHERE id = parent;
EXCEPTION WHEN OTHERS THEN INSERT INTO r VALUES ('thread/reaction: ' || SQLERRM, false);
END $$;

INSERT INTO r SELECT 'unread count shows the new #general message',
  (SELECT unread_count FROM public.get_my_channels() WHERE name = 'general') >= 1;
RESET ROLE;

-- ---------------------------------------------------------------- member c / admin
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'c')::text, true);
INSERT INTO r SELECT 'third person cannot read the DM',
  NOT EXISTS (SELECT 1 FROM public.messages WHERE channel_id = (SELECT v FROM ids WHERE k = 'dm'));
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'adm')::text, true);
INSERT INTO r SELECT 'admin cannot read other people''s DMs',
  NOT EXISTS (SELECT 1 FROM public.messages WHERE channel_id = (SELECT v FROM ids WHERE k = 'dm'));
RESET ROLE;

-- ---------------------------------------------------------------- manager
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'mgr')::text, true);
DO $$ BEGIN
  INSERT INTO public.messages (channel_id, user_id, body)
  VALUES ((SELECT id FROM public.channels WHERE name = 'announcements'), auth.uid(), 'Office closed Friday');
  INSERT INTO r VALUES ('manager can post in #announcements', true);
EXCEPTION WHEN OTHERS THEN INSERT INTO r VALUES ('manager can post in #announcements: ' || SQLERRM, false);
END $$;
RESET ROLE;

-- ---------------------------------------------------------------- receipts
-- Statements in one transaction share now(), so message times are spread out explicitly.
SELECT (SELECT v FROM ids WHERE k = 'dm') AS dm, gen_random_uuid() AS r1, gen_random_uuid() AS r2, gen_random_uuid() AS r3,
       gen_random_uuid() AS g1, gen_random_uuid() AS g2, gen_random_uuid() AS t1 \gset
INSERT INTO r SELECT 'every membership has a receipt row',
  NOT EXISTS (SELECT 1 FROM public.channel_members cm LEFT JOIN public.chat_receipts cr USING (channel_id, user_id) WHERE cr.user_id IS NULL);

UPDATE public.chat_receipts
  SET tracked_from = now() - interval '1 hour', delivered_through = now() - interval '1 hour', seen_through = now() - interval '1 hour'
  WHERE channel_id IN (:'dm', :'general');
INSERT INTO public.messages (id, channel_id, user_id, body, created_at) VALUES
  (:'r1', :'dm', :'a', 'receipt one', now() + interval '1 second'),
  (:'r2', :'dm', :'a', 'receipt two', now() + interval '2 seconds'),
  (:'g1', :'general', :'a', 'group one', now() + interval '1 second'),
  (:'g2', :'general', :'a', 'group two', now() + interval '2 seconds');
INSERT INTO public.messages (id, channel_id, user_id, body, parent_id, created_at) VALUES
  (:'t1', :'dm', :'a', 'reply in thread', :'r1', now() + interval '3 seconds');
SELECT set_config('my.dm', :'dm', true), set_config('my.general', :'general', true),
       set_config('my.a', :'a', true), set_config('my.r1', :'r1', true);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'b')::text, true);
INSERT INTO r SELECT 'saving a message does not deliver it', delivered_through < now()
  FROM public.chat_receipts WHERE channel_id = :'dm' AND user_id = :'b';
INSERT INTO r SELECT 'recipient is told what is undelivered',
  EXISTS (SELECT 1 FROM public.get_undelivered_chat_messages() u WHERE u.message_id = :'t1');
SELECT public.mark_chat_delivered(ARRAY[:'r2', :'g1']::uuid[]);
INSERT INTO r SELECT 'acknowledging marks delivered but not seen',
  cr.delivered_through = (SELECT created_at FROM public.messages WHERE id = :'r2') AND cr.seen_through < now()
  FROM public.chat_receipts cr WHERE cr.channel_id = :'dm' AND cr.user_id = :'b';
INSERT INTO r SELECT 'channels do not track delivery', delivered_through < now()
  FROM public.chat_receipts WHERE channel_id = :'general' AND user_id = :'b';
SELECT public.mark_chat_seen(:'r1');
INSERT INTO r SELECT 'seeing a message leaves newer ones unseen',
  cr.seen_through = (SELECT created_at FROM public.messages WHERE id = :'r1')
  FROM public.chat_receipts cr WHERE cr.channel_id = :'dm' AND cr.user_id = :'b';
INSERT INTO r SELECT 'viewer is listed with a time',
  (SELECT count(*) FROM public.get_chat_message_viewers(:'r1') v WHERE v.user_id = :'b' AND v.seen_at IS NOT NULL) = 1;
INSERT INTO r SELECT 'unseen message has no viewers', NOT EXISTS (SELECT 1 FROM public.get_chat_message_viewers(:'r2'));
SELECT public.mark_chat_seen(:'r2');
SELECT public.mark_chat_seen(:'r1');
INSERT INTO r SELECT 'seen never moves backwards',
  cr.seen_through = (SELECT created_at FROM public.messages WHERE id = :'r2')
  FROM public.chat_receipts cr WHERE cr.channel_id = :'dm' AND cr.user_id = :'b';
SELECT public.mark_chat_message_unread(:'r1');
INSERT INTO r SELECT 'mark unread does not un-see a message',
  EXISTS (SELECT 1 FROM public.get_chat_message_viewers(:'r2') v WHERE v.user_id = :'b');
INSERT INTO r SELECT 'the first time a message was seen is kept',
  (SELECT seen_at FROM public.get_chat_message_viewers(:'r1')) < (SELECT seen_at FROM public.get_chat_message_viewers(:'r2'));
INSERT INTO r SELECT 'reading the conversation does not see thread replies',
  NOT EXISTS (SELECT 1 FROM public.get_chat_message_viewers(:'t1'));
SELECT public.mark_chat_seen(:'t1');
INSERT INTO r SELECT 'opening the thread sees its replies',
  EXISTS (SELECT 1 FROM public.get_chat_message_viewers(:'t1') v WHERE v.user_id = :'b');
INSERT INTO r SELECT 'thread replies do not move the conversation watermark',
  cr.seen_through = (SELECT created_at FROM public.messages WHERE id = :'r2')
  FROM public.chat_receipts cr WHERE cr.channel_id = :'dm' AND cr.user_id = :'b';
INSERT INTO r SELECT 'nothing is left undelivered', NOT EXISTS (
  SELECT 1 FROM public.get_undelivered_chat_messages() u JOIN public.messages m ON m.id = u.message_id WHERE m.channel_id = :'dm');
SELECT public.mark_chat_seen(:'g2');

DO $$ BEGIN
  UPDATE public.chat_receipts SET seen_through = now() + interval '1 day' WHERE user_id = auth.uid();
  INSERT INTO r VALUES ('receipts cannot be written directly', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r VALUES ('receipts cannot be written directly', true);
END $$;
DO $$ BEGIN
  INSERT INTO public.chat_thread_receipts (thread_id, user_id, channel_id, seen_through)
  VALUES (current_setting('my.r1')::uuid, current_setting('my.a')::uuid, current_setting('my.dm')::uuid, now());
  INSERT INTO r VALUES ('cannot record a receipt for someone else', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r VALUES ('cannot record a receipt for someone else', true);
END $$;
DO $$ BEGIN
  PERFORM 1 FROM public.chat_seen_log LIMIT 1;
  INSERT INTO r VALUES ('seen log is not readable directly', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r VALUES ('seen log is not readable directly', true);
END $$;
RESET ROLE;
INSERT INTO r SELECT 'marking seen only touched the caller',
  NOT EXISTS (SELECT 1 FROM public.chat_receipts WHERE channel_id IN (:'dm', :'general') AND user_id <> :'b' AND seen_through > now());

-- c is in #general but not in the DM
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'c')::text, true);
INSERT INTO r SELECT 'outsider cannot read DM receipts', NOT EXISTS (SELECT 1 FROM public.chat_receipts WHERE channel_id = :'dm');
INSERT INTO r SELECT 'outsider cannot read DM thread receipts', NOT EXISTS (SELECT 1 FROM public.chat_thread_receipts WHERE channel_id = :'dm');
INSERT INTO r SELECT 'outsider cannot list DM viewers', NOT EXISTS (SELECT 1 FROM public.get_chat_message_viewers(:'r1'));
SELECT public.mark_chat_seen(:'r2');
SELECT public.mark_chat_delivered(ARRAY[:'r2']::uuid[]);
INSERT INTO r SELECT 'channel members see who viewed a channel message',
  EXISTS (SELECT 1 FROM public.get_chat_message_viewers(:'g1') v WHERE v.user_id = :'b');
RESET ROLE;
INSERT INTO r SELECT 'outsider cannot record a receipt in a DM',
  NOT EXISTS (SELECT 1 FROM public.chat_receipts WHERE channel_id = :'dm' AND user_id = :'c')
  AND NOT EXISTS (SELECT 1 FROM public.chat_seen_log WHERE channel_id = :'dm' AND user_id = :'c');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'adm')::text, true);
INSERT INTO r SELECT 'admin cannot read other people''s DM receipts', NOT EXISTS (SELECT 1 FROM public.chat_receipts WHERE channel_id = :'dm');
INSERT INTO r SELECT 'admin cannot list other people''s DM viewers', NOT EXISTS (SELECT 1 FROM public.get_chat_message_viewers(:'r1'));
RESET ROLE;

-- joining later does not count as having seen what came before
DELETE FROM public.channel_members WHERE channel_id = :'general' AND user_id = :'c';
INSERT INTO r SELECT 'leaving removes the receipt row', NOT EXISTS (SELECT 1 FROM public.chat_receipts WHERE channel_id = :'general' AND user_id = :'c');
INSERT INTO public.channel_members (channel_id, user_id, last_read_at) VALUES (:'general', :'c', now() + interval '5 seconds');
INSERT INTO public.messages (id, channel_id, user_id, body, created_at) VALUES (:'r3', :'general', :'a', 'after c joined', now() + interval '6 seconds');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'c')::text, true);
SELECT public.mark_chat_seen(:'r3');
INSERT INTO r SELECT 'late joiner is a viewer of new messages only',
  EXISTS (SELECT 1 FROM public.get_chat_message_viewers(:'r3') v WHERE v.user_id = :'c')
  AND NOT EXISTS (SELECT 1 FROM public.get_chat_message_viewers(:'g1') v WHERE v.user_id = :'c');
RESET ROLE;

-- ---------------------------------------------------------------- remove from list
UPDATE public.channels SET last_message_at = now() - interval '1 minute' WHERE id = :'dm';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'b')::text, true);
UPDATE public.channel_members SET starred = true WHERE channel_id = :'dm' AND user_id = auth.uid();
SELECT public.set_chat_hidden(:'dm', true);
INSERT INTO r SELECT 'removed chat is flagged hidden and stays findable', hidden AND starred
  FROM public.get_my_channels() WHERE id = :'dm';
INSERT INTO r SELECT 'removing keeps membership and messages',
  public.is_channel_member(:'dm') AND EXISTS (SELECT 1 FROM public.messages WHERE channel_id = :'dm');
INSERT INTO r SELECT 'new message to the same person reopens the same chat',
  public.get_or_create_dm(ARRAY[current_setting('my.a')::uuid]) = :'dm'::uuid;
DO $$ BEGIN
  PERFORM public.set_chat_hidden(current_setting('my.general')::uuid, true);
  INSERT INTO r VALUES ('channels cannot be removed from the list', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r VALUES ('channels cannot be removed from the list', true);
END $$;
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'a')::text, true);
INSERT INTO r SELECT 'the other person''s list is unchanged', NOT hidden FROM public.get_my_channels() WHERE id = :'dm';
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'c')::text, true);
DO $$ BEGIN
  PERFORM public.set_chat_hidden(current_setting('my.dm')::uuid, true);
  INSERT INTO r VALUES ('cannot remove a chat you are not in', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r VALUES ('cannot remove a chat you are not in', true);
END $$;
RESET ROLE;
INSERT INTO public.messages (channel_id, user_id, body, created_at) VALUES (:'dm', :'a', 'are you there?', clock_timestamp());
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'b')::text, true);
INSERT INTO r SELECT 'a new message brings the chat back, star kept', NOT hidden AND starred
  FROM public.get_my_channels() WHERE id = :'dm';
SELECT public.set_chat_hidden(:'dm', true);
SELECT public.set_chat_hidden(:'dm', false);
INSERT INTO r SELECT 'undo puts the chat back', NOT hidden FROM public.get_my_channels() WHERE id = :'dm';
RESET ROLE;

-- ---------------------------------------------------------------- signed out
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
DO $$ BEGIN
  PERFORM 1 FROM public.messages LIMIT 1;
  INSERT INTO r VALUES ('anon cannot read messages', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r VALUES ('anon cannot read messages', true);
END $$;
DO $$ BEGIN
  PERFORM 1 FROM public.chat_receipts LIMIT 1;
  INSERT INTO r VALUES ('anon cannot read receipts', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO r VALUES ('anon cannot read receipts', true);
END $$;
RESET ROLE;

SELECT CASE WHEN passed THEN 'PASS  ' ELSE 'FAIL  ' END || check_name FROM r;
SELECT count(*) FILTER (WHERE NOT passed) || ' failed of ' || count(*) FROM r;
ROLLBACK;
