-- Channel resources and lightweight, channel-local workflows.
CREATE TABLE public.channel_tabs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id uuid NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('canvas', 'link', 'folder', 'list', 'workflow')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  position integer NOT NULL DEFAULT 0,
  hidden boolean NOT NULL DEFAULT false,
  parent_id uuid REFERENCES public.channel_tabs(id) ON DELETE CASCADE,
  url text,
  content text NOT NULL DEFAULT '' CHECK (length(content) <= 100000),
  workflow_trigger text CHECK (workflow_trigger IN ('manual', 'keyword')),
  workflow_keyword text,
  workflow_action text CHECK (workflow_action IN ('message', 'list_item')),
  workflow_body text,
  workflow_target_tab_id uuid REFERENCES public.channel_tabs(id) ON DELETE SET NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT channel_tabs_parent_kind CHECK (parent_id IS NULL OR kind = 'link'),
  CONSTRAINT channel_tabs_link_url CHECK (kind <> 'link' OR url ~* '^https?://[^[:space:]]+$'),
  CONSTRAINT channel_tabs_workflow_fields CHECK (
    kind <> 'workflow' OR (workflow_trigger IS NOT NULL AND workflow_action IS NOT NULL)
  )
);
CREATE INDEX channel_tabs_channel_position_idx ON public.channel_tabs(channel_id, position, created_at);
CREATE INDEX channel_tabs_parent_idx ON public.channel_tabs(parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE public.channel_list_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id uuid NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  tab_id uuid NOT NULL REFERENCES public.channel_tabs(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 500),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 10000),
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'done')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  assignee_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  due_date date,
  source_message_id uuid REFERENCES public.messages(id) ON DELETE SET NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX channel_list_items_tab_status_idx ON public.channel_list_items(tab_id, status, created_at);
CREATE INDEX channel_list_items_assignee_idx ON public.channel_list_items(assignee_id) WHERE assignee_id IS NOT NULL;

CREATE TABLE public.channel_folder_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id uuid NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  folder_id uuid NOT NULL REFERENCES public.channel_tabs(id) ON DELETE CASCADE,
  attachment_id uuid NOT NULL REFERENCES public.message_attachments(id) ON DELETE CASCADE,
  added_by uuid REFERENCES auth.users(id) ON DELETE SET NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (folder_id, attachment_id)
);
CREATE INDEX channel_folder_files_channel_idx ON public.channel_folder_files(channel_id);

CREATE OR REPLACE FUNCTION public.guard_channel_folder_file()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.channel_tabs t WHERE t.id = NEW.folder_id AND t.channel_id = NEW.channel_id AND t.kind = 'folder') THEN
    RAISE EXCEPTION 'Folder must be in this channel';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.message_attachments a WHERE a.id = NEW.attachment_id AND a.channel_id = NEW.channel_id) THEN
    RAISE EXCEPTION 'File must be from this channel';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_channel_folder_file BEFORE INSERT ON public.channel_folder_files
  FOR EACH ROW EXECUTE FUNCTION public.guard_channel_folder_file();

