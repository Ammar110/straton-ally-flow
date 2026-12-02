-- Chat:
--   * calls are named Jam, and an invitation says who calls and whether it rings
--   * everyone has a status (emoji, text), can appear away, pause notifications or focus
--   * everybody is a member of every public channel from the moment it exists
-- Internal names (announce_chat_huddle, huddle_started) stay, so versions of
-- Flow that are still open in a browser keep working. Safe to run again.

-- ---------------------------------------------------------------------
-- Statuses
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_statuses (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  emoji text NOT NULL DEFAULT '' CHECK (length(emoji) <= 16),
  text text NOT NULL DEFAULT '' CHECK (length(text) <= 100 AND text !~ '[[:cntrl:]]'),
  -- When the emoji and text end by themselves. NULL: until changed.
  clears_at timestamptz,
  -- Appears away although online.
  away boolean NOT NULL DEFAULT false,
  -- No sounds, popups or pushes until then. focus says it is focus mode, for others to see.
  dnd_until timestamptz,
  focus boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.user_statuses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_statuses FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.user_statuses TO authenticated;
GRANT ALL ON public.user_statuses TO service_role;

DROP POLICY IF EXISTS user_statuses_select ON public.user_statuses;
CREATE POLICY user_statuses_select ON public.user_statuses FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.status = 'active'));
DROP POLICY IF EXISTS user_statuses_insert ON public.user_statuses;
CREATE POLICY user_statuses_insert ON public.user_statuses FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.status = 'active'));
DROP POLICY IF EXISTS user_statuses_update ON public.user_statuses;
CREATE POLICY user_statuses_update ON public.user_statuses FOR UPDATE TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

CREATE OR REPLACE FUNCTION private.touch_user_status()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  NEW.text := btrim(NEW.text);
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS touch_user_status ON public.user_statuses;
CREATE TRIGGER touch_user_status BEFORE INSERT OR UPDATE ON public.user_statuses
  FOR EACH ROW EXECUTE FUNCTION private.touch_user_status();
REVOKE EXECUTE ON FUNCTION private.touch_user_status() FROM PUBLIC, anon, authenticated;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
    AND NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'user_statuses') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.user_statuses;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.notifications_paused(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_statuses s WHERE s.user_id = _user_id AND s.dnd_until > now())
$$;
REVOKE EXECUTE ON FUNCTION private.notifications_paused(uuid) FROM PUBLIC, anon, authenticated;

-- Paused notifications still arrive in the list, but don't reach the phone or desktop.
-- Attendance is never paused: missing a checkout has consequences.
CREATE OR REPLACE FUNCTION public.queue_push_dispatch_for_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.type IN (
    'huddle_started',
    'attendance_checkout_reminder',
    'attendance_auto_checkout',
    'overtime_request',
    'overtime_approved',
    'overtime_declined',
    'early_checkout_request',
    'early_checkout_response'
  ) AND NOT (NEW.type = 'huddle_started' AND private.notifications_paused(NEW.user_id)) THEN
    PERFORM public.invoke_internal_edge_function(
      'dispatch-notification-push',
      jsonb_build_object('notification_id', NEW.id)
    );
  END IF;

  RETURN NEW;
EXCEPTION
  WHEN OTHERS THEN
    RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------
-- Jam
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.announce_chat_huddle(
  _channel_id uuid,
  _room_sid text,
  _actor_id uuid,
  _actor_name text
)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _claimed boolean;
  _kind text;
  _name text;
  _caller text := left(COALESCE(NULLIF(trim(_actor_name), ''), 'A teammate'), 80);
