-- Drive history is useful to every member who can open the drive.
DROP POLICY IF EXISTS drive_activity_select ON public.drive_activity;
CREATE POLICY drive_activity_select ON public.drive_activity FOR SELECT TO authenticated
  USING (public.can_view_drive(drive_id));

-- Editing a shared note never confers ownership of another person's work.
DROP POLICY IF EXISTS drive_notes_update ON public.drive_notes;
CREATE POLICY drive_notes_update ON public.drive_notes FOR UPDATE TO authenticated
  USING (created_by = auth.uid() AND public.can_edit_drive(drive_id))
  WITH CHECK (created_by = auth.uid() AND public.can_edit_drive(drive_id));
DROP POLICY IF EXISTS drive_notes_delete ON public.drive_notes;
CREATE POLICY drive_notes_delete ON public.drive_notes FOR DELETE TO authenticated
  USING (created_by = auth.uid() AND public.can_edit_drive(drive_id));

CREATE TABLE public.drive_note_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  note_id uuid NOT NULL REFERENCES public.drive_notes(id) ON DELETE CASCADE,
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX drive_note_comments_note_created_idx ON public.drive_note_comments(note_id, created_at, id);
ALTER TABLE public.drive_note_comments ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.drive_note_comments TO authenticated;
GRANT ALL ON public.drive_note_comments TO service_role;
CREATE POLICY drive_note_comments_select ON public.drive_note_comments FOR SELECT TO authenticated
  USING (public.can_view_drive(drive_id));
CREATE POLICY drive_note_comments_insert ON public.drive_note_comments FOR INSERT TO authenticated
  WITH CHECK (author_id = auth.uid() AND public.can_view_drive(drive_id)
    AND EXISTS (SELECT 1 FROM public.drive_notes n WHERE n.id = note_id AND n.drive_id = drive_id));
CREATE POLICY drive_note_comments_update ON public.drive_note_comments FOR UPDATE TO authenticated
  USING (author_id = auth.uid() AND public.can_view_drive(drive_id))
  WITH CHECK (author_id = auth.uid() AND public.can_view_drive(drive_id));
CREATE POLICY drive_note_comments_delete ON public.drive_note_comments FOR DELETE TO authenticated
  USING (author_id = auth.uid() AND public.can_view_drive(drive_id));

CREATE FUNCTION public.guard_drive_note_comment() RETURNS trigger LANGUAGE plpgsql
  SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.body := btrim(NEW.body);
  IF TG_OP = 'UPDATE' THEN
    NEW.id := OLD.id;
    NEW.note_id := OLD.note_id;
    NEW.drive_id := OLD.drive_id;
    NEW.author_id := OLD.author_id;
    NEW.created_at := OLD.created_at;
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_drive_note_comment BEFORE INSERT OR UPDATE ON public.drive_note_comments
  FOR EACH ROW EXECUTE FUNCTION public.guard_drive_note_comment();

-- Admins have no employee row, so their contact details live with their profile.
CREATE TABLE public.admin_profile_details (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  phone text NOT NULL DEFAULT '' CHECK (length(phone) <= 40),
  location text NOT NULL DEFAULT '' CHECK (length(location) <= 100),
  bio text NOT NULL DEFAULT '' CHECK (length(bio) <= 500),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.admin_profile_details ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.admin_profile_details TO authenticated;
GRANT ALL ON public.admin_profile_details TO service_role;
CREATE POLICY admin_profile_details_self ON public.admin_profile_details FOR ALL TO authenticated
  USING (user_id = auth.uid() AND public.has_role(auth.uid(), 'admin'))
  WITH CHECK (user_id = auth.uid() AND public.has_role(auth.uid(), 'admin'));
