-- Run after the inactive chat migration against a COPY of the database.
-- Uses an existing pair of active employees and rolls back every change.
\set ON_ERROR_ROLLBACK on
\set QUIET on
\pset tuples_only on
BEGIN;

SELECT user_id AS a FROM public.employees e
JOIN public.profiles p ON p.id = e.user_id AND p.status = 'active'
ORDER BY e.created_at LIMIT 1 \gset
SELECT user_id AS b FROM public.employees e
JOIN public.profiles p ON p.id = e.user_id AND p.status = 'active'
WHERE e.user_id <> :'a'::uuid
ORDER BY e.created_at LIMIT 1 \gset

CREATE TEMP TABLE checks (name text, passed boolean);
GRANT ALL ON checks TO authenticated;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'a')::text, true);
SELECT public.get_or_create_dm(ARRAY[:'b'::uuid]) AS dm \gset
SELECT set_config('my.dm', :'dm', true);
INSERT INTO public.messages (channel_id, user_id, body)
VALUES (:'dm', auth.uid(), 'Historical message');
RESET ROLE;

UPDATE public.profiles SET status = 'inactive' WHERE id = :'b';

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', json_build_object('sub', :'a')::text, true);

INSERT INTO checks SELECT 'former teammate keeps their name',
  EXISTS (SELECT 1 FROM public.get_chat_directory() WHERE user_id = :'b' AND status = 'inactive' AND full_name <> '');
INSERT INTO checks SELECT 'old messages remain readable',
  EXISTS (SELECT 1 FROM public.messages WHERE channel_id = :'dm' AND body = 'Historical message');
INSERT INTO checks SELECT 'DM posting is disabled', NOT public.can_post_in_channel(:'dm');

DO $$ DECLARE changed integer; BEGIN
  UPDATE public.messages SET body = 'edited after deactivation'
  WHERE channel_id = current_setting('my.dm')::uuid AND user_id = auth.uid();
  GET DIAGNOSTICS changed = ROW_COUNT;
  INSERT INTO checks VALUES ('old messages cannot be edited', changed = 0);
END $$;

DO $$ BEGIN
  INSERT INTO public.messages (channel_id, user_id, body)
  VALUES (current_setting('my.dm')::uuid, auth.uid(), 'should fail');
  INSERT INTO checks VALUES ('new messages are blocked', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO checks VALUES ('new messages are blocked', true);
END $$;

DO $$ BEGIN
  INSERT INTO public.scheduled_chat_messages (channel_id, user_id, body, send_at)
  VALUES (current_setting('my.dm')::uuid, auth.uid(), 'should fail', now() + interval '1 hour');
  INSERT INTO checks VALUES ('scheduled messages are blocked', false);
EXCEPTION WHEN insufficient_privilege THEN INSERT INTO checks VALUES ('scheduled messages are blocked', true);
END $$;

RESET ROLE;
SELECT CASE WHEN passed THEN 'PASS  ' ELSE 'FAIL  ' END || name FROM checks;
SELECT count(*) FILTER (WHERE NOT passed) || ' failed of ' || count(*) FROM checks;
ROLLBACK;
