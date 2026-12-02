CREATE TABLE public.chat_polls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id uuid NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  message_id uuid NOT NULL UNIQUE REFERENCES public.messages(id) ON DELETE CASCADE,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  question text NOT NULL CHECK (length(btrim(question)) BETWEEN 1 AND 300),
  multiple_choice boolean NOT NULL DEFAULT false,
  closes_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_polls_channel_idx ON public.chat_polls(channel_id);
CREATE TABLE public.chat_poll_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id uuid NOT NULL REFERENCES public.chat_polls(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  position integer NOT NULL CHECK (position BETWEEN 0 AND 9),
  UNIQUE (poll_id, position),
  UNIQUE (poll_id, id)
);
CREATE TABLE public.chat_poll_votes (
  poll_id uuid NOT NULL,
  option_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (poll_id, option_id, user_id),
  FOREIGN KEY (poll_id, option_id) REFERENCES public.chat_poll_options(poll_id, id) ON DELETE CASCADE
);
CREATE INDEX chat_poll_votes_option_idx ON public.chat_poll_votes(poll_id, option_id);

ALTER TABLE public.chat_polls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_poll_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_poll_votes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_polls, public.chat_poll_options, public.chat_poll_votes FROM anon, authenticated;
GRANT SELECT ON public.chat_polls, public.chat_poll_options TO authenticated;
GRANT ALL ON public.chat_polls, public.chat_poll_options, public.chat_poll_votes TO service_role;
CREATE POLICY chat_polls_select ON public.chat_polls FOR SELECT TO authenticated
  USING (public.can_read_channel(channel_id));
CREATE POLICY chat_poll_options_select ON public.chat_poll_options FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.chat_polls p WHERE p.id = poll_id AND public.can_read_channel(p.channel_id)));

CREATE FUNCTION public.get_chat_poll_results(_poll_id uuid)
RETURNS TABLE(option_id uuid, vote_count bigint, selected boolean, total_voters bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE channel uuid;
BEGIN
  SELECT p.channel_id INTO channel FROM public.chat_polls p WHERE p.id = _poll_id;
  IF channel IS NULL OR NOT public.can_read_channel(channel) THEN RAISE EXCEPTION 'Poll unavailable' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT o.id,
    (SELECT count(*) FROM public.chat_poll_votes v WHERE v.poll_id = _poll_id AND v.option_id = o.id),
    EXISTS (SELECT 1 FROM public.chat_poll_votes v WHERE v.poll_id = _poll_id AND v.option_id = o.id AND v.user_id = auth.uid()),
    (SELECT count(DISTINCT v.user_id) FROM public.chat_poll_votes v WHERE v.poll_id = _poll_id)
  FROM public.chat_poll_options o WHERE o.poll_id = _poll_id ORDER BY o.position;
END;
$$;
REVOKE ALL ON FUNCTION public.get_chat_poll_results(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_chat_poll_results(uuid) TO authenticated;

CREATE FUNCTION public.create_chat_poll(_channel_id uuid, _question text, _options text[], _multiple_choice boolean DEFAULT false, _closes_at timestamptz DEFAULT NULL)
RETURNS TABLE(poll_id uuid, message_id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid();
  q text := btrim(_question);
  option_label text;
  option_index integer := 0;
BEGIN
  IF uid IS NULL OR NOT public.can_post_in_channel(_channel_id) THEN RAISE EXCEPTION 'You cannot post in this conversation' USING ERRCODE = '42501'; END IF;
  IF length(q) NOT BETWEEN 1 AND 300 OR COALESCE(cardinality(_options), 0) NOT BETWEEN 2 AND 10 THEN RAISE EXCEPTION 'A poll needs a question and 2 to 10 options' USING ERRCODE = '22023'; END IF;
  IF _closes_at IS NOT NULL AND _closes_at <= now() THEN RAISE EXCEPTION 'Poll close time must be in the future' USING ERRCODE = '22023'; END IF;
  FOREACH option_label IN ARRAY _options LOOP
    IF length(btrim(option_label)) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Each option needs 1 to 120 characters' USING ERRCODE = '22023'; END IF;
  END LOOP;
  poll_id := gen_random_uuid();
  INSERT INTO public.messages(channel_id, user_id, body, metadata)
    VALUES (_channel_id, uid, q, jsonb_build_object('poll_id', poll_id)) RETURNING id INTO message_id;
  INSERT INTO public.chat_polls(id, channel_id, message_id, created_by, question, multiple_choice, closes_at)
    VALUES (poll_id, _channel_id, message_id, uid, q, COALESCE(_multiple_choice, false), _closes_at);
  FOREACH option_label IN ARRAY _options LOOP
    INSERT INTO public.chat_poll_options(poll_id, label, position) VALUES (poll_id, btrim(option_label), option_index);
    option_index := option_index + 1;
  END LOOP;
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.create_chat_poll(uuid, text, text[], boolean, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_chat_poll(uuid, text, text[], boolean, timestamptz) TO authenticated;

CREATE FUNCTION public.vote_chat_poll(_poll_id uuid, _option_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  poll public.chat_polls%ROWTYPE;
  uid uuid := auth.uid();
  had_vote boolean;
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Sign in to vote' USING ERRCODE = '42501'; END IF;
  SELECT * INTO poll FROM public.chat_polls WHERE id = _poll_id FOR SHARE;
  IF NOT FOUND OR NOT public.can_post_in_channel(poll.channel_id)
    OR NOT EXISTS (SELECT 1 FROM public.messages m WHERE m.id = poll.message_id AND m.deleted_at IS NULL)
    THEN RAISE EXCEPTION 'Poll unavailable' USING ERRCODE = '42501'; END IF;
  IF poll.closes_at IS NOT NULL AND poll.closes_at <= now() THEN RAISE EXCEPTION 'This poll is closed' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.chat_poll_options WHERE id = _option_id AND poll_id = _poll_id) THEN RAISE EXCEPTION 'Option unavailable' USING ERRCODE = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(_poll_id::text || uid::text, 0));
  SELECT EXISTS(SELECT 1 FROM public.chat_poll_votes WHERE poll_id = _poll_id AND option_id = _option_id AND user_id = uid) INTO had_vote;
  IF had_vote THEN
    DELETE FROM public.chat_poll_votes WHERE poll_id = _poll_id AND option_id = _option_id AND user_id = uid;
    RETURN false;
  END IF;
  IF NOT poll.multiple_choice THEN DELETE FROM public.chat_poll_votes WHERE poll_id = _poll_id AND user_id = uid; END IF;
  INSERT INTO public.chat_poll_votes(poll_id, option_id, user_id) VALUES (_poll_id, _option_id, uid);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.vote_chat_poll(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vote_chat_poll(uuid, uuid) TO authenticated;
