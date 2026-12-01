-- A LiveKit room SID identifies one huddle session. Claim it once so reconnects
-- and simultaneous joins cannot send another round of invitations.
CREATE TABLE IF NOT EXISTS public.chat_huddle_announcements (
  room_sid text PRIMARY KEY,
  channel_id uuid NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.chat_huddle_announcements ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.work_notifications
DROP CONSTRAINT IF EXISTS work_notifications_type_check;

ALTER TABLE public.work_notifications
ADD CONSTRAINT work_notifications_type_check
CHECK (
  type IN (
    'mention', 'message', 'huddle_started',
    'attendance_checkout_reminder', 'attendance_auto_checkout',
    'overtime_request', 'overtime_approved', 'overtime_declined',
    'early_checkout_request', 'early_checkout_response',
    'task_assigned', 'task_comment'
  )
);

CREATE OR REPLACE FUNCTION public.announce_chat_huddle(
  _channel_id uuid,
  _room_sid text,
  _actor_id uuid,
  _actor_name text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _claimed boolean;
BEGIN
  IF _room_sid IS NULL OR length(_room_sid) < 4 OR length(_room_sid) > 128 THEN
    RAISE EXCEPTION 'Invalid huddle room';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.channel_members m
    JOIN public.channels c ON c.id = m.channel_id
    WHERE m.channel_id = _channel_id
      AND m.user_id = _actor_id
      AND c.archived_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Huddle starter is not a conversation member';
  END IF;

  INSERT INTO public.chat_huddle_announcements (room_sid, channel_id, actor_id)
  VALUES (_room_sid, _channel_id, _actor_id)
  ON CONFLICT (room_sid) DO NOTHING
  RETURNING true INTO _claimed;

  IF COALESCE(_claimed, false) THEN
    INSERT INTO public.work_notifications (
      user_id, actor_id, type, title, body, action_url, metadata
    )
    SELECT
      m.user_id,
      _actor_id,
      'huddle_started',
      'Huddle started',
      left(COALESCE(NULLIF(trim(_actor_name), ''), 'A teammate'), 80) || ' started a huddle. Join the conversation.',
      '/chat/' || _channel_id::text || '?huddle=join&room=' || _room_sid,
      jsonb_build_object('chat_channel_id', _channel_id, 'huddle_room_sid', _room_sid)
    FROM public.channel_members m
    WHERE m.channel_id = _channel_id
      AND m.user_id <> _actor_id;
  END IF;

  RETURN COALESCE(_claimed, false);
END;
$$;

REVOKE ALL ON FUNCTION public.announce_chat_huddle(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.announce_chat_huddle(uuid, text, uuid, text) TO service_role;

-- Huddle invitations share the existing optional browser push pipeline.
CREATE OR REPLACE FUNCTION public.queue_push_dispatch_for_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
  ) THEN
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
