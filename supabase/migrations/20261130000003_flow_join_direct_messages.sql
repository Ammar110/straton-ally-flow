-- Send one system notice from each new Flow member to every active teammate.
-- The final block is the one-time, idempotent backfill for existing members.

SET statement_timeout = '5min';

CREATE UNIQUE INDEX IF NOT EXISTS messages_flow_join_once_idx
  ON public.messages (channel_id, ((metadata ->> 'subject_user_id')))
  WHERE author_kind = 'system' AND metadata ->> 'event' = 'user_joined_flow';

CREATE OR REPLACE FUNCTION private.send_flow_join_notice(_sender uuid, _recipient uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  dm_id uuid;
  sender_name text;
  inserted integer;
BEGIN
  IF _sender IS NULL OR _recipient IS NULL OR _sender = _recipient THEN
    RETURN 0;
  END IF;

  SELECT p.full_name INTO sender_name
  FROM public.profiles p WHERE p.id = _sender AND p.status = 'active';
  IF sender_name IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = _recipient AND p.status = 'active'
  ) THEN
    RETURN 0;
  END IF;

  -- Serialize this pair so concurrent backfills or signups reuse the same DM.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'flow-join:' || least(_sender::text, _recipient::text) || ':' || greatest(_sender::text, _recipient::text), 0
  ));

  SELECT c.id INTO dm_id
  FROM public.channel_members mine
  JOIN public.channel_members theirs ON theirs.channel_id = mine.channel_id AND theirs.user_id = _recipient
  JOIN public.channels c ON c.id = mine.channel_id AND c.kind = 'dm'
  WHERE mine.user_id = _sender
    AND NOT EXISTS (
      SELECT 1 FROM public.channel_members extra
      WHERE extra.channel_id = c.id AND extra.user_id NOT IN (_sender, _recipient)
    )
  ORDER BY c.created_at, c.id
  LIMIT 1;

  IF dm_id IS NULL THEN
    INSERT INTO public.channels (kind, created_by) VALUES ('dm', _sender) RETURNING id INTO dm_id;
    INSERT INTO public.channel_members (channel_id, user_id)
    VALUES (dm_id, _sender), (dm_id, _recipient)
    ON CONFLICT DO NOTHING;
  END IF;

  INSERT INTO public.messages (channel_id, user_id, author_kind, body, metadata)
  VALUES (
    dm_id, _sender, 'system', 'joined Flow',
    pg_catalog.jsonb_build_object('event', 'user_joined_flow', 'subject_user_id', _sender, 'subject_name', sender_name)
  )
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted;
END;
$$;

REVOKE ALL ON FUNCTION private.send_flow_join_notice(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.announce_flow_join(_sender uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  teammate record;
  inserted integer := 0;
BEGIN
  FOR teammate IN
    SELECT id FROM public.profiles WHERE status = 'active' AND id <> _sender ORDER BY id
  LOOP
    inserted := inserted + private.send_flow_join_notice(_sender, teammate.id);
  END LOOP;
  RETURN inserted;
END;
$$;

REVOKE ALL ON FUNCTION private.announce_flow_join(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.handle_flow_join_profile()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status <> 'active' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM private.announce_flow_join(NEW.id);
  ELSIF OLD.status IS DISTINCT FROM 'active' THEN
    PERFORM private.announce_flow_join(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.handle_flow_join_profile() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS handle_flow_join_profile ON public.profiles;
CREATE TRIGGER handle_flow_join_profile
  AFTER INSERT OR UPDATE OF status ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.handle_flow_join_profile();

-- A system event is authored by its subject for DM ownership and unread counts,
-- but sending it must not mark that person's earlier incoming messages as read.
CREATE OR REPLACE FUNCTION public.handle_new_message()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  ch record;
  author_name text;
  preview text;
  target uuid;
  link text;
BEGIN
  SELECT id, kind, name INTO ch FROM public.channels WHERE id = NEW.channel_id;

  IF NEW.parent_id IS NOT NULL THEN
    UPDATE public.messages
       SET reply_count = reply_count + 1, last_reply_at = NEW.created_at
     WHERE id = NEW.parent_id;
  END IF;

  UPDATE public.channels SET last_message_at = NEW.created_at WHERE id = NEW.channel_id;

  IF NEW.user_id IS NOT NULL AND NEW.parent_id IS NULL AND NEW.author_kind = 'user' THEN
    UPDATE public.channel_members SET last_read_at = NEW.created_at
     WHERE channel_id = NEW.channel_id AND user_id = NEW.user_id;
  END IF;

  IF NEW.author_kind <> 'user' THEN
    RETURN NEW;
  END IF;

  SELECT full_name INTO author_name FROM public.profiles WHERE id = NEW.user_id;
  preview := NEW.body;
  FOREACH target IN ARRAY NEW.mentions LOOP
    preview := replace(preview, '<@' || target || '>',
      '@' || coalesce((SELECT full_name FROM public.profiles WHERE id = target), 'someone'));
  END LOOP;
  preview := left(regexp_replace(preview, '\s+', ' ', 'g'), 140);
  link := '/chat/' || NEW.channel_id
          || CASE WHEN NEW.parent_id IS NOT NULL THEN '?thread=' || NEW.parent_id ELSE '' END;

  FOREACH target IN ARRAY NEW.mentions LOOP
    IF target <> NEW.user_id AND public.can_read_channel(NEW.channel_id, target) THEN
      INSERT INTO public.work_notifications (user_id, actor_id, message_id, type, title, body, action_url, metadata)
      VALUES (
        target, NEW.user_id, NEW.id, 'mention',
        coalesce(author_name, 'Someone') || CASE WHEN ch.kind = 'dm' THEN ' mentioned you' ELSE ' mentioned you in #' || ch.name END,
        preview, link,
        jsonb_build_object('chat_channel_id', NEW.channel_id, 'chat_message_id', NEW.id)
      );
    END IF;
  END LOOP;

  IF ch.kind = 'dm' THEN
    INSERT INTO public.work_notifications (user_id, actor_id, message_id, type, title, body, action_url, metadata)
    SELECT cm.user_id, NEW.user_id, NEW.id, 'message',
           'New message from ' || coalesce(author_name, 'someone'),
           preview, link,
           jsonb_build_object('chat_channel_id', NEW.channel_id, 'chat_message_id', NEW.id)
    FROM public.channel_members cm
    WHERE cm.channel_id = NEW.channel_id
      AND cm.user_id <> NEW.user_id
      AND cm.muted = false
      AND NOT (cm.user_id = ANY (NEW.mentions));
  END IF;

  RETURN NEW;
END;
$$;

DO $$
DECLARE
  member record;
  total integer := 0;
BEGIN
  FOR member IN SELECT id FROM public.profiles WHERE status = 'active' ORDER BY created_at, id LOOP
    total := total + private.announce_flow_join(member.id);
  END LOOP;
  RAISE NOTICE 'Created % Flow join direct messages', total;
END;
$$;

RESET statement_timeout;
