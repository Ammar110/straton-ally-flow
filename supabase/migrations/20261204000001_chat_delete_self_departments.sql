-- Chat:
--   * admins delete channels, for everyone
--   * a conversation with yourself, for notes and files kept for later
--   * the people list knows departments, so a whole department can be added at once
-- Safe to run again.

-- ---------------------------------------------------------------------
-- Deleting a channel
-- ---------------------------------------------------------------------
-- Messages, members, files, pins, tabs and Jams of the channel go with it
-- (foreign keys cascade; files are released by the attachment trigger and
-- purged by the drive). Direct conversations and the default channels stay.
CREATE OR REPLACE FUNCTION public.delete_channel(_channel_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  _kind text;
  _default boolean;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only admins can delete channels' USING ERRCODE = '42501';
  END IF;
  SELECT c.kind, c.is_default INTO _kind, _default FROM public.channels c WHERE c.id = _channel_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This channel no longer exists' USING ERRCODE = 'P0002';
  END IF;
  IF _kind = 'dm' THEN
    RAISE EXCEPTION 'Direct conversations can''t be deleted' USING ERRCODE = '42501';
  END IF;
  IF _default THEN
    RAISE EXCEPTION 'Everyone belongs to this channel. It can''t be deleted.' USING ERRCODE = '42501';
  END IF;

  -- Notifications that would lead to a channel that is gone.
  DELETE FROM public.work_notifications n WHERE n.metadata ->> 'chat_channel_id' = _channel_id::text;
  DELETE FROM public.channels c WHERE c.id = _channel_id;
END;
$$;
REVOKE ALL ON FUNCTION public.delete_channel(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_channel(uuid) TO authenticated;

-- ---------------------------------------------------------------------
-- A conversation with yourself
-- ---------------------------------------------------------------------
-- As before, and with nobody else chosen it is the conversation with yourself.
CREATE OR REPLACE FUNCTION public.get_or_create_dm(_user_ids uuid[])
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  me uuid := auth.uid();
  members uuid[];
  existing uuid;
  new_id uuid;
BEGIN
  IF me IS NULL THEN RAISE EXCEPTION 'Not signed in' USING ERRCODE = '42501'; END IF;

  SELECT array_agg(DISTINCT u ORDER BY u) INTO members
  FROM unnest(array_append(coalesce(_user_ids, '{}'), me)) AS u;

  IF array_length(members, 1) > 9 THEN
    RAISE EXCEPTION 'A conversation needs 2 to 9 people';
  END IF;

  IF EXISTS (SELECT 1 FROM unnest(members) u WHERE NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u AND p.status = 'active')) THEN
    RAISE EXCEPTION 'Unknown or inactive person';
  END IF;

  -- Two people opening the same conversation at once get one.
  PERFORM pg_advisory_xact_lock(hashtext('chat-dm:' || array_to_string(members, ',')));

  SELECT c.id INTO existing
  FROM public.channels c
  WHERE c.kind = 'dm'
    AND (SELECT array_agg(cm.user_id ORDER BY cm.user_id) FROM public.channel_members cm WHERE cm.channel_id = c.id) = members
  LIMIT 1;

  IF existing IS NOT NULL THEN RETURN existing; END IF;

  INSERT INTO public.channels (kind, created_by) VALUES ('dm', me) RETURNING id INTO new_id;
  INSERT INTO public.channel_members (channel_id, user_id) SELECT new_id, u FROM unnest(members) u
  ON CONFLICT DO NOTHING;
  RETURN new_id;
END;
$$;

-- ---------------------------------------------------------------------
-- Departments in the people list
-- ---------------------------------------------------------------------
-- A new return column needs a fresh function. Older versions of Flow ignore it.
DROP FUNCTION IF EXISTS public.get_chat_directory();
CREATE FUNCTION public.get_chat_directory()
RETURNS TABLE (user_id uuid, full_name text, avatar_url text, designation text, email text, status text, department_id uuid, department text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id, p.full_name, p.avatar_url, e.designation,
         CASE WHEN p.status = 'active' THEN p.email ELSE '' END, p.status::text,
         e.department_id, d.name
  FROM public.profiles p
  LEFT JOIN public.employees e ON e.user_id = p.id
  LEFT JOIN public.departments d ON d.id = e.department_id
  WHERE auth.uid() IS NOT NULL
  ORDER BY p.full_name
$$;
REVOKE ALL ON FUNCTION public.get_chat_directory() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_chat_directory() TO authenticated;

NOTIFY pgrst, 'reload schema';
