-- Personal message actions and conversation pins. The message/channel checks
-- prevent a client from attaching an action to an unrelated conversation.
CREATE TABLE IF NOT EXISTS public.chat_saved_messages (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, message_id)
);
CREATE INDEX IF NOT EXISTS chat_saved_messages_recent_idx ON public.chat_saved_messages (user_id, created_at DESC);
ALTER TABLE public.chat_saved_messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON public.chat_saved_messages TO authenticated;
DROP POLICY IF EXISTS chat_saved_select ON public.chat_saved_messages;
CREATE POLICY chat_saved_select ON public.chat_saved_messages FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND public.can_read_channel(channel_id));
DROP POLICY IF EXISTS chat_saved_insert ON public.chat_saved_messages;
CREATE POLICY chat_saved_insert ON public.chat_saved_messages FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.can_read_channel(channel_id)
    AND EXISTS (SELECT 1 FROM public.messages m WHERE m.id = message_id AND m.channel_id = chat_saved_messages.channel_id AND m.deleted_at IS NULL));
DROP POLICY IF EXISTS chat_saved_delete ON public.chat_saved_messages;
CREATE POLICY chat_saved_delete ON public.chat_saved_messages FOR DELETE TO authenticated USING (user_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.chat_pinned_messages (
  message_id uuid PRIMARY KEY REFERENCES public.messages(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  pinned_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_pinned_channel_idx ON public.chat_pinned_messages (channel_id, created_at DESC);
ALTER TABLE public.chat_pinned_messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON public.chat_pinned_messages TO authenticated;
DROP POLICY IF EXISTS chat_pins_select ON public.chat_pinned_messages;
CREATE POLICY chat_pins_select ON public.chat_pinned_messages FOR SELECT TO authenticated
  USING (public.can_read_channel(channel_id));
DROP POLICY IF EXISTS chat_pins_insert ON public.chat_pinned_messages;
CREATE POLICY chat_pins_insert ON public.chat_pinned_messages FOR INSERT TO authenticated
  WITH CHECK (pinned_by = auth.uid() AND public.can_post_in_channel(channel_id)
    AND EXISTS (SELECT 1 FROM public.messages m WHERE m.id = message_id AND m.channel_id = chat_pinned_messages.channel_id AND m.deleted_at IS NULL));
DROP POLICY IF EXISTS chat_pins_delete ON public.chat_pinned_messages;
CREATE POLICY chat_pins_delete ON public.chat_pinned_messages FOR DELETE TO authenticated
  USING (public.can_post_in_channel(channel_id));

CREATE TABLE IF NOT EXISTS public.chat_thread_mutes (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  parent_message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, parent_message_id)
);
ALTER TABLE public.chat_thread_mutes ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON public.chat_thread_mutes TO authenticated;
DROP POLICY IF EXISTS chat_thread_mutes_select ON public.chat_thread_mutes;
CREATE POLICY chat_thread_mutes_select ON public.chat_thread_mutes FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND public.can_read_channel(channel_id));
DROP POLICY IF EXISTS chat_thread_mutes_insert ON public.chat_thread_mutes;
CREATE POLICY chat_thread_mutes_insert ON public.chat_thread_mutes FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.can_read_channel(channel_id)
    AND EXISTS (SELECT 1 FROM public.messages m WHERE m.id = parent_message_id AND m.channel_id = chat_thread_mutes.channel_id AND m.parent_id IS NULL));
DROP POLICY IF EXISTS chat_thread_mutes_delete ON public.chat_thread_mutes;
CREATE POLICY chat_thread_mutes_delete ON public.chat_thread_mutes FOR DELETE TO authenticated USING (user_id = auth.uid());

CREATE TABLE IF NOT EXISTS public.chat_message_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  remind_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS chat_reminders_due_idx ON public.chat_message_reminders (remind_at) WHERE sent_at IS NULL;
CREATE INDEX IF NOT EXISTS chat_reminders_user_idx ON public.chat_message_reminders (user_id, remind_at) WHERE sent_at IS NULL;
ALTER TABLE public.chat_message_reminders ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON public.chat_message_reminders TO authenticated;
DROP POLICY IF EXISTS chat_reminders_select ON public.chat_message_reminders;
CREATE POLICY chat_reminders_select ON public.chat_message_reminders FOR SELECT TO authenticated USING (user_id = auth.uid());
DROP POLICY IF EXISTS chat_reminders_insert ON public.chat_message_reminders;
CREATE POLICY chat_reminders_insert ON public.chat_message_reminders FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND sent_at IS NULL AND remind_at > now() AND public.can_read_channel(channel_id)
    AND EXISTS (SELECT 1 FROM public.messages m WHERE m.id = message_id AND m.channel_id = chat_message_reminders.channel_id AND m.deleted_at IS NULL));
