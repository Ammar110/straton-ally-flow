-- Keep former teammates' names available in message history without making
-- their accounts available for new conversations.
CREATE OR REPLACE FUNCTION public.get_chat_directory()
RETURNS TABLE (user_id uuid, full_name text, avatar_url text, designation text, email text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id, p.full_name, p.avatar_url, e.designation,
         CASE WHEN p.status = 'active' THEN p.email ELSE '' END, p.status::text
  FROM public.profiles p
  LEFT JOIN public.employees e ON e.user_id = p.id
  WHERE auth.uid() IS NOT NULL
  ORDER BY p.full_name
$$;

REVOKE ALL ON FUNCTION public.get_chat_directory() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_chat_directory() TO authenticated;

-- A DM becomes read-only as soon as any participant is deactivated. This
-- helper is used by message, attachment, scheduled-message and drive policies.
CREATE OR REPLACE FUNCTION public.can_post_in_channel(_channel_id uuid, _user_id uuid DEFAULT auth.uid())
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.channels c
    WHERE c.id = _channel_id
      AND c.archived_at IS NULL
      AND public.is_channel_member(c.id, _user_id)
      AND (
        c.posting_policy = 'everyone'
        OR public.has_role(_user_id, 'admin')
        OR public.has_role(_user_id, 'manager')
      )
      AND (
        c.kind <> 'dm'
        OR NOT EXISTS (
          SELECT 1
          FROM public.channel_members cm
          LEFT JOIN public.profiles p ON p.id = cm.user_id
          WHERE cm.channel_id = c.id AND p.status IS DISTINCT FROM 'active'::public.user_status
        )
      )
  )
$$;

-- DMs with deactivated participants are history only, including reactions.
DROP POLICY IF EXISTS message_reactions_insert ON public.message_reactions;
CREATE POLICY message_reactions_insert ON public.message_reactions FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND public.can_post_in_channel(channel_id)
    AND EXISTS (SELECT 1 FROM public.messages m WHERE m.id = message_id AND m.channel_id = message_reactions.channel_id)
  );

-- Members may keep reading their history but cannot edit or delete messages
-- once a DM is read-only. Admin moderation remains available.
DROP POLICY IF EXISTS messages_update ON public.messages;
CREATE POLICY messages_update ON public.messages FOR UPDATE TO authenticated
  USING (
    (user_id = auth.uid() AND public.can_post_in_channel(channel_id))
    OR public.has_role(auth.uid(), 'admin')
  )
  WITH CHECK (true);