CREATE OR REPLACE FUNCTION public.guard_channel_resource()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.channel_id <> OLD.channel_id THEN
    RAISE EXCEPTION 'Cannot move a resource to another channel';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW.id := OLD.id;
    NEW.created_by := OLD.created_by;
    NEW.created_at := OLD.created_at;
  END IF;
  IF TG_TABLE_NAME = 'channel_tabs' THEN
    IF TG_OP = 'UPDATE' THEN NEW.kind := OLD.kind; END IF;
    IF NEW.kind = 'workflow' AND NEW.workflow_action = 'message' AND auth.uid() IS NOT NULL
      AND NOT public.can_post_in_channel(NEW.channel_id) THEN
      RAISE EXCEPTION 'Only people who can post may create a message workflow' USING ERRCODE = '42501';
    END IF;
    IF NEW.parent_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.channel_tabs p
      WHERE p.id = NEW.parent_id AND p.channel_id = NEW.channel_id AND p.kind = 'folder'
    ) THEN RAISE EXCEPTION 'Parent must be a folder in this channel'; END IF;
    IF NEW.workflow_target_tab_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.channel_tabs t
      WHERE t.id = NEW.workflow_target_tab_id AND t.channel_id = NEW.channel_id AND t.kind = 'list'
    ) THEN RAISE EXCEPTION 'Workflow target must be a list in this channel'; END IF;
  ELSE
    IF TG_OP = 'UPDATE' AND NEW.tab_id <> OLD.tab_id THEN
      RAISE EXCEPTION 'Cannot move an item to another list';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.channel_tabs t
      WHERE t.id = NEW.tab_id AND t.channel_id = NEW.channel_id AND t.kind = 'list'
    ) THEN RAISE EXCEPTION 'Item must belong to a list in this channel'; END IF;
    IF NEW.assignee_id IS NOT NULL AND NOT public.is_channel_member(NEW.channel_id, NEW.assignee_id) THEN
      RAISE EXCEPTION 'Assignee must be a channel member';
    END IF;
    IF TG_OP = 'UPDATE' THEN NEW.source_message_id := OLD.source_message_id; END IF;
    IF NEW.source_message_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.messages m WHERE m.id = NEW.source_message_id AND m.channel_id = NEW.channel_id
    ) THEN RAISE EXCEPTION 'Source message must be in this channel'; END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_channel_tab BEFORE INSERT OR UPDATE ON public.channel_tabs
  FOR EACH ROW EXECUTE FUNCTION public.guard_channel_resource();
CREATE TRIGGER guard_channel_list_item BEFORE INSERT OR UPDATE ON public.channel_list_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_channel_resource();

ALTER TABLE public.channel_tabs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.channel_list_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.channel_folder_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.channel_tabs, public.channel_list_items, public.channel_folder_files FROM anon;
CREATE POLICY channel_tabs_read ON public.channel_tabs FOR SELECT TO authenticated
  USING (public.can_read_channel(channel_id));
CREATE POLICY channel_tabs_insert ON public.channel_tabs FOR INSERT TO authenticated
  WITH CHECK (public.is_channel_member(channel_id) AND created_by = auth.uid());
CREATE POLICY channel_tabs_update ON public.channel_tabs FOR UPDATE TO authenticated
  USING (public.is_channel_member(channel_id)) WITH CHECK (public.is_channel_member(channel_id));
CREATE POLICY channel_tabs_delete ON public.channel_tabs FOR DELETE TO authenticated
  USING (public.is_channel_member(channel_id));
CREATE POLICY channel_list_items_read ON public.channel_list_items FOR SELECT TO authenticated
  USING (public.can_read_channel(channel_id));
CREATE POLICY channel_list_items_insert ON public.channel_list_items FOR INSERT TO authenticated
  WITH CHECK (public.is_channel_member(channel_id) AND created_by = auth.uid());
CREATE POLICY channel_list_items_update ON public.channel_list_items FOR UPDATE TO authenticated
  USING (public.is_channel_member(channel_id)) WITH CHECK (public.is_channel_member(channel_id));
CREATE POLICY channel_list_items_delete ON public.channel_list_items FOR DELETE TO authenticated
  USING (public.is_channel_member(channel_id));
CREATE POLICY channel_folder_files_read ON public.channel_folder_files FOR SELECT TO authenticated
  USING (public.can_read_channel(channel_id));
CREATE POLICY channel_folder_files_insert ON public.channel_folder_files FOR INSERT TO authenticated
  WITH CHECK (public.is_channel_member(channel_id) AND added_by = auth.uid());
CREATE POLICY channel_folder_files_delete ON public.channel_folder_files FOR DELETE TO authenticated
  USING (public.is_channel_member(channel_id));