DROP POLICY IF EXISTS chat_reminders_delete ON public.chat_message_reminders;
CREATE POLICY chat_reminders_delete ON public.chat_message_reminders FOR DELETE TO authenticated USING (user_id = auth.uid() AND sent_at IS NULL);

ALTER TABLE public.work_notifications DROP CONSTRAINT IF EXISTS work_notifications_type_check;
ALTER TABLE public.work_notifications ADD CONSTRAINT work_notifications_type_check CHECK (type IN (
  'mention', 'message', 'huddle_started', 'chat_reminder', 'thread_reply',
  'attendance_checkout_reminder', 'attendance_auto_checkout',
  'overtime_request', 'overtime_approved', 'overtime_declined',
  'early_checkout_request', 'early_checkout_response', 'task_assigned', 'task_comment'
));

CREATE OR REPLACE FUNCTION public.deliver_chat_message_reminders()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE job record; delivered integer := 0;
BEGIN
  FOR job IN SELECT r.id, r.user_id, r.message_id, r.channel_id, m.body, m.deleted_at
    FROM public.chat_message_reminders r JOIN public.messages m ON m.id = r.message_id
    WHERE r.sent_at IS NULL AND r.remind_at <= now()
    ORDER BY r.remind_at LIMIT 100 FOR UPDATE OF r SKIP LOCKED
  LOOP
    IF job.deleted_at IS NULL AND public.can_read_channel(job.channel_id, job.user_id) THEN
      INSERT INTO public.work_notifications (user_id, type, title, body, action_url, metadata)
      VALUES (job.user_id, 'chat_reminder', 'Message reminder', left(job.body, 140),
        '/chat/' || job.channel_id || '#m-' || job.message_id,
        jsonb_build_object('chat_channel_id', job.channel_id, 'chat_message_id', job.message_id));
      delivered := delivered + 1;
    END IF;
    UPDATE public.chat_message_reminders SET sent_at = now() WHERE id = job.id;
  END LOOP;
  RETURN delivered;
END;
$$;
REVOKE ALL ON FUNCTION public.deliver_chat_message_reminders() FROM PUBLIC, anon, authenticated;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'deliver-chat-message-reminders') THEN
    PERFORM cron.schedule('deliver-chat-message-reminders', '* * * * *', 'select public.deliver_chat_message_reminders();');
  END IF;
END $$;

-- Reply notifications respect the per-user mute on the root message.
CREATE OR REPLACE FUNCTION public.notify_chat_thread_reply()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE recipient uuid; parent_author uuid; author_name text;
BEGIN
  IF NEW.parent_id IS NULL OR NEW.author_kind <> 'user' THEN RETURN NEW; END IF;
  SELECT m.user_id INTO parent_author FROM public.messages m WHERE m.id = NEW.parent_id;
  SELECT p.full_name INTO author_name FROM public.profiles p WHERE p.id = NEW.user_id;
  FOR recipient IN
    SELECT DISTINCT user_id FROM (
      SELECT parent_author AS user_id
      UNION ALL SELECT m.user_id FROM public.messages m WHERE m.parent_id = NEW.parent_id
    ) participants
    WHERE user_id IS NOT NULL AND user_id <> NEW.user_id
  LOOP
    IF public.can_read_channel(NEW.channel_id, recipient)
      AND EXISTS (SELECT 1 FROM public.channel_members cm WHERE cm.channel_id = NEW.channel_id AND cm.user_id = recipient AND cm.muted = false)
      AND NOT EXISTS (SELECT 1 FROM public.chat_thread_mutes t WHERE t.parent_message_id = NEW.parent_id AND t.user_id = recipient)
      AND NOT (recipient = ANY(NEW.mentions))
      AND NOT EXISTS (SELECT 1 FROM public.channels c WHERE c.id = NEW.channel_id AND c.kind = 'dm')
    THEN
      INSERT INTO public.work_notifications (user_id, actor_id, type, title, body, action_url, metadata)
      VALUES (recipient, NEW.user_id, 'thread_reply', coalesce(author_name, 'Someone') || ' replied in a thread',
        left(NEW.body, 140), '/chat/' || NEW.channel_id || '?thread=' || NEW.parent_id || '#m-' || NEW.id,
        jsonb_build_object('chat_channel_id', NEW.channel_id, 'chat_message_id', NEW.id));
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS notify_chat_thread_reply ON public.messages;
CREATE TRIGGER notify_chat_thread_reply AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.notify_chat_thread_reply();

