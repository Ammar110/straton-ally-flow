-- "Remove from list": a member can take a direct message out of their own chat
-- list. Nothing is deleted, nobody leaves, and no one else's list changes. Like
-- WhatsApp, the chat comes back when a newer message arrives.
ALTER TABLE public.channel_members ADD COLUMN IF NOT EXISTS hidden_at timestamptz;

-- Uses the server's clock, so a wrong clock on the device cannot leave a chat
-- hidden after a new message or make it reappear straight away.
CREATE OR REPLACE FUNCTION public.set_chat_hidden(_channel_id uuid, _hidden boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.channel_members cm
     SET hidden_at = CASE WHEN _hidden THEN clock_timestamp() END
   WHERE cm.channel_id = _channel_id AND cm.user_id = auth.uid()
     AND EXISTS (SELECT 1 FROM public.channels c WHERE c.id = cm.channel_id AND c.kind = 'dm');
  IF NOT FOUND THEN RAISE EXCEPTION 'Conversation unavailable' USING ERRCODE = '42501'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.set_chat_hidden(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_chat_hidden(uuid, boolean) TO authenticated;

-- Same list as before plus "hidden". A new return column needs a fresh function.
DROP FUNCTION IF EXISTS public.get_my_channels();
CREATE FUNCTION public.get_my_channels()
RETURNS TABLE (
  id uuid, kind text, name text, topic text, posting_policy text, is_default boolean,
  last_message_at timestamptz, starred boolean, muted boolean, role text,
  unread_count integer, mention_count integer, dm_user_ids uuid[], hidden boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.kind, c.name, c.topic, c.posting_policy, c.is_default,
         c.last_message_at, me.starred, me.muted, me.role,
         (SELECT count(*)::int FROM public.messages m
           WHERE m.channel_id = c.id AND m.parent_id IS NULL AND m.deleted_at IS NULL
             AND m.created_at > me.last_read_at AND m.user_id IS DISTINCT FROM auth.uid()),
         (SELECT count(*)::int FROM public.messages m
           WHERE m.channel_id = c.id AND m.deleted_at IS NULL
             AND m.created_at > me.last_read_at AND auth.uid() = ANY (m.mentions)),
         CASE WHEN c.kind = 'dm' THEN
           ARRAY(SELECT o.user_id FROM public.channel_members o WHERE o.channel_id = c.id AND o.user_id <> auth.uid())
         END,
         c.kind = 'dm' AND me.hidden_at IS NOT NULL
           AND coalesce(c.last_message_at, '-infinity'::timestamptz) <= me.hidden_at
  FROM public.channel_members me
  JOIN public.channels c ON c.id = me.channel_id
  WHERE me.user_id = auth.uid() AND c.archived_at IS NULL
  ORDER BY c.kind = 'dm', lower(coalesce(c.name, ''))
$$;
REVOKE ALL ON FUNCTION public.get_my_channels() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_channels() TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
