-- Keep quoted replies in the conversation while preserving the original author's words.
CREATE OR REPLACE FUNCTION public.prepare_inline_reply() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE original public.messages%ROWTYPE;
DECLARE author_name text;
BEGIN
  NEW.metadata := COALESCE(NEW.metadata, '{}'::jsonb) - 'reply_to';
  IF NOT (NEW.metadata ? 'reply_to_id') THEN RETURN NEW; END IF;
  IF NEW.author_kind <> 'user' OR NEW.user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Only a member can reply to a message' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO original FROM public.messages
    WHERE id = (NEW.metadata->>'reply_to_id')::uuid AND channel_id = NEW.channel_id;
  IF NOT FOUND OR original.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'The message being replied to is unavailable' USING ERRCODE = '22023';
  END IF;
  SELECT full_name INTO author_name FROM public.profiles WHERE id = original.user_id;
  NEW.metadata := (NEW.metadata - 'reply_to_id') || jsonb_build_object('reply_to',
    jsonb_build_object('id', original.id, 'parent_id', original.parent_id, 'author', COALESCE(author_name,
      CASE original.author_kind WHEN 'assistant' THEN 'Assistant' WHEN 'system' THEN 'Flow' ELSE 'Former member' END),
      'body', left(original.body, 240)));
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS prepare_inline_reply ON public.messages;
CREATE TRIGGER prepare_inline_reply BEFORE INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.prepare_inline_reply();
REVOKE ALL ON FUNCTION public.prepare_inline_reply() FROM PUBLIC, anon, authenticated;

-- A new note appears alongside file uploads in the existing activity timeline.
CREATE OR REPLACE FUNCTION public.log_drive_note_created() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM private.drive_log(NEW.drive_id, NEW.created_by, 'note_created', NEW.id, NEW.title);
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS log_drive_note_created ON public.drive_notes;
CREATE TRIGGER log_drive_note_created AFTER INSERT ON public.drive_notes
  FOR EACH ROW EXECUTE FUNCTION public.log_drive_note_created();
REVOKE ALL ON FUNCTION public.log_drive_note_created() FROM PUBLIC, anon, authenticated;

CREATE TABLE public.drive_activity_reads (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE CASCADE,
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, drive_id)
);
ALTER TABLE public.drive_activity_reads ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.drive_activity_reads TO authenticated;
CREATE POLICY drive_activity_reads_self ON public.drive_activity_reads FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE INDEX drive_activity_updates_idx ON public.drive_activity(drive_id, created_at DESC)
  WHERE kind IN ('uploaded', 'note_created');

-- Existing activity is history, not an unread notification on rollout.
CREATE TABLE private.drive_activity_badge_epoch (started_at timestamptz NOT NULL);
INSERT INTO private.drive_activity_badge_epoch VALUES (now());

CREATE FUNCTION public.get_drive_unread_activity()
RETURNS TABLE(drive_id uuid, unread_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, count(a.id)::bigint
  FROM public.drives d
  CROSS JOIN private.drive_activity_badge_epoch epoch
  LEFT JOIN public.drive_activity_reads r ON r.drive_id = d.id AND r.user_id = auth.uid()
  JOIN public.drive_activity a ON a.drive_id = d.id
    AND a.kind IN ('uploaded', 'note_created')
    AND a.actor_id IS DISTINCT FROM auth.uid()
    AND a.created_at > greatest(epoch.started_at, COALESCE(r.seen_at, epoch.started_at))
  WHERE auth.uid() IS NOT NULL AND public.can_view_drive(d.id)
  GROUP BY d.id;
$$;
REVOKE ALL ON FUNCTION public.get_drive_unread_activity() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_drive_unread_activity() TO authenticated;

CREATE FUNCTION public.mark_drive_activity_seen(_drive_id uuid, _seen_through timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_view_drive(_drive_id) THEN
    RAISE EXCEPTION 'Drive access required' USING ERRCODE = '42501';
  END IF;
  IF _seen_through IS NULL THEN RETURN; END IF;
  INSERT INTO public.drive_activity_reads(user_id, drive_id, seen_at)
    VALUES (auth.uid(), _drive_id, least(_seen_through, now()))
    ON CONFLICT (user_id, drive_id) DO UPDATE SET seen_at = greatest(public.drive_activity_reads.seen_at, excluded.seen_at);
END;
$$;
REVOKE ALL ON FUNCTION public.mark_drive_activity_seen(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_drive_activity_seen(uuid, timestamptz) TO authenticated;

CREATE FUNCTION public.search_drive_notes(_drive_id uuid, _query text)
RETURNS SETOF public.drive_notes LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT n.* FROM public.drive_notes n
  WHERE n.drive_id = _drive_id
    AND length(btrim(_query)) BETWEEN 2 AND 100
    AND (strpos(lower(n.title), lower(btrim(_query))) > 0
      OR strpos(lower(n.body), lower(btrim(_query))) > 0)
  ORDER BY n.updated_at DESC LIMIT 100;
$$;
REVOKE ALL ON FUNCTION public.search_drive_notes(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_drive_notes(uuid, text) TO authenticated;

CREATE FUNCTION public.get_drive_note_previews(_drive_id uuid, _note_ids uuid[])
RETURNS TABLE(note_id uuid, comment_count bigint, comments jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT n.id,
    (SELECT count(*) FROM public.drive_note_comments c WHERE c.note_id = n.id),
    COALESCE((SELECT jsonb_agg(to_jsonb(recent) ORDER BY recent.created_at)
      FROM (SELECT c.id, c.author_id, c.body, c.created_at FROM public.drive_note_comments c
        WHERE c.note_id = n.id ORDER BY c.created_at DESC LIMIT 2) recent), '[]'::jsonb)
  FROM public.drive_notes n WHERE n.drive_id = _drive_id AND n.id = ANY(_note_ids)
  ORDER BY n.updated_at DESC LIMIT 500;
$$;
REVOKE ALL ON FUNCTION public.get_drive_note_previews(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_drive_note_previews(uuid, uuid[]) TO authenticated;