BEGIN
  IF _room_sid IS NULL OR length(_room_sid) < 4 OR length(_room_sid) > 128 THEN
    RAISE EXCEPTION 'Invalid Jam room';
  END IF;

  SELECT c.kind, c.name INTO _kind, _name
  FROM public.channel_members m
  JOIN public.channels c ON c.id = m.channel_id
  WHERE m.channel_id = _channel_id AND m.user_id = _actor_id AND c.archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The person starting the Jam is not a conversation member';
  END IF;

  INSERT INTO public.chat_huddle_announcements (room_sid, channel_id, actor_id)
  VALUES (_room_sid, _channel_id, _actor_id)
  ON CONFLICT (room_sid) DO NOTHING
  RETURNING true INTO _claimed;

  IF COALESCE(_claimed, false) THEN
    _caller := COALESCE(left((SELECT NULLIF(trim(p.full_name), '') FROM public.profiles p WHERE p.id = _actor_id), 80), _caller);
    INSERT INTO public.work_notifications (user_id, actor_id, type, title, body, action_url, metadata)
    SELECT
      m.user_id,
      _actor_id,
      'huddle_started',
      CASE WHEN _kind = 'dm' THEN _caller || ' is calling' ELSE 'Jam in #' || _name END,
      CASE WHEN _kind = 'dm' THEN 'Join the Jam.' ELSE _caller || ' started a Jam.' END,
      '/chat/' || _channel_id::text || '?huddle=join&room=' || _room_sid,
      jsonb_build_object(
        'chat_channel_id', _channel_id, 'huddle_room_sid', _room_sid,
        -- Direct conversations ring, channels only get a notice.
        'ring', _kind = 'dm', 'caller_id', _actor_id, 'caller_name', _caller, 'channel_name', _name)
    FROM public.channel_members m
    JOIN public.profiles p ON p.id = m.user_id AND p.status = 'active'
    WHERE m.channel_id = _channel_id
      AND m.user_id <> _actor_id
      AND NOT m.muted;
  END IF;

  RETURN COALESCE(_claimed, false);
END;
$$;
REVOKE ALL ON FUNCTION public.announce_chat_huddle(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.announce_chat_huddle(uuid, text, uuid, text) TO service_role;

UPDATE public.work_notifications
   SET title = replace(replace(title, 'Huddle', 'Jam'), 'huddle', 'Jam'),
       body = replace(replace(body, 'Huddle', 'Jam'), 'huddle', 'Jam')
 WHERE type = 'huddle_started' AND (title ILIKE '%huddle%' OR body ILIKE '%huddle%');

-- ---------------------------------------------------------------------
-- Public channels
-- ---------------------------------------------------------------------
-- Everyone active becomes a member of a public channel when it is created or made
-- public. They may leave it, except for the default channels, and are not added again.
CREATE OR REPLACE FUNCTION private.add_everyone_to_public_channel()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.channel_members (channel_id, user_id)
  SELECT NEW.id, p.id FROM public.profiles p WHERE p.status = 'active'
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION private.add_everyone_to_public_channel() FROM PUBLIC, anon, authenticated;
-- Triggers run by name: the creator is already there, as the owner.
DROP TRIGGER IF EXISTS zz_add_everyone_when_created ON public.channels;
CREATE TRIGGER zz_add_everyone_when_created AFTER INSERT ON public.channels
  FOR EACH ROW WHEN (NEW.kind = 'public' AND NEW.archived_at IS NULL)
  EXECUTE FUNCTION private.add_everyone_to_public_channel();
DROP TRIGGER IF EXISTS zz_add_everyone_when_published ON public.channels;
CREATE TRIGGER zz_add_everyone_when_published AFTER UPDATE OF kind ON public.channels
  FOR EACH ROW WHEN (NEW.kind = 'public' AND OLD.kind <> 'public' AND NEW.archived_at IS NULL)
  EXECUTE FUNCTION private.add_everyone_to_public_channel();

-- New employees join every public channel, not only the default ones.
CREATE OR REPLACE FUNCTION public.join_default_channels()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.user_id IS NOT NULL THEN
    INSERT INTO public.channel_members (channel_id, user_id)
    SELECT c.id, NEW.user_id FROM public.channels c
    WHERE (c.is_default OR c.kind = 'public') AND c.archived_at IS NULL
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

NOTIFY pgrst, 'reload schema';