-- Suppress the existing mention and DM notifications for a muted thread.
CREATE OR REPLACE FUNCTION public.handle_new_message()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE ch record; author_name text; preview text; target uuid; link text;
BEGIN
  SELECT id, kind, name INTO ch FROM public.channels WHERE id = NEW.channel_id;
  IF NEW.parent_id IS NOT NULL THEN
    UPDATE public.messages SET reply_count = reply_count + 1, last_reply_at = NEW.created_at WHERE id = NEW.parent_id;
  END IF;
  UPDATE public.channels SET last_message_at = NEW.created_at WHERE id = NEW.channel_id;
  IF NEW.user_id IS NOT NULL AND NEW.parent_id IS NULL AND NEW.author_kind = 'user' THEN
    UPDATE public.channel_members SET last_read_at = NEW.created_at WHERE channel_id = NEW.channel_id AND user_id = NEW.user_id;
  END IF;
  IF NEW.author_kind <> 'user' THEN RETURN NEW; END IF;
  SELECT full_name INTO author_name FROM public.profiles WHERE id = NEW.user_id;
  preview := NEW.body;
  FOREACH target IN ARRAY NEW.mentions LOOP
    preview := replace(preview, '<@' || target || '>', '@' || coalesce((SELECT full_name FROM public.profiles WHERE id = target), 'someone'));
  END LOOP;
  preview := left(regexp_replace(preview, '\s+', ' ', 'g'), 140);
  link := '/chat/' || NEW.channel_id || CASE WHEN NEW.parent_id IS NOT NULL THEN '?thread=' || NEW.parent_id ELSE '' END;
  FOREACH target IN ARRAY NEW.mentions LOOP
    IF target <> NEW.user_id AND public.can_read_channel(NEW.channel_id, target)
      AND (NEW.parent_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.chat_thread_mutes t WHERE t.parent_message_id = NEW.parent_id AND t.user_id = target)) THEN
      INSERT INTO public.work_notifications (user_id, actor_id, message_id, type, title, body, action_url, metadata)
      VALUES (target, NEW.user_id, NEW.id, 'mention',
        coalesce(author_name, 'Someone') || CASE WHEN ch.kind = 'dm' THEN ' mentioned you' ELSE ' mentioned you in #' || ch.name END,
        preview, link, jsonb_build_object('chat_channel_id', NEW.channel_id, 'chat_message_id', NEW.id));
    END IF;
  END LOOP;
  IF ch.kind = 'dm' THEN
    INSERT INTO public.work_notifications (user_id, actor_id, message_id, type, title, body, action_url, metadata)
    SELECT cm.user_id, NEW.user_id, NEW.id, 'message', 'New message from ' || coalesce(author_name, 'someone'),
      preview, link, jsonb_build_object('chat_channel_id', NEW.channel_id, 'chat_message_id', NEW.id)
    FROM public.channel_members cm WHERE cm.channel_id = NEW.channel_id AND cm.user_id <> NEW.user_id
      AND cm.muted = false AND NOT (cm.user_id = ANY(NEW.mentions))
      AND (NEW.parent_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.chat_thread_mutes t WHERE t.parent_message_id = NEW.parent_id AND t.user_id = cm.user_id));
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_chat_message_unread(_message_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target record;
BEGIN
  SELECT id, channel_id, created_at INTO target FROM public.messages
  WHERE id = _message_id AND parent_id IS NULL AND deleted_at IS NULL;
  IF target IS NULL OR NOT public.can_read_channel(target.channel_id) THEN RAISE EXCEPTION 'Message unavailable'; END IF;
  UPDATE public.channel_members SET last_read_at = target.created_at - interval '1 microsecond'
  WHERE channel_id = target.channel_id AND user_id = auth.uid();
END;
$$;
REVOKE ALL ON FUNCTION public.mark_chat_message_unread(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_chat_message_unread(uuid) TO authenticated;