-- Workflow execution stays in the database so keyword triggers also work for
-- messages sent through scheduled delivery or other clients.
CREATE OR REPLACE FUNCTION public.run_channel_workflow(_tab_id uuid, _input text DEFAULT '')
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE w public.channel_tabs%ROWTYPE;
DECLARE rendered text;
BEGIN
  SELECT * INTO w FROM public.channel_tabs WHERE id = _tab_id AND kind = 'workflow';
  IF NOT FOUND OR NOT public.is_channel_member(w.channel_id) THEN
    RAISE EXCEPTION 'Workflow unavailable' USING ERRCODE = '42501';
  END IF;
  IF w.workflow_trigger <> 'manual' THEN
    RAISE EXCEPTION 'This workflow runs when its keyword appears';
  END IF;
  IF length(_input) > 2000 THEN RAISE EXCEPTION 'Input is too long'; END IF;
  rendered := replace(coalesce(w.workflow_body, ''), '{{input}}', trim(_input));
  IF w.workflow_action = 'message' THEN
    IF NOT public.can_post_in_channel(w.channel_id) THEN
      RAISE EXCEPTION 'You cannot post in this channel' USING ERRCODE = '42501';
    END IF;
    IF length(trim(rendered)) = 0 OR length(rendered) > 8000 THEN RAISE EXCEPTION 'Message must be 1–8000 characters'; END IF;
    INSERT INTO public.messages(channel_id, author_kind, body, metadata)
    VALUES (w.channel_id, 'system', rendered, jsonb_build_object('workflow_id', w.id, 'requested_by', auth.uid()));
  ELSIF w.workflow_action = 'list_item' THEN
    IF w.workflow_target_tab_id IS NULL THEN RAISE EXCEPTION 'Choose a target list'; END IF;
    IF length(trim(rendered)) = 0 OR length(rendered) > 500 THEN RAISE EXCEPTION 'Item name must be 1–500 characters'; END IF;
    INSERT INTO public.channel_list_items(channel_id, tab_id, title, created_by)
    VALUES (w.channel_id, w.workflow_target_tab_id, rendered, auth.uid());
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.run_channel_workflow(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.run_channel_workflow(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.run_keyword_channel_workflows()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE w public.channel_tabs%ROWTYPE;
DECLARE rendered text;
BEGIN
  IF NEW.author_kind <> 'user' OR NEW.deleted_at IS NOT NULL OR length(NEW.body) = 0 THEN RETURN NEW; END IF;
  FOR w IN SELECT * FROM public.channel_tabs
    WHERE channel_id = NEW.channel_id AND kind = 'workflow' AND workflow_trigger = 'keyword'
      AND length(trim(coalesce(workflow_keyword, ''))) > 0
      AND position(lower(workflow_keyword) in lower(NEW.body)) > 0
  LOOP
    rendered := replace(coalesce(w.workflow_body, ''), '{{input}}', NEW.body);
    IF w.workflow_action = 'message' AND length(trim(rendered)) BETWEEN 1 AND 8000 THEN
      INSERT INTO public.messages(channel_id, author_kind, body, metadata)
      VALUES (w.channel_id, 'system', rendered, jsonb_build_object('workflow_id', w.id, 'source_message_id', NEW.id));
    ELSIF w.workflow_action = 'list_item' AND w.workflow_target_tab_id IS NOT NULL AND length(trim(rendered)) > 0 THEN
      INSERT INTO public.channel_list_items(channel_id, tab_id, title, source_message_id, created_by)
      VALUES (w.channel_id, w.workflow_target_tab_id, left(rendered, 500), NEW.id, NEW.user_id);
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
CREATE TRIGGER run_keyword_channel_workflows AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.run_keyword_channel_workflows();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'channel_tabs') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.channel_tabs;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'channel_list_items') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.channel_list_items;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'message_attachments') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.message_attachments;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'channel_folder_files') THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.channel_folder_files;
    END IF;
  END IF;
END;
$$;
