-- Channel message notifications and message labels.
--
-- 1. Messages in channels (not just direct messages and @mentions) now notify
--    every unmuted member, which is what people expect from a channel.
-- 2. Labels live in messages.metadata.labels and any member who can read the
--    channel may set them, through set_message_labels.

-- ---------------------------------------------------------------------
-- Channel notifications
-- ---------------------------------------------------------------------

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

  -- posting in the channel means the author has caught up (thread replies do not)
  IF NEW.user_id IS NOT NULL AND NEW.parent_id IS NULL THEN
    UPDATE public.channel_members SET last_read_at = NEW.created_at
     WHERE channel_id = NEW.channel_id AND user_id = NEW.user_id;
  END IF;

  IF NEW.author_kind <> 'user' THEN
    RETURN NEW;
  END IF;

  SELECT full_name INTO author_name FROM public.profiles WHERE id = NEW.user_id;
  preview := NEW.body;
  -- mentions are stored as <@user-id>; show names in notification previews
  FOREACH target IN ARRAY NEW.mentions LOOP
    preview := replace(preview, '<@' || target || '>',
      '@' || coalesce((SELECT full_name FROM public.profiles WHERE id = target), 'someone'));
  END LOOP;
  preview := left(regexp_replace(preview, '\s+', ' ', 'g'), 140);
  link := '/chat/' || NEW.channel_id
          || CASE WHEN NEW.parent_id IS NOT NULL THEN '?thread=' || NEW.parent_id ELSE '' END;

  -- @mentions (only people who can read the channel)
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

  -- direct messages notify every other member who has not muted the DM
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

  -- channel messages notify every member who has not muted the channel,
  -- except the author and anyone already told above (@mention)
  IF ch.kind <> 'dm' THEN
    INSERT INTO public.work_notifications (user_id, actor_id, message_id, type, title, body, action_url, metadata)
    SELECT cm.user_id, NEW.user_id, NEW.id, 'message',
           coalesce(author_name, 'Someone') || ' in #' || coalesce(ch.name, 'channel'),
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
DROP TRIGGER IF EXISTS handle_new_message ON public.messages;
CREATE TRIGGER handle_new_message AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_message();

-- ---------------------------------------------------------------------
-- Message labels
-- ---------------------------------------------------------------------

-- The label update is made by set_message_labels on somebody else's message,
-- so the column guard lets that one write through.
CREATE OR REPLACE FUNCTION public.guard_message_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- service role, or nested updates from our own triggers (reply counts, reactions)
  IF auth.uid() IS NULL OR pg_trigger_depth() > 1 THEN RETURN NEW; END IF;
  -- set_message_labels already checked membership; it only changes the labels.
  IF current_setting('flow.message_labels', true) = 'on' THEN RETURN NEW; END IF;
  NEW.channel_id := OLD.channel_id;
  NEW.user_id := OLD.user_id;
  NEW.author_kind := OLD.author_kind;
  NEW.parent_id := OLD.parent_id;
  NEW.created_at := OLD.created_at;
  NEW.reply_count := OLD.reply_count;
  NEW.last_reply_at := OLD.last_reply_at;
  NEW.reactions := OLD.reactions;
  IF OLD.user_id IS DISTINCT FROM auth.uid() THEN
    -- admins may only moderate (soft delete)
    NEW.body := OLD.body;
    NEW.mentions := OLD.mentions;
    NEW.metadata := OLD.metadata;
  END IF;
  IF NEW.body IS DISTINCT FROM OLD.body THEN
    NEW.edited_at := now();
  END IF;
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    NEW.deleted_at := now();
    NEW.body := '';
    NEW.mentions := '{}';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS guard_message_update ON public.messages;
CREATE TRIGGER guard_message_update BEFORE UPDATE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.guard_message_update();

CREATE OR REPLACE FUNCTION public.set_message_labels(_message_id uuid, _labels text[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  message_channel uuid;
  channel_kind text;
  labels text[];
BEGIN
  SELECT channel_id INTO message_channel FROM public.messages WHERE id = _message_id;
  IF message_channel IS NULL THEN
    RAISE EXCEPTION 'That message no longer exists';
  END IF;
  SELECT kind INTO channel_kind FROM public.channels WHERE id = message_channel;
  IF channel_kind = 'dm' THEN
    RAISE EXCEPTION 'Labels are only available in channels';
  END IF;
  IF NOT public.can_read_channel(message_channel, auth.uid()) THEN
    RAISE EXCEPTION 'You cannot label a message in a channel you cannot read';
  END IF;

  -- Only the known labels, in a stable order, with duplicates removed.
  SELECT coalesce(array_agg(DISTINCT value ORDER BY value), '{}')
    INTO labels
    FROM unnest(coalesce(_labels, '{}')) AS value
   WHERE value IN ('important', 'decision', 'action', 'question', 'fyi', 'blocked');

  PERFORM set_config('flow.message_labels', 'on', true);
  UPDATE public.messages
     SET metadata = jsonb_set(
       coalesce(metadata, '{}'::jsonb),
       '{labels}',
       coalesce(to_jsonb(labels), '[]'::jsonb),
       true
     )
   WHERE id = _message_id;
  PERFORM set_config('flow.message_labels', 'off', true);

  RETURN jsonb_build_object('message_id', _message_id, 'labels', labels);
END;
$$;

GRANT EXECUTE ON FUNCTION public.set_message_labels(uuid, text[]) TO authenticated;
