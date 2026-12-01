-- Delivered / seen receipts.
--
-- Every member has one row per conversation with two watermarks, so ticks and
-- view counts for any number of messages come from at most one row per member.
-- The time each person saw a message comes from an append-only log that gets one
-- row each time someone's watermark moves, however many messages that covers.
--
-- These watermarks are separate from channel_members.last_read_at, which
-- "Mark unread" moves backwards: a message that has been seen stays seen.
-- Clients can only write through the functions below, as themselves, and only
-- by naming a message their app has actually received.

CREATE TABLE IF NOT EXISTS public.chat_receipts (
  channel_id uuid NOT NULL,
  user_id uuid NOT NULL,
  -- Messages up to here predate tracking for this member (joined later, or
  -- already read before receipts existed), so they have no receipt either way.
  tracked_from timestamptz NOT NULL,
  -- Newest message this member's app has received (direct messages only).
  delivered_through timestamptz NOT NULL,
  -- Newest top-level message this member has had on screen.
  seen_through timestamptz NOT NULL,
  PRIMARY KEY (channel_id, user_id),
  FOREIGN KEY (channel_id, user_id) REFERENCES public.channel_members (channel_id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS chat_receipts_user_idx ON public.chat_receipts (user_id);

-- Reading a conversation does not show its threads, so replies are tracked apart.
CREATE TABLE IF NOT EXISTS public.chat_thread_receipts (
  thread_id uuid NOT NULL REFERENCES public.messages (id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  seen_through timestamptz NOT NULL,
  PRIMARY KEY (thread_id, user_id),
  FOREIGN KEY (channel_id, user_id) REFERENCES public.channel_members (channel_id, user_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS chat_thread_receipts_member_idx ON public.chat_thread_receipts (channel_id, user_id);

CREATE TABLE IF NOT EXISTS public.chat_seen_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  channel_id uuid NOT NULL,
  user_id uuid NOT NULL,
  thread_id uuid REFERENCES public.messages (id) ON DELETE CASCADE,
  seen_through timestamptz NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (channel_id, user_id) REFERENCES public.channel_members (channel_id, user_id) ON DELETE CASCADE
);
-- One probe per member answers "when did they first see this message?".
CREATE INDEX IF NOT EXISTS chat_seen_log_lookup_idx
  ON public.chat_seen_log (channel_id, user_id, thread_id, seen_through) INCLUDE (seen_at);
CREATE INDEX IF NOT EXISTS chat_seen_log_thread_idx ON public.chat_seen_log (thread_id) WHERE thread_id IS NOT NULL;

-- Newest message per conversation, replies included, for delivery catch-up.
CREATE INDEX IF NOT EXISTS messages_channel_all_created_idx ON public.messages (channel_id, created_at DESC);

ALTER TABLE public.chat_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_thread_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_seen_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_receipts, public.chat_thread_receipts, public.chat_seen_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.chat_receipts, public.chat_thread_receipts TO authenticated;

DROP POLICY IF EXISTS chat_receipts_select ON public.chat_receipts;
CREATE POLICY chat_receipts_select ON public.chat_receipts FOR SELECT TO authenticated
  USING (public.can_read_channel(channel_id));
DROP POLICY IF EXISTS chat_thread_receipts_select ON public.chat_thread_receipts;
CREATE POLICY chat_thread_receipts_select ON public.chat_thread_receipts FOR SELECT TO authenticated
  USING (public.can_read_channel(channel_id));
-- chat_seen_log has no policy on purpose: it is read through get_chat_message_viewers().

-- A membership and its receipt row live and die together.
CREATE OR REPLACE FUNCTION public.start_chat_receipts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.chat_receipts (channel_id, user_id, tracked_from, delivered_through, seen_through)
  VALUES (NEW.channel_id, NEW.user_id, NEW.last_read_at, NEW.last_read_at, NEW.last_read_at)
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.start_chat_receipts() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS start_chat_receipts ON public.channel_members;
CREATE TRIGGER start_chat_receipts AFTER INSERT ON public.channel_members
  FOR EACH ROW EXECUTE FUNCTION public.start_chat_receipts();

-- Existing members: what is unread today can still become seen. Anything
-- already read has no recorded time, so it gets no receipt rather than a made-up one.
INSERT INTO public.chat_receipts (channel_id, user_id, tracked_from, delivered_through, seen_through)
SELECT cm.channel_id, cm.user_id, s.start_at, s.start_at, s.start_at
FROM public.channel_members cm
CROSS JOIN LATERAL (SELECT least(cm.last_read_at, now()) AS start_at) s
ON CONFLICT DO NOTHING;

-- Called by the recipient's app once it holds the messages.
CREATE OR REPLACE FUNCTION public.mark_chat_delivered(_message_ids uuid[])
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.chat_receipts r
     SET delivered_through = t.newest
    FROM (
      SELECT m.channel_id, max(m.created_at) AS newest
      FROM public.messages m
      JOIN public.channels c ON c.id = m.channel_id AND c.kind = 'dm'
      WHERE m.id = ANY (_message_ids[1:500]) AND m.user_id IS DISTINCT FROM auth.uid()
      GROUP BY m.channel_id
    ) t
   WHERE r.channel_id = t.channel_id AND r.user_id = auth.uid() AND r.delivered_through < t.newest
$$;

-- What arrived while this person's app was closed: the newest message by someone
-- else in each of their DMs. The app acknowledges with mark_chat_delivered().
CREATE OR REPLACE FUNCTION public.get_undelivered_chat_messages()
RETURNS TABLE (message_id uuid, channel_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT newest.id, r.channel_id
  FROM public.chat_receipts r
  JOIN public.channels c ON c.id = r.channel_id AND c.kind = 'dm' AND c.last_message_at > r.delivered_through
  CROSS JOIN LATERAL (
    SELECT m.id FROM public.messages m
    WHERE m.channel_id = r.channel_id AND m.created_at > r.delivered_through
      AND m.user_id IS DISTINCT FROM auth.uid()
    ORDER BY m.created_at DESC LIMIT 1
  ) newest
  WHERE r.user_id = auth.uid()
  LIMIT 500
$$;

-- Called with the newest message on screen. Covers everything before it in the
-- same list (the conversation, or one thread) and never moves backwards.
CREATE OR REPLACE FUNCTION public.mark_chat_seen(_message_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target record;
BEGIN
  SELECT m.channel_id, m.parent_id, m.created_at INTO target
  FROM public.messages m
  JOIN public.chat_receipts r ON r.channel_id = m.channel_id AND r.user_id = auth.uid()
  WHERE m.id = _message_id;
  IF NOT FOUND THEN RETURN; END IF;

  IF target.parent_id IS NULL THEN
    UPDATE public.chat_receipts
       SET seen_through = target.created_at, delivered_through = greatest(delivered_through, target.created_at)
     WHERE channel_id = target.channel_id AND user_id = auth.uid() AND seen_through < target.created_at;
  ELSE
    UPDATE public.chat_receipts SET delivered_through = target.created_at
     WHERE channel_id = target.channel_id AND user_id = auth.uid() AND delivered_through < target.created_at;
    INSERT INTO public.chat_thread_receipts AS t (thread_id, user_id, channel_id, seen_through)
    VALUES (target.parent_id, auth.uid(), target.channel_id, target.created_at)
    ON CONFLICT (thread_id, user_id) DO UPDATE SET seen_through = EXCLUDED.seen_through
      WHERE t.seen_through < EXCLUDED.seen_through;
  END IF;

  IF FOUND THEN
    INSERT INTO public.chat_seen_log (channel_id, user_id, thread_id, seen_through)
    VALUES (target.channel_id, auth.uid(), target.parent_id, target.created_at);
  END IF;
END;
$$;

-- Who has seen one message, and when each of them first did.
CREATE OR REPLACE FUNCTION public.get_chat_message_viewers(_message_id uuid)
RETURNS TABLE (user_id uuid, seen_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE target record;
BEGIN
  SELECT m.channel_id, m.parent_id, m.created_at, m.user_id AS author INTO target
  FROM public.messages m WHERE m.id = _message_id AND m.deleted_at IS NULL;
  IF NOT FOUND OR NOT public.can_read_channel(target.channel_id) THEN RETURN; END IF;

  -- Two branches, so each can use the (channel, user, thread, seen_through) index.
  IF target.parent_id IS NULL THEN
    RETURN QUERY
    SELECT r.user_id, first_seen.seen_at
    FROM public.chat_receipts r
    CROSS JOIN LATERAL (
      SELECT l.seen_at FROM public.chat_seen_log l
      WHERE l.channel_id = r.channel_id AND l.user_id = r.user_id
        AND l.thread_id IS NULL AND l.seen_through >= target.created_at
      ORDER BY l.seen_through LIMIT 1
    ) first_seen
    WHERE r.channel_id = target.channel_id AND r.tracked_from < target.created_at
      AND r.user_id IS DISTINCT FROM target.author
    ORDER BY first_seen.seen_at;
  ELSE
    RETURN QUERY
    SELECT r.user_id, first_seen.seen_at
    FROM public.chat_receipts r
    CROSS JOIN LATERAL (
      SELECT l.seen_at FROM public.chat_seen_log l
      WHERE l.channel_id = r.channel_id AND l.user_id = r.user_id
        AND l.thread_id = target.parent_id AND l.seen_through >= target.created_at
      ORDER BY l.seen_through LIMIT 1
    ) first_seen
    WHERE r.channel_id = target.channel_id AND r.tracked_from < target.created_at
      AND r.user_id IS DISTINCT FROM target.author
    ORDER BY first_seen.seen_at;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_chat_delivered(uuid[]), public.get_undelivered_chat_messages(),
  public.mark_chat_seen(uuid), public.get_chat_message_viewers(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_chat_delivered(uuid[]), public.get_undelivered_chat_messages(),
  public.mark_chat_seen(uuid), public.get_chat_message_viewers(uuid) TO authenticated;

-- Open conversations follow their own receipts live; RLS above applies.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'chat_receipts') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.chat_receipts;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'chat_thread_receipts') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.chat_thread_receipts;
    END IF;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
