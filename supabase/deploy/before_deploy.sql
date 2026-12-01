-- Every migration needed BEFORE deploying the version with the shared drive.
-- Paste the whole file into the Supabase SQL Editor and run it once.
-- All or nothing: if anything fails, nothing is changed. Safe to run again.
-- Generated from supabase/migrations; the Flow join migrations (20261130000003
-- and 20261130000004) are left out on purpose, they are applied after deploying.
BEGIN;
SET LOCAL lock_timeout = '15s';
SET LOCAL statement_timeout = '5min';

DO $flow_check$ BEGIN
  IF to_regclass('public.channels') IS NULL OR to_regclass('public.projects') IS NULL
    OR to_regclass('public.employee_reporting_lines') IS NULL OR to_regprocedure('public.get_me()') IS NULL THEN
    RAISE EXCEPTION 'This database is missing earlier Flow migrations (RBAC, chat, projects). Nothing was changed.';
  END IF;
END $flow_check$;

-- ===================================================================
-- 20261126000002_admin_only_org_edits.sql
-- ===================================================================
-- Managers ("team leads") keep VIEW access to their own office, but only admins
-- can change offices' settings (attendance location, geofence, IP rules, hours),
-- office departments, access control and employee records.
--
-- Replaces the write side of 20260611000001_team_lead_office_scoped_admin_access.
-- Admin policies ("Admins can manage ...") are untouched. Employees keep their own
-- limited self-edit (policy "Users can update own employee record" + the
-- aa_guard_employee_update column guard).

-- office_settings: was ALL for team leads; read access stays via
-- "Users can view assigned office settings".
DROP POLICY IF EXISTS "Team leads can manage assigned office settings" ON public.office_settings;

-- office_departments: same; read stays via "Users can view assigned office departments".
DROP POLICY IF EXISTS "Team leads can manage assigned office departments" ON public.office_departments;

-- access_control: was ALL for team leads; keep read-only for their office.
DROP POLICY IF EXISTS "Team leads can manage office access control" ON public.access_control;
DROP POLICY IF EXISTS "Team leads can view office access control" ON public.access_control;
CREATE POLICY "Team leads can view office access control" ON public.access_control
  FOR SELECT TO authenticated
  USING (
    public.is_team_lead_for_office(auth.uid(), office_id)
    AND public.is_team_lead_for_employee(auth.uid(), employee_id)
  );

-- employees: team leads could insert, update and delete records in their office.
-- Read access stays ("Team leads can view office employees",
-- "Managers can view managed employee records").
DROP POLICY IF EXISTS "Team leads can insert office employees" ON public.employees;
DROP POLICY IF EXISTS "Team leads can update office employees" ON public.employees;
DROP POLICY IF EXISTS "Team leads can delete office employees" ON public.employees;

-- profiles: managers could activate/deactivate accounts of people in their office.
-- Now only admins can; everyone can still change their own name and photo.
CREATE OR REPLACE FUNCTION public.guard_profile_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  uid uuid := auth.uid();
  self_cols text[] := ARRAY['full_name','avatar_url','updated_at'];
BEGIN
  IF uid IS NULL OR public.has_role(uid, 'admin') THEN
    RETURN NEW;
  END IF;

  IF OLD.id = uid THEN
    IF (to_jsonb(NEW) - self_cols) IS DISTINCT FROM (to_jsonb(OLD) - self_cols) THEN
      RAISE EXCEPTION 'You can only change your name and photo' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Only admins can change other people''s profiles' USING ERRCODE = '42501';
END;
$$;


-- ===================================================================
-- 20261127000001_admin_only_duty_schedules.sql
-- ===================================================================
-- Managers retain read access to their office's schedules, but only admins
-- can change them. This closes the remaining write policy from
-- 20260611000001_team_lead_office_scoped_admin_access.
DROP POLICY IF EXISTS "Team leads can manage office duty schedules" ON public.duty_schedules;

DROP POLICY IF EXISTS "Team leads can view office duty schedules" ON public.duty_schedules;
CREATE POLICY "Team leads can view office duty schedules" ON public.duty_schedules
  FOR SELECT TO authenticated
  USING (
    public.is_team_lead_for_office(auth.uid(), office_id)
    AND public.is_team_lead_for_employee(auth.uid(), employee_id)
  );

-- The profile trigger already rejects changes to other users by non-admins.
-- Remove the obsolete manager UPDATE policy as defense in depth; the existing
-- self-update policy still allows a user to edit their own name and photo.
DROP POLICY IF EXISTS "Team leads can update office profiles" ON public.profiles;


-- ===================================================================
-- 20261127000002_scheduled_chat_messages.sql
-- ===================================================================
DO $flow_run$ BEGIN IF to_regclass('public.scheduled_chat_messages') IS NULL THEN EXECUTE $flow_sql$
-- Queue text messages on the server so delivery does not depend on an open tab.
CREATE TABLE public.scheduled_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id uuid NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES public.messages(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 8000),
  mentions uuid[] NOT NULL DEFAULT '{}',
  send_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  sent_message_id uuid REFERENCES public.messages(id) ON DELETE SET NULL,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX scheduled_chat_due_idx ON public.scheduled_chat_messages (send_at)
  WHERE status = 'pending';
CREATE INDEX scheduled_chat_user_idx ON public.scheduled_chat_messages (user_id, created_at DESC);

ALTER TABLE public.scheduled_chat_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.scheduled_chat_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.scheduled_chat_messages TO authenticated;

CREATE POLICY scheduled_chat_select ON public.scheduled_chat_messages FOR SELECT TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY scheduled_chat_insert ON public.scheduled_chat_messages FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND status = 'pending'
    AND sent_message_id IS NULL
    AND last_error IS NULL
    AND send_at > now()
    AND public.can_post_in_channel(channel_id)
    AND (parent_id IS NULL OR EXISTS (
      SELECT 1 FROM public.messages p
      WHERE p.id = scheduled_chat_messages.parent_id
        AND p.channel_id = scheduled_chat_messages.channel_id AND p.parent_id IS NULL
    ))
  );

CREATE POLICY scheduled_chat_delete ON public.scheduled_chat_messages FOR DELETE TO authenticated
  USING (user_id = auth.uid() AND status IN ('pending', 'failed'));

CREATE OR REPLACE FUNCTION public.publish_scheduled_chat_messages()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  job public.scheduled_chat_messages%ROWTYPE;
  new_message_id uuid;
  published integer := 0;
BEGIN
  FOR job IN
    SELECT * FROM public.scheduled_chat_messages
    WHERE status = 'pending' AND send_at <= now()
    ORDER BY send_at, created_at LIMIT 100
    FOR UPDATE SKIP LOCKED
  LOOP
    IF NOT public.can_post_in_channel(job.channel_id, job.user_id) THEN
      UPDATE public.scheduled_chat_messages
      SET status = 'failed', last_error = 'You can no longer post in this conversation'
      WHERE id = job.id;
      CONTINUE;
    END IF;

    BEGIN
      INSERT INTO public.messages (channel_id, user_id, parent_id, body, mentions)
      VALUES (job.channel_id, job.user_id, job.parent_id, job.body, job.mentions)
      RETURNING id INTO new_message_id;

      UPDATE public.scheduled_chat_messages
      SET status = 'sent', sent_message_id = new_message_id, last_error = NULL
      WHERE id = job.id;
      published := published + 1;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.scheduled_chat_messages
      SET status = 'failed', last_error = left(SQLERRM, 500)
      WHERE id = job.id;
    END;
  END LOOP;
  RETURN published;
END;
$$;

REVOKE ALL ON FUNCTION public.publish_scheduled_chat_messages() FROM PUBLIC, anon, authenticated;

-- Existing deployments already use pg_cron for attendance and notifications.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'publish-scheduled-chat-messages') THEN
    PERFORM cron.schedule(
      'publish-scheduled-chat-messages',
      '* * * * *',
      'select public.publish_scheduled_chat_messages();'
    );
  END IF;
END $$;

$flow_sql$; END IF; END $flow_run$;

-- ===================================================================
-- 20261130000001_chat_orphan_upload_cleanup.sql
-- ===================================================================
-- Uploaded files are staged before the message row is created. Let an uploader
-- remove only their own unattached staged files if a later step fails.
CREATE INDEX IF NOT EXISTS message_attachments_storage_path_idx ON public.message_attachments (storage_path);

DROP POLICY IF EXISTS chat_files_delete_own_unattached ON storage.objects;
CREATE POLICY chat_files_delete_own_unattached ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'chat-files'
    AND split_part(name, '/', 2) = (SELECT auth.uid())::text
    AND public.can_read_channel(public.chat_path_channel(name))
    AND NOT EXISTS (
      SELECT 1 FROM public.message_attachments a
      WHERE a.storage_path = storage.objects.name
    )
  );


-- ===================================================================
-- 20261130000002_chat_channel_tabs.sql
-- ===================================================================
DO $flow_run$ BEGIN IF to_regclass('public.channel_tabs') IS NULL THEN EXECUTE $flow_sql$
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

$flow_sql$; END IF; END $flow_run$;

-- ===================================================================
-- 20261130000005_chat_huddle_notifications.sql
-- ===================================================================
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


-- ===================================================================
-- 20261130235900_drive.sql
-- ===================================================================
-- Shared Drive. Metadata lives here; file bytes live in Telegram and only pass
-- through the Express server (server/drive).
-- Access model:
--   * One company drive plus team drives.
--   * Roles: viewer (read, download), editor (upload, folders, move, trash, share, notes),
--     manager (also members, settings, restore). Admins are managers of every drive.
--   * An explicit drive_members row always wins over drives.default_role.
--   * Deactivated accounts have no access at all.
--   * Browsers never write folders or files directly: they call the RPCs below.
--     Functions named drive_server_* are for the service role only.

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.drives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  description text CHECK (length(description) <= 500),
  is_company boolean NOT NULL DEFAULT false,
  default_role text NOT NULL DEFAULT 'none' CHECK (default_role IN ('none', 'viewer', 'editor')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS drives_one_company ON public.drives (is_company) WHERE is_company;

CREATE TABLE IF NOT EXISTS public.drive_members (
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer', 'editor', 'manager')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (drive_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_drive_members_user ON public.drive_members (user_id);

-- trash_id: id of the item whose deletion put this row in the trash. A trashed
-- folder and everything inside it share one trash_id, so restore is exact.
CREATE TABLE IF NOT EXISTS public.drive_folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE RESTRICT,
  parent_id uuid,
  name text NOT NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  trash_id uuid,
  UNIQUE (id, drive_id),
  CHECK (parent_id <> id),
  -- Same-drive parent, enforced by the composite key.
  FOREIGN KEY (parent_id, drive_id) REFERENCES public.drive_folders (id, drive_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_drive_folders_drive ON public.drive_folders (drive_id, parent_id);
CREATE INDEX IF NOT EXISTS idx_drive_folders_parent ON public.drive_folders (parent_id);
CREATE INDEX IF NOT EXISTS idx_drive_folders_trash ON public.drive_folders (trash_id) WHERE trash_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.drive_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE RESTRICT,
  folder_id uuid,
  name text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  mime_type text,
  uploaded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  uploaded_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  trash_id uuid,
  FOREIGN KEY (folder_id, drive_id) REFERENCES public.drive_folders (id, drive_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_drive_files_folder ON public.drive_files (drive_id, folder_id);
CREATE INDEX IF NOT EXISTS idx_drive_files_folder_id ON public.drive_files (folder_id);
CREATE INDEX IF NOT EXISTS idx_drive_files_trash ON public.drive_files (trash_id) WHERE trash_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.drive_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES public.drive_files(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  download_count integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_drive_shares_file ON public.drive_shares (file_id);

CREATE TABLE IF NOT EXISTS public.drive_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 80),
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 4000),
  color text NOT NULL DEFAULT 'yellow' CHECK (color IN ('yellow', 'blue', 'green', 'pink', 'violet')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_drive_notes_drive ON public.drive_notes (drive_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.drive_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  kind text NOT NULL,
  item_id uuid,
  item_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_drive_activity_drive ON public.drive_activity (drive_id, created_at DESC);

-- Where the bytes are. In the private schema: not reachable from the browser.
CREATE SCHEMA IF NOT EXISTS private;

CREATE TABLE IF NOT EXISTS private.drive_file_locations (
  file_id uuid PRIMARY KEY REFERENCES public.drive_files(id) ON DELETE RESTRICT,
  peer text NOT NULL CHECK (peer IN ('channel', 'self')),
  message_id bigint NOT NULL,
  wrapped_key text,               -- NULL for imported, unencrypted files
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (peer, message_id)
);

CREATE TABLE IF NOT EXISTS private.drive_uploads (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  drive_id uuid NOT NULL REFERENCES public.drives(id) ON DELETE CASCADE,
  folder_id uuid,
  name text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  mime_type text,
  chunk_bytes integer NOT NULL,
  telegram_file_id text NOT NULL,
  random_id text NOT NULL,
  wrapped_key text NOT NULL,
  next_chunk integer NOT NULL DEFAULT 0,
  message_id bigint,
  file_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- Access helpers
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.drive_role_for(_drive_id uuid, _user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = _user_id AND p.status = 'active') THEN NULL
    WHEN public.has_role(_user_id, 'admin') THEN 'manager'
    ELSE COALESCE(
      (SELECT m.role FROM public.drive_members m WHERE m.drive_id = d.id AND m.user_id = _user_id),
      CASE WHEN d.default_role <> 'none'
             AND EXISTS (SELECT 1 FROM public.employees e WHERE e.user_id = _user_id)
           THEN d.default_role END)
  END
  FROM public.drives d WHERE d.id = _drive_id
$$;

CREATE OR REPLACE FUNCTION public.drive_role(_drive_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT private.drive_role_for(_drive_id, auth.uid())
$$;

CREATE OR REPLACE FUNCTION public.can_view_drive(_drive_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(private.drive_role_for(_drive_id, auth.uid()) IS NOT NULL, false)
$$;

CREATE OR REPLACE FUNCTION public.can_edit_drive(_drive_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(private.drive_role_for(_drive_id, auth.uid()) IN ('editor', 'manager'), false)
$$;

CREATE OR REPLACE FUNCTION public.can_manage_drive(_drive_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(private.drive_role_for(_drive_id, auth.uid()) = 'manager', false)
$$;

CREATE OR REPLACE FUNCTION public.can_edit_drive_file(_file_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE((SELECT public.can_edit_drive(f.drive_id) FROM public.drive_files f WHERE f.id = _file_id), false)
$$;

-- File and folder names: trimmed, 1-255 characters, no slashes or control characters.
CREATE OR REPLACE FUNCTION private.drive_clean_name(_name text)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE n text := btrim(COALESCE(_name, ''));
BEGIN
  IF length(n) < 1 OR length(n) > 255 OR n ~ '[/\\[:cntrl:]]' OR n IN ('.', '..') THEN
    RAISE EXCEPTION 'Names must be 1-255 characters without slashes' USING ERRCODE = '22023';
  END IF;
  RETURN n;
END;
$$;

CREATE OR REPLACE FUNCTION private.drive_log(_drive_id uuid, _actor uuid, _kind text, _item_id uuid, _item_name text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.drive_activity (drive_id, actor_id, kind, item_id, item_name)
  VALUES (_drive_id, _actor, _kind, _item_id, _item_name)
$$;

-- A usable target folder: NULL (drive root) or a live folder of that drive.
CREATE OR REPLACE FUNCTION private.drive_assert_folder(_drive_id uuid, _folder_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF _folder_id IS NOT NULL THEN
    -- Lock it so it can't be trashed while something is being put inside.
    PERFORM 1 FROM public.drive_folders
     WHERE id = _folder_id AND drive_id = _drive_id AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Folder not found' USING ERRCODE = 'P0002';
    END IF;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------
ALTER TABLE public.drives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.drive_file_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.drive_uploads ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.drives, public.drive_members, public.drive_folders, public.drive_files,
  public.drive_shares, public.drive_notes, public.drive_activity FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.drives, public.drive_members, public.drive_notes TO authenticated;
GRANT SELECT ON public.drive_folders, public.drive_files, public.drive_activity TO authenticated;
-- token_hash is never readable from the browser.
GRANT SELECT (id, file_id, created_by, created_at, expires_at, revoked_at, download_count) ON public.drive_shares TO authenticated;
GRANT ALL ON public.drives, public.drive_members, public.drive_folders, public.drive_files,
  public.drive_shares, public.drive_notes, public.drive_activity TO service_role;
REVOKE ALL ON private.drive_file_locations, private.drive_uploads FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS drives_select ON public.drives;
CREATE POLICY drives_select ON public.drives FOR SELECT TO authenticated
  USING (public.can_view_drive(id));
DROP POLICY IF EXISTS drives_insert ON public.drives;
CREATE POLICY drives_insert ON public.drives FOR INSERT TO authenticated
  WITH CHECK (
    created_by = auth.uid() AND NOT is_company
    AND (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'manager'))
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.status = 'active')
  );
DROP POLICY IF EXISTS drives_update ON public.drives;
CREATE POLICY drives_update ON public.drives FOR UPDATE TO authenticated
  USING (public.can_manage_drive(id)) WITH CHECK (public.can_manage_drive(id));
-- Only empty team drives: folders and files reference the drive with ON DELETE RESTRICT.
DROP POLICY IF EXISTS drives_delete ON public.drives;
CREATE POLICY drives_delete ON public.drives FOR DELETE TO authenticated
  USING (NOT is_company AND public.can_manage_drive(id));

DROP POLICY IF EXISTS drive_members_select ON public.drive_members;
CREATE POLICY drive_members_select ON public.drive_members FOR SELECT TO authenticated
  USING (public.can_view_drive(drive_id));
DROP POLICY IF EXISTS drive_members_insert ON public.drive_members;
CREATE POLICY drive_members_insert ON public.drive_members FOR INSERT TO authenticated
  WITH CHECK (public.can_manage_drive(drive_id));
DROP POLICY IF EXISTS drive_members_update ON public.drive_members;
CREATE POLICY drive_members_update ON public.drive_members FOR UPDATE TO authenticated
  USING (public.can_manage_drive(drive_id)) WITH CHECK (public.can_manage_drive(drive_id));
DROP POLICY IF EXISTS drive_members_delete ON public.drive_members;
CREATE POLICY drive_members_delete ON public.drive_members FOR DELETE TO authenticated
  USING (public.can_manage_drive(drive_id));

DROP POLICY IF EXISTS drive_folders_select ON public.drive_folders;
CREATE POLICY drive_folders_select ON public.drive_folders FOR SELECT TO authenticated
  USING (public.can_view_drive(drive_id) AND (deleted_at IS NULL OR public.can_edit_drive(drive_id)));
DROP POLICY IF EXISTS drive_files_select ON public.drive_files;
CREATE POLICY drive_files_select ON public.drive_files FOR SELECT TO authenticated
  USING (public.can_view_drive(drive_id) AND (deleted_at IS NULL OR public.can_edit_drive(drive_id)));
DROP POLICY IF EXISTS drive_shares_select ON public.drive_shares;
CREATE POLICY drive_shares_select ON public.drive_shares FOR SELECT TO authenticated
  USING (public.can_edit_drive_file(file_id));
DROP POLICY IF EXISTS drive_activity_select ON public.drive_activity;
CREATE POLICY drive_activity_select ON public.drive_activity FOR SELECT TO authenticated
  USING (public.can_manage_drive(drive_id));

DROP POLICY IF EXISTS drive_notes_select ON public.drive_notes;
CREATE POLICY drive_notes_select ON public.drive_notes FOR SELECT TO authenticated
  USING (public.can_view_drive(drive_id));
DROP POLICY IF EXISTS drive_notes_insert ON public.drive_notes;
CREATE POLICY drive_notes_insert ON public.drive_notes FOR INSERT TO authenticated
  WITH CHECK (created_by = auth.uid() AND public.can_edit_drive(drive_id));
DROP POLICY IF EXISTS drive_notes_update ON public.drive_notes;
CREATE POLICY drive_notes_update ON public.drive_notes FOR UPDATE TO authenticated
  USING (public.can_edit_drive(drive_id)) WITH CHECK (public.can_edit_drive(drive_id));
DROP POLICY IF EXISTS drive_notes_delete ON public.drive_notes;
CREATE POLICY drive_notes_delete ON public.drive_notes FOR DELETE TO authenticated
  USING (public.can_edit_drive(drive_id));

-- ---------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_drive_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.name := btrim(NEW.name);
  IF TG_OP = 'UPDATE' THEN
    NEW.id := OLD.id;
    NEW.is_company := OLD.is_company;
    NEW.created_at := OLD.created_at;
    IF auth.uid() IS NOT NULL THEN NEW.created_by := OLD.created_by; END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS aa_guard_drive_write ON public.drives;
CREATE TRIGGER aa_guard_drive_write BEFORE INSERT OR UPDATE ON public.drives
  FOR EACH ROW EXECUTE FUNCTION public.guard_drive_write();

CREATE OR REPLACE FUNCTION public.add_drive_creator()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.created_by IS NOT NULL THEN
    INSERT INTO public.drive_members (drive_id, user_id, role)
    VALUES (NEW.id, NEW.created_by, 'manager') ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS add_drive_creator ON public.drives;
CREATE TRIGGER add_drive_creator AFTER INSERT ON public.drives
  FOR EACH ROW EXECUTE FUNCTION public.add_drive_creator();

CREATE OR REPLACE FUNCTION public.guard_drive_member_write()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.drive_id := OLD.drive_id;
    NEW.user_id := OLD.user_id;
    NEW.created_at := OLD.created_at;
  ELSIF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = NEW.user_id AND p.status = 'active') THEN
    RAISE EXCEPTION 'Only active people can be added to a drive' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS aa_guard_drive_member_write ON public.drive_members;
CREATE TRIGGER aa_guard_drive_member_write BEFORE INSERT OR UPDATE ON public.drive_members
  FOR EACH ROW EXECUTE FUNCTION public.guard_drive_member_write();

CREATE OR REPLACE FUNCTION public.guard_drive_note_update()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  NEW.id := OLD.id;
  NEW.drive_id := OLD.drive_id;
  NEW.created_at := OLD.created_at;
  IF auth.uid() IS NOT NULL THEN
    NEW.created_by := OLD.created_by;
    NEW.created_by_name := OLD.created_by_name;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS aa_guard_drive_note_update ON public.drive_notes;
CREATE TRIGGER aa_guard_drive_note_update BEFORE UPDATE ON public.drive_notes
  FOR EACH ROW EXECUTE FUNCTION public.guard_drive_note_update();

-- A note's displayed author name cannot be chosen by the browser.
CREATE OR REPLACE FUNCTION public.guard_drive_note_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.created_by_name := NULL;
    NEW.created_at := now();
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS aa_guard_drive_note_insert ON public.drive_notes;
CREATE TRIGGER aa_guard_drive_note_insert BEFORE INSERT ON public.drive_notes
  FOR EACH ROW EXECUTE FUNCTION public.guard_drive_note_insert();

-- ---------------------------------------------------------------------
-- Browser RPCs
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_drives()
RETURNS TABLE (
  id uuid, name text, description text, is_company boolean, default_role text,
  my_role text, file_count bigint, size_bytes bigint, updated_at timestamptz
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, d.name, d.description, d.is_company, d.default_role, r.role,
         COALESCE(s.n, 0), COALESCE(s.total, 0)::bigint, d.updated_at
  FROM public.drives d
  CROSS JOIN LATERAL (SELECT private.drive_role_for(d.id, auth.uid()) AS role) r
  LEFT JOIN LATERAL (
    SELECT count(*) AS n, sum(f.size_bytes) AS total
    FROM public.drive_files f WHERE f.drive_id = d.id AND f.deleted_at IS NULL
  ) s ON r.role IS NOT NULL
  WHERE r.role IS NOT NULL
  ORDER BY d.is_company DESC, lower(d.name)
$$;

-- Recursive size of every live folder in a drive.
CREATE OR REPLACE FUNCTION public.drive_folder_sizes(_drive_id uuid)
RETURNS TABLE (folder_id uuid, size_bytes bigint, file_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH RECURSIVE tree AS (
    SELECT f.id AS root, f.id FROM public.drive_folders f
    WHERE f.drive_id = _drive_id AND f.deleted_at IS NULL AND public.can_view_drive(_drive_id)
    UNION ALL
    SELECT t.root, c.id FROM tree t
    JOIN public.drive_folders c ON c.parent_id = t.id AND c.deleted_at IS NULL
  )
  SELECT t.root, COALESCE(sum(x.size_bytes), 0)::bigint, count(x.id)
  FROM tree t
  LEFT JOIN public.drive_files x ON x.folder_id = t.id AND x.deleted_at IS NULL
  GROUP BY t.root
$$;

CREATE OR REPLACE FUNCTION public.drive_create_folder(_drive_id uuid, _parent_id uuid, _name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE new_id uuid; n text := private.drive_clean_name(_name);
BEGIN
  IF NOT public.can_edit_drive(_drive_id) THEN
    RAISE EXCEPTION 'You can''t add folders to this drive' USING ERRCODE = '42501';
  END IF;
  -- Serialised with drive_trash, so a new folder can't slip into one being trashed.
  PERFORM pg_advisory_xact_lock(hashtextextended('drive:' || _drive_id::text, 0));
  PERFORM private.drive_assert_folder(_drive_id, _parent_id);
  INSERT INTO public.drive_folders (drive_id, parent_id, name, created_by)
  VALUES (_drive_id, _parent_id, n, auth.uid()) RETURNING id INTO new_id;
  PERFORM private.drive_log(_drive_id, auth.uid(), 'folder_created', new_id, n);
  RETURN new_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_rename(_kind text, _id uuid, _name text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; n text := private.drive_clean_name(_name);
BEGIN
  IF _kind = 'folder' THEN
    SELECT drive_id INTO d FROM public.drive_folders WHERE id = _id AND deleted_at IS NULL;
  ELSIF _kind = 'file' THEN
    SELECT drive_id INTO d FROM public.drive_files WHERE id = _id AND deleted_at IS NULL;
  END IF;
  IF d IS NULL OR NOT public.can_edit_drive(d) THEN
    RAISE EXCEPTION 'You can''t rename this item' USING ERRCODE = '42501';
  END IF;
  IF _kind = 'folder' THEN
    UPDATE public.drive_folders SET name = n, updated_at = now() WHERE id = _id;
  ELSE
    UPDATE public.drive_files SET name = n, updated_at = now() WHERE id = _id;
  END IF;
  PERFORM private.drive_log(d, auth.uid(), 'renamed', _id, n);
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_move(_kind text, _id uuid, _target_folder_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; n text;
BEGIN
  IF _kind = 'folder' THEN
    SELECT drive_id, name INTO d, n FROM public.drive_folders WHERE id = _id AND deleted_at IS NULL;
  ELSIF _kind = 'file' THEN
    SELECT drive_id, name INTO d, n FROM public.drive_files WHERE id = _id AND deleted_at IS NULL;
  END IF;
  IF d IS NULL OR NOT public.can_edit_drive(d) THEN
    RAISE EXCEPTION 'You can''t move this item' USING ERRCODE = '42501';
  END IF;
  -- One structural change per drive at a time, so two moves can't form a cycle.
  PERFORM pg_advisory_xact_lock(hashtextextended('drive:' || d::text, 0));
  PERFORM private.drive_assert_folder(d, _target_folder_id);
  IF _kind = 'folder' THEN
    IF EXISTS (
      WITH RECURSIVE up AS (
        SELECT f.id, f.parent_id FROM public.drive_folders f WHERE f.id = _target_folder_id
        UNION ALL
        SELECT p.id, p.parent_id FROM up JOIN public.drive_folders p ON p.id = up.parent_id
      ) SELECT 1 FROM up WHERE up.id = _id
    ) THEN
      RAISE EXCEPTION 'A folder can''t be moved into itself' USING ERRCODE = '23514';
    END IF;
    UPDATE public.drive_folders SET parent_id = _target_folder_id, updated_at = now()
     WHERE id = _id AND deleted_at IS NULL;
  ELSE
    UPDATE public.drive_files SET folder_id = _target_folder_id, updated_at = now()
     WHERE id = _id AND deleted_at IS NULL;
  END IF;
  PERFORM private.drive_log(d, auth.uid(), 'moved', _id, n);
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_trash(_kind text, _id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; n text;
BEGIN
  IF _kind = 'folder' THEN
    SELECT drive_id, name INTO d, n FROM public.drive_folders WHERE id = _id AND deleted_at IS NULL;
  ELSIF _kind = 'file' THEN
    SELECT drive_id, name INTO d, n FROM public.drive_files WHERE id = _id AND deleted_at IS NULL;
  END IF;
  IF d IS NULL OR NOT public.can_edit_drive(d) THEN
    RAISE EXCEPTION 'You can''t delete this item' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('drive:' || d::text, 0));
  IF _kind = 'file' THEN
    UPDATE public.drive_files SET deleted_at = now(), deleted_by = auth.uid(), trash_id = _id
     WHERE id = _id AND deleted_at IS NULL;
  ELSE
    WITH RECURSIVE tree AS (
      SELECT f.id FROM public.drive_folders f WHERE f.id = _id AND f.deleted_at IS NULL
      UNION ALL
      SELECT c.id FROM tree t JOIN public.drive_folders c ON c.parent_id = t.id AND c.deleted_at IS NULL
    )
    UPDATE public.drive_folders SET deleted_at = now(), deleted_by = auth.uid(), trash_id = _id
     WHERE id IN (SELECT id FROM tree);
    UPDATE public.drive_files f SET deleted_at = now(), deleted_by = auth.uid(), trash_id = _id
     WHERE f.deleted_at IS NULL
       AND f.folder_id IN (SELECT x.id FROM public.drive_folders x WHERE x.trash_id = _id);
  END IF;
  PERFORM private.drive_log(d, auth.uid(), 'trashed', _id, n);
END;
$$;

-- Managers, or the person who trashed it (so Undo works for editors).
CREATE OR REPLACE FUNCTION public.drive_restore(_kind text, _id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; n text; by_user uuid; parent uuid;
BEGIN
  IF _kind = 'folder' THEN
    SELECT drive_id, name, deleted_by, parent_id INTO d, n, by_user, parent
      FROM public.drive_folders WHERE id = _id AND trash_id = _id;
  ELSIF _kind = 'file' THEN
    SELECT drive_id, name, deleted_by, folder_id INTO d, n, by_user, parent
      FROM public.drive_files WHERE id = _id AND trash_id = _id;
  END IF;
  IF d IS NULL OR NOT (public.can_manage_drive(d) OR (public.can_edit_drive(d) AND by_user = auth.uid())) THEN
    RAISE EXCEPTION 'You can''t restore this item' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('drive:' || d::text, 0));
  -- Parent gone or still in the trash: put it back at the top of the drive.
  IF parent IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.drive_folders p WHERE p.id = parent AND p.deleted_at IS NULL
  ) THEN
    parent := NULL;
  END IF;
  IF _kind = 'folder' THEN
    UPDATE public.drive_folders SET parent_id = parent WHERE id = _id AND trash_id = _id;
  ELSE
    UPDATE public.drive_files SET folder_id = parent WHERE id = _id AND trash_id = _id;
  END IF;
  UPDATE public.drive_folders SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL WHERE trash_id = _id;
  UPDATE public.drive_files SET deleted_at = NULL, deleted_by = NULL, trash_id = NULL WHERE trash_id = _id;
  PERFORM private.drive_log(d, auth.uid(), 'restored', _id, n);
END;
$$;

-- Returns the link token once; only its hash is stored.
CREATE OR REPLACE FUNCTION public.drive_create_share(_file_id uuid, _expires_at timestamptz DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; n text; token text;
BEGIN
  SELECT drive_id, name INTO d, n FROM public.drive_files WHERE id = _file_id AND deleted_at IS NULL;
  IF d IS NULL OR NOT public.can_edit_drive(d) THEN
    RAISE EXCEPTION 'You can''t share this file' USING ERRCODE = '42501';
  END IF;
  IF _expires_at IS NOT NULL AND _expires_at <= now() THEN
    RAISE EXCEPTION 'The expiry must be in the future' USING ERRCODE = '22023';
  END IF;
  token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  INSERT INTO public.drive_shares (file_id, token_hash, created_by, expires_at)
  VALUES (_file_id, encode(sha256(convert_to(token, 'UTF8')), 'hex'), auth.uid(), _expires_at);
  PERFORM private.drive_log(d, auth.uid(), 'shared', _file_id, n);
  RETURN token;
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_revoke_share(_share_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; f uuid; n text;
BEGIN
  SELECT x.drive_id, x.id, x.name INTO d, f, n
  FROM public.drive_shares s JOIN public.drive_files x ON x.id = s.file_id WHERE s.id = _share_id;
  IF d IS NULL OR NOT public.can_edit_drive(d) THEN
    RAISE EXCEPTION 'You can''t revoke this link' USING ERRCODE = '42501';
  END IF;
  UPDATE public.drive_shares SET revoked_at = now() WHERE id = _share_id AND revoked_at IS NULL;
  PERFORM private.drive_log(d, auth.uid(), 'share_revoked', f, n);
END;
$$;

-- Plain substring search over everything the caller can see (RLS applies).
CREATE OR REPLACE FUNCTION public.drive_search(_query text, _drive_id uuid DEFAULT NULL)
RETURNS TABLE (kind text, id uuid, drive_id uuid, parent_id uuid, name text, size_bytes bigint, mime_type text, created_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  WITH q AS (SELECT lower(btrim(_query)) AS t)
  (SELECT 'folder', f.id, f.drive_id, f.parent_id, f.name, NULL::bigint, NULL::text, f.created_at
   FROM public.drive_folders f, q
   WHERE length(q.t) >= 2 AND f.deleted_at IS NULL AND (_drive_id IS NULL OR f.drive_id = _drive_id)
     AND position(q.t IN lower(f.name)) > 0
   ORDER BY f.name LIMIT 20)
  UNION ALL
  (SELECT 'file', f.id, f.drive_id, f.folder_id, f.name, f.size_bytes, f.mime_type, f.created_at
   FROM public.drive_files f, q
   WHERE length(q.t) >= 2 AND f.deleted_at IS NULL AND (_drive_id IS NULL OR f.drive_id = _drive_id)
     AND position(q.t IN lower(f.name)) > 0
   ORDER BY f.created_at DESC LIMIT 80)
$$;

-- ---------------------------------------------------------------------
-- Server RPCs (service role only). _user_id is the caller the Express
-- server has already authenticated; access is decided here, in one place.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.drive_server_start_upload(
  _user_id uuid, _id uuid, _drive_id uuid, _folder_id uuid, _name text, _size bigint, _mime text,
  _chunk_bytes integer, _telegram_file_id text, _random_id text, _wrapped_key text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF COALESCE(private.drive_role_for(_drive_id, _user_id), '') NOT IN ('editor', 'manager') THEN
    RAISE EXCEPTION 'You can''t upload to this drive' USING ERRCODE = '42501';
  END IF;
  PERFORM private.drive_assert_folder(_drive_id, _folder_id);
  INSERT INTO private.drive_uploads (id, user_id, drive_id, folder_id, name, size_bytes, mime_type, chunk_bytes, telegram_file_id, random_id, wrapped_key)
  VALUES (_id, _user_id, _drive_id, _folder_id, private.drive_clean_name(_name), _size, left(_mime, 255), _chunk_bytes, _telegram_file_id, _random_id, _wrapped_key);
END;
$$;

-- The caller's own upload, only while they can still edit the drive.
-- Skipped when 20261201000001_storage_in_drive has already replaced it, so re-running this file is safe.
DO $guard$ BEGIN IF to_regclass('private.stored_files') IS NULL THEN
CREATE OR REPLACE FUNCTION public.drive_server_get_upload(_user_id uuid, _id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT to_jsonb(u) FROM private.drive_uploads u
  WHERE u.id = _id AND u.user_id = _user_id
    AND private.drive_role_for(u.drive_id, _user_id) IN ('editor', 'manager')
$$;
END IF; END $guard$;

CREATE OR REPLACE FUNCTION public.drive_server_chunk_done(_id uuid, _chunk integer)
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE private.drive_uploads SET next_chunk = GREATEST(next_chunk, _chunk + 1), updated_at = now()
  WHERE id = _id AND _chunk <= next_chunk RETURNING next_chunk
$$;

CREATE OR REPLACE FUNCTION public.drive_server_upload_sent(_id uuid, _message_id bigint)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE private.drive_uploads SET message_id = _message_id, updated_at = now() WHERE id = _id AND message_id IS NULL
$$;

-- Safe to call again: returns the same file id.
-- Skipped when 20261201000001_storage_in_drive has already replaced it, so re-running this file is safe.
DO $guard$ BEGIN IF to_regclass('private.stored_files') IS NULL THEN
CREATE OR REPLACE FUNCTION public.drive_server_finish_upload(_user_id uuid, _id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE u private.drive_uploads; target uuid; new_id uuid;
BEGIN
  SELECT * INTO u FROM private.drive_uploads WHERE id = _id AND user_id = _user_id FOR UPDATE;
  IF u.id IS NULL THEN RAISE EXCEPTION 'Upload not found' USING ERRCODE = 'P0002'; END IF;
  IF u.file_id IS NOT NULL THEN RETURN u.file_id; END IF;
  IF COALESCE(private.drive_role_for(u.drive_id, _user_id), '') NOT IN ('editor', 'manager') THEN
    RAISE EXCEPTION 'You can''t upload to this drive' USING ERRCODE = '42501';
  END IF;
  IF u.message_id IS NULL THEN RAISE EXCEPTION 'Upload is not complete' USING ERRCODE = '22023'; END IF;
  -- The folder may have been trashed during a long upload: keep the file, at the top level.
  SELECT f.id INTO target FROM public.drive_folders f
   WHERE f.id = u.folder_id AND f.drive_id = u.drive_id AND f.deleted_at IS NULL FOR SHARE;
  INSERT INTO public.drive_files (drive_id, folder_id, name, size_bytes, mime_type, uploaded_by)
  VALUES (u.drive_id, target, u.name, u.size_bytes, u.mime_type, _user_id) RETURNING id INTO new_id;
  INSERT INTO private.drive_file_locations (file_id, peer, message_id, wrapped_key)
  VALUES (new_id, 'channel', u.message_id, u.wrapped_key);
  UPDATE private.drive_uploads SET file_id = new_id, updated_at = now() WHERE id = _id;
  PERFORM private.drive_log(u.drive_id, _user_id, 'uploaded', new_id, u.name);
  RETURN new_id;
END;
$$;
END IF; END $guard$;

-- Everything needed to stream a file, or NULL when this person can't read it.
CREATE OR REPLACE FUNCTION public.drive_server_open_file(_user_id uuid, _file_id uuid, _log boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE result jsonb; d uuid; n text;
BEGIN
  SELECT f.drive_id, f.name, jsonb_build_object(
      'id', f.id, 'name', f.name, 'size_bytes', f.size_bytes, 'mime_type', f.mime_type,
      'peer', l.peer, 'message_id', l.message_id, 'wrapped_key', l.wrapped_key)
    INTO d, n, result
  FROM public.drive_files f JOIN private.drive_file_locations l ON l.file_id = f.id
  WHERE f.id = _file_id AND f.deleted_at IS NULL
    AND private.drive_role_for(f.drive_id, _user_id) IS NOT NULL;
  IF result IS NOT NULL AND _log THEN
    PERFORM private.drive_log(d, _user_id, 'downloaded', _file_id, n);
  END IF;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_server_open_share(_token_hash text, _count boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE result jsonb; s_id uuid; d uuid; f uuid; n text;
BEGIN
  SELECT s.id, x.drive_id, x.id, x.name, jsonb_build_object(
      'id', x.id, 'name', x.name, 'size_bytes', x.size_bytes, 'mime_type', x.mime_type,
      'peer', l.peer, 'message_id', l.message_id, 'wrapped_key', l.wrapped_key, 'expires_at', s.expires_at)
    INTO s_id, d, f, n, result
  FROM public.drive_shares s
  JOIN public.drive_files x ON x.id = s.file_id AND x.deleted_at IS NULL
  JOIN private.drive_file_locations l ON l.file_id = x.id
  WHERE s.token_hash = _token_hash AND s.revoked_at IS NULL
    AND (s.expires_at IS NULL OR s.expires_at > now());
  IF result IS NOT NULL AND _count THEN
    UPDATE public.drive_shares SET download_count = download_count + 1 WHERE id = s_id;
    PERFORM private.drive_log(d, NULL, 'share_downloaded', f, n);
  END IF;
  RETURN result;
END;
$$;

-- Files whose trash period is over. The server deletes the Telegram message
-- first, then calls drive_server_purge_file.
CREATE OR REPLACE FUNCTION public.drive_server_purge_list(_days integer, _limit integer DEFAULT 100)
RETURNS TABLE (file_id uuid, peer text, message_id bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT f.id, l.peer, l.message_id
  FROM public.drive_files f JOIN private.drive_file_locations l ON l.file_id = f.id
  WHERE f.deleted_at < now() - make_interval(days => GREATEST(_days, 1))
  ORDER BY f.deleted_at LIMIT LEAST(GREATEST(_limit, 1), 500)
$$;

-- Claims the file for purging (it can no longer be restored) and says whether it is still due.
CREATE OR REPLACE FUNCTION public.drive_server_purge_claim(_file_id uuid, _days integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.drive_files SET trash_id = NULL
   WHERE id = _file_id AND deleted_at < now() - make_interval(days => GREATEST(_days, 1));
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_server_purge_file(_file_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d uuid; n text;
BEGIN
  SELECT drive_id, name INTO d, n FROM public.drive_files
   WHERE id = _file_id AND deleted_at IS NOT NULL AND trash_id IS NULL FOR UPDATE;
  IF d IS NULL THEN RETURN; END IF;
  DELETE FROM private.drive_file_locations WHERE file_id = _file_id;
  DELETE FROM public.drive_files WHERE id = _file_id;
  PERFORM private.drive_log(d, NULL, 'purged', _file_id, n);
END;
$$;

-- Empty trashed folders (deepest first) and abandoned uploads.
CREATE OR REPLACE FUNCTION public.drive_server_cleanup(_days integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  LOOP
    DELETE FROM public.drive_folders f
     WHERE f.deleted_at < now() - make_interval(days => GREATEST(_days, 1))
       AND NOT EXISTS (SELECT 1 FROM public.drive_folders c WHERE c.parent_id = f.id)
       AND NOT EXISTS (SELECT 1 FROM public.drive_files x WHERE x.folder_id = f.id);
    EXIT WHEN NOT FOUND;
  END LOOP;
  DELETE FROM private.drive_uploads
   WHERE (file_id IS NOT NULL AND updated_at < now() - interval '1 day')
      OR (message_id IS NULL AND updated_at < now() - interval '2 days');
END;
$$;

-- Import from the old TelegramDrive. Keeps original ids, so it can be repeated.
CREATE OR REPLACE FUNCTION public.drive_server_import_file(
  _id uuid, _drive_id uuid, _folder_id uuid, _name text, _size bigint, _mime text,
  _uploaded_by uuid, _uploaded_by_name text, _created_at timestamptz, _message_id bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.drive_files WHERE id = _id) THEN RETURN false; END IF;
  INSERT INTO public.drive_files (id, drive_id, folder_id, name, size_bytes, mime_type, uploaded_by, uploaded_by_name, created_at, updated_at)
  VALUES (_id, _drive_id, _folder_id, private.drive_clean_name(_name), _size, left(_mime, 255), _uploaded_by, _uploaded_by_name, _created_at, _created_at);
  INSERT INTO private.drive_file_locations (file_id, peer, message_id, wrapped_key)
  VALUES (_id, 'self', _message_id, NULL);
  RETURN true;
END;
$$;

-- ---------------------------------------------------------------------
-- Execute privileges
-- ---------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig, n.nspname, p.proname
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.prokind = 'f' AND (
      (n.nspname = 'private' AND p.proname LIKE 'drive\_%')
      OR (n.nspname = 'public' AND (
        p.proname LIKE 'drive\_%' OR p.proname LIKE 'can\_%\_drive' OR p.proname IN (
          'can_edit_drive_file', 'get_my_drives', 'guard_drive_write', 'add_drive_creator',
          'guard_drive_member_write', 'guard_drive_note_update', 'guard_drive_note_insert'))))
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.nspname = 'private' THEN
      CONTINUE;
    ELSIF f.proname LIKE 'drive\_server\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    ELSIF f.proname NOT LIKE 'guard\_%' AND f.proname <> 'add_drive_creator' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', f.sig);
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- The company drive: everyone can view, admins choose who can edit.
-- ---------------------------------------------------------------------
INSERT INTO public.drives (name, description, is_company, default_role)
SELECT 'Company drive', 'Files for everyone at the company', true, 'viewer'
WHERE NOT EXISTS (SELECT 1 FROM public.drives WHERE is_company);


-- ===================================================================
-- 20261201000001_storage_in_drive.sql
-- ===================================================================
-- Every file uploaded anywhere in Flow goes to the shared drive's Telegram
-- storage instead of Supabase Storage: chat, project tasks, the old work
-- module, profile photos and FlowPay company logos.
--
-- These files are NOT drive items. Nobody browses them in Drive: who can read
-- one is decided by where it was posted (channel, project, ...), so private
-- channels and DMs stay private, admins included.
--
-- The tables that already point at files keep doing so. A path that ends in
-- "/drive/<id>" is a file stored here; any other path is an older file still
-- in Supabase Storage.

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS private.stored_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('chat', 'task', 'work_chat', 'work_task', 'avatar', 'logo')),
  -- channel, project, work room, work task, or (avatar, logo) the uploader
  scope_id uuid NOT NULL,
  owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  name text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  mime_type text,
  message_id bigint NOT NULL UNIQUE,
  wrapped_key text NOT NULL,
  -- The row that uses the file. Until then it is an abandoned upload.
  link_id uuid,
  linked_at timestamptz,
  deleted_at timestamptz,
  -- "bucket/path" of the Supabase original, for files moved by drive:move-storage.
  source text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_stored_files_link ON private.stored_files (link_id);
CREATE INDEX IF NOT EXISTS idx_stored_files_purge ON private.stored_files (created_at) WHERE deleted_at IS NOT NULL OR linked_at IS NULL;
ALTER TABLE private.stored_files ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.stored_files FROM PUBLIC, anon, authenticated;

ALTER TABLE private.drive_uploads ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'drive';
ALTER TABLE private.drive_uploads ADD COLUMN IF NOT EXISTS scope_id uuid;
ALTER TABLE private.drive_uploads ALTER COLUMN drive_id DROP NOT NULL;
ALTER TABLE private.drive_uploads DROP CONSTRAINT IF EXISTS drive_uploads_target;
ALTER TABLE private.drive_uploads ADD CONSTRAINT drive_uploads_target CHECK (
  (kind = 'drive' AND drive_id IS NOT NULL AND scope_id IS NULL)
  OR (kind <> 'drive' AND drive_id IS NULL AND scope_id IS NOT NULL)
);

-- ---------------------------------------------------------------------
-- Access: the same rules the old storage buckets had, with the user given
-- explicitly because the Express server calls these.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.drive_user_active(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = _user_id AND p.status = 'active')
$$;

CREATE OR REPLACE FUNCTION private.drive_work_member(_team_id uuid, _user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.has_role(_user_id, 'admin')
    OR EXISTS (SELECT 1 FROM public.work_team_members m WHERE m.team_id = _team_id AND m.user_id = _user_id)
$$;

CREATE OR REPLACE FUNCTION private.drive_can_attach(_kind text, _scope_id uuid, _user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(private.drive_user_active(_user_id) AND CASE _kind
    WHEN 'chat' THEN public.can_post_in_channel(_scope_id, _user_id)
    WHEN 'task' THEN EXISTS (SELECT 1 FROM public.projects p WHERE p.id = _scope_id) AND (
      public.has_role(_user_id, 'admin')
      OR EXISTS (SELECT 1 FROM public.project_members m
                 WHERE m.project_id = _scope_id AND m.user_id = _user_id AND m.role IN ('lead', 'member')))
    WHEN 'work_chat' THEN EXISTS (SELECT 1 FROM public.work_chat_rooms r
      WHERE r.id = _scope_id AND private.drive_work_member(r.team_id, _user_id))
    WHEN 'work_task' THEN EXISTS (SELECT 1 FROM public.work_tasks_v2 t JOIN public.work_projects p ON p.id = t.project_id
      WHERE t.id = _scope_id AND private.drive_work_member(p.team_id, _user_id))
    WHEN 'avatar' THEN _scope_id = _user_id
    WHEN 'logo' THEN _scope_id = _user_id AND public.has_role(_user_id, 'admin')
    ELSE false END, false)
$$;

CREATE OR REPLACE FUNCTION private.drive_can_read_stored(_file private.stored_files, _user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    private.drive_user_active(_user_id)
    AND (_file).deleted_at IS NULL
    AND ((_file).linked_at IS NOT NULL OR (_file).owner_id = _user_id)
    AND CASE (_file).kind
      WHEN 'chat' THEN public.can_read_channel((_file).scope_id, _user_id)
      WHEN 'task' THEN public.has_role(_user_id, 'admin')
        OR EXISTS (SELECT 1 FROM public.project_members m WHERE m.project_id = (_file).scope_id AND m.user_id = _user_id)
      -- As decided in the RBAC audit: old work files are for the uploader and admins.
      WHEN 'work_chat' THEN (_file).owner_id = _user_id OR public.has_role(_user_id, 'admin')
      WHEN 'work_task' THEN (_file).owner_id = _user_id OR public.has_role(_user_id, 'admin')
      ELSE true END, false)
$$;

-- Largest file per kind. Same limits as the old buckets.
CREATE OR REPLACE FUNCTION private.drive_attachment_limit(_kind text)
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE _kind WHEN 'chat' THEN 26214400 WHEN 'task' THEN 26214400
    WHEN 'work_chat' THEN 10485760 WHEN 'work_task' THEN 10485760 ELSE 5242880 END::bigint
$$;

-- ---------------------------------------------------------------------
-- Uploads: the drive's functions, now for attachments too
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.drive_server_start_attachment(
  _user_id uuid, _id uuid, _kind text, _scope_id uuid, _name text, _size bigint, _mime text,
  _chunk_bytes integer, _telegram_file_id text, _random_id text, _wrapped_key text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE m text := lower(btrim(split_part(COALESCE(_mime, ''), ';', 1)));
BEGIN
  IF NOT private.drive_can_attach(_kind, _scope_id, _user_id) THEN
    RAISE EXCEPTION 'You can''t attach files here' USING ERRCODE = '42501';
  END IF;
  IF _size > private.drive_attachment_limit(_kind) THEN
    RAISE EXCEPTION 'Files here can be at most % MB', private.drive_attachment_limit(_kind) / 1048576 USING ERRCODE = '22023';
  END IF;
  IF (_kind = 'avatar' AND m NOT IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif'))
    OR (_kind = 'logo' AND m NOT IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml')) THEN
    RAISE EXCEPTION 'Choose a PNG, JPEG, WebP or GIF image' USING ERRCODE = '22023';
  END IF;
  INSERT INTO private.drive_uploads (id, user_id, kind, scope_id, name, size_bytes, mime_type, chunk_bytes, telegram_file_id, random_id, wrapped_key)
  VALUES (_id, _user_id, _kind, _scope_id, private.drive_clean_name(_name), _size, left(_mime, 255), _chunk_bytes, _telegram_file_id, _random_id, _wrapped_key);
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_server_get_upload(_user_id uuid, _id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT to_jsonb(u) FROM private.drive_uploads u
  WHERE u.id = _id AND u.user_id = _user_id
    AND CASE WHEN u.kind = 'drive' THEN private.drive_role_for(u.drive_id, _user_id) IN ('editor', 'manager')
             ELSE private.drive_can_attach(u.kind, u.scope_id, _user_id) END
$$;

CREATE OR REPLACE FUNCTION public.drive_server_finish_upload(_user_id uuid, _id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE u private.drive_uploads; target uuid; new_id uuid;
BEGIN
  SELECT * INTO u FROM private.drive_uploads WHERE id = _id AND user_id = _user_id FOR UPDATE;
  IF u.id IS NULL THEN RAISE EXCEPTION 'Upload not found' USING ERRCODE = 'P0002'; END IF;
  IF u.file_id IS NOT NULL THEN RETURN u.file_id; END IF;
  IF u.message_id IS NULL THEN RAISE EXCEPTION 'Upload is not complete' USING ERRCODE = '22023'; END IF;

  IF u.kind <> 'drive' THEN
    IF NOT private.drive_can_attach(u.kind, u.scope_id, _user_id) THEN
      RAISE EXCEPTION 'You can''t attach files here' USING ERRCODE = '42501';
    END IF;
    INSERT INTO private.stored_files (kind, scope_id, owner_id, name, size_bytes, mime_type, message_id, wrapped_key)
    VALUES (u.kind, u.scope_id, _user_id, u.name, u.size_bytes, u.mime_type, u.message_id, u.wrapped_key) RETURNING id INTO new_id;
    UPDATE private.drive_uploads SET file_id = new_id, updated_at = now() WHERE id = _id;
    RETURN new_id;
  END IF;

  IF COALESCE(private.drive_role_for(u.drive_id, _user_id), '') NOT IN ('editor', 'manager') THEN
    RAISE EXCEPTION 'You can''t upload to this drive' USING ERRCODE = '42501';
  END IF;
  -- The folder may have been trashed during a long upload: keep the file, at the top level.
  SELECT f.id INTO target FROM public.drive_folders f
   WHERE f.id = u.folder_id AND f.drive_id = u.drive_id AND f.deleted_at IS NULL FOR SHARE;
  INSERT INTO public.drive_files (drive_id, folder_id, name, size_bytes, mime_type, uploaded_by)
  VALUES (u.drive_id, target, u.name, u.size_bytes, u.mime_type, _user_id) RETURNING id INTO new_id;
  INSERT INTO private.drive_file_locations (file_id, peer, message_id, wrapped_key)
  VALUES (new_id, 'channel', u.message_id, u.wrapped_key);
  UPDATE private.drive_uploads SET file_id = new_id, updated_at = now() WHERE id = _id;
  PERFORM private.drive_log(u.drive_id, _user_id, 'uploaded', new_id, u.name);
  RETURN new_id;
END;
$$;

-- ---------------------------------------------------------------------
-- Reading
-- ---------------------------------------------------------------------
-- Which of these files may this person open (for a whole page of messages at once).
CREATE OR REPLACE FUNCTION public.drive_server_list_attachments(_user_id uuid, _ids uuid[])
RETURNS TABLE (id uuid, name text, mime_type text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT f.id, f.name, f.mime_type FROM private.stored_files f
  WHERE f.id = ANY (_ids[1:200]) AND private.drive_can_read_stored(f, _user_id)
$$;

CREATE OR REPLACE FUNCTION public.drive_server_open_attachment(_user_id uuid, _id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('id', f.id, 'name', f.name, 'size_bytes', f.size_bytes, 'mime_type', f.mime_type,
    'peer', 'channel', 'message_id', f.message_id, 'wrapped_key', f.wrapped_key)
  FROM private.stored_files f WHERE f.id = _id AND private.drive_can_read_stored(f, _user_id)
$$;

-- Profile photos and company logos are public images, as they were before.
CREATE OR REPLACE FUNCTION public.drive_server_open_public(_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object('id', f.id, 'name', f.name, 'size_bytes', f.size_bytes, 'mime_type', f.mime_type,
    'peer', 'channel', 'message_id', f.message_id, 'wrapped_key', f.wrapped_key)
  FROM private.stored_files f WHERE f.id = _id AND f.kind IN ('avatar', 'logo') AND f.deleted_at IS NULL
$$;

-- ---------------------------------------------------------------------
-- Linking files to the rows that use them, and letting go of them again
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.drive_path_file(_path text)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT substring(_path FROM '/drive/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$')::uuid
$$;
CREATE OR REPLACE FUNCTION private.drive_url_file(_url text)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT substring(_url FROM '/api/drive/public/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$')::uuid
$$;

-- A file can be used once, by its uploader, in the place it was uploaded for.
CREATE OR REPLACE FUNCTION private.drive_link_file(_file_id uuid, _kind text, _scope_id uuid, _owner uuid, _link_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE private.stored_files SET link_id = _link_id, linked_at = COALESCE(linked_at, now())
   WHERE id = _file_id AND kind = _kind AND scope_id = _scope_id AND deleted_at IS NULL
     AND (link_id IS NULL OR link_id = _link_id)
     AND (owner_id = _owner OR auth.uid() IS NULL);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The attached file is not available here' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.drive_release_link(_link_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE private.stored_files SET deleted_at = now() WHERE link_id = _link_id AND deleted_at IS NULL
$$;

CREATE OR REPLACE FUNCTION private.drive_link_attachment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r jsonb; f uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM private.drive_release_link(OLD.id);
    RETURN NULL;
  END IF;
  r := to_jsonb(NEW);
  f := private.drive_path_file(COALESCE(r ->> 'storage_path', r ->> 'path'));
  IF f IS NOT NULL THEN
    CASE TG_TABLE_NAME
      WHEN 'message_attachments' THEN
        PERFORM private.drive_link_file(f, 'chat', (r ->> 'channel_id')::uuid, (r ->> 'uploader_id')::uuid, NEW.id);
      WHEN 'task_attachments' THEN
        PERFORM private.drive_link_file(f, 'task', (r ->> 'project_id')::uuid, (r ->> 'uploader_id')::uuid, NEW.id);
      WHEN 'work_task_attachments' THEN
        PERFORM private.drive_link_file(f, 'work_task', (r ->> 'task_id')::uuid, (r ->> 'user_id')::uuid, NEW.id);
    END CASE;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS drive_link_attachment ON public.message_attachments;
CREATE TRIGGER drive_link_attachment AFTER INSERT OR UPDATE OF storage_path OR DELETE ON public.message_attachments
  FOR EACH ROW EXECUTE FUNCTION private.drive_link_attachment();
DROP TRIGGER IF EXISTS drive_link_attachment ON public.task_attachments;
CREATE TRIGGER drive_link_attachment AFTER INSERT OR UPDATE OF storage_path OR DELETE ON public.task_attachments
  FOR EACH ROW EXECUTE FUNCTION private.drive_link_attachment();
DROP TRIGGER IF EXISTS drive_link_attachment ON public.work_task_attachments;
CREATE TRIGGER drive_link_attachment AFTER INSERT OR UPDATE OF path OR DELETE ON public.work_task_attachments
  FOR EACH ROW EXECUTE FUNCTION private.drive_link_attachment();

-- The old work chat keeps its attachments inside the message.
CREATE OR REPLACE FUNCTION private.drive_link_work_chat()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE item jsonb; f uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM private.drive_release_link(OLD.id);
    RETURN NULL;
  END IF;
  IF jsonb_typeof(NEW.attachments) = 'array' THEN
    FOR item IN SELECT * FROM jsonb_array_elements(NEW.attachments) LOOP
      f := private.drive_path_file(item ->> 'path');
      IF f IS NOT NULL THEN
        PERFORM private.drive_link_file(f, 'work_chat', NEW.room_id, NEW.user_id, NEW.id);
      END IF;
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS drive_link_work_chat ON public.work_chat_messages;
CREATE TRIGGER drive_link_work_chat AFTER INSERT OR UPDATE OF attachments OR DELETE ON public.work_chat_messages
  FOR EACH ROW EXECUTE FUNCTION private.drive_link_work_chat();

-- Deleting a chat message (a soft delete) deletes its files.
CREATE OR REPLACE FUNCTION private.drive_release_message()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM private.drive_release_link(a.id) FROM public.message_attachments a WHERE a.message_id = NEW.id;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS drive_release_message ON public.messages;
CREATE TRIGGER drive_release_message AFTER UPDATE OF deleted_at ON public.messages
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL)
  EXECUTE FUNCTION private.drive_release_message();

-- Profile photos: the new one is in use, the previous one is not. A photo only
-- counts as used by the person it was uploaded for.
CREATE OR REPLACE FUNCTION private.drive_link_avatar()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.avatar_url IS NOT DISTINCT FROM OLD.avatar_url THEN RETURN NULL; END IF;
  UPDATE private.stored_files SET link_id = NEW.id, linked_at = COALESCE(linked_at, now())
   WHERE id = private.drive_url_file(NEW.avatar_url) AND kind = 'avatar' AND scope_id = NEW.id AND deleted_at IS NULL;
  UPDATE private.stored_files SET deleted_at = now()
   WHERE id = private.drive_url_file(OLD.avatar_url) AND kind = 'avatar' AND scope_id = OLD.id AND deleted_at IS NULL;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS drive_link_avatar ON public.profiles;
CREATE TRIGGER drive_link_avatar AFTER UPDATE OF avatar_url ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION private.drive_link_avatar();

-- Logos are never released: sent invoices keep showing the logo they had.
CREATE OR REPLACE FUNCTION private.drive_link_logo()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE private.stored_files SET link_id = COALESCE(link_id, NEW.id), linked_at = COALESCE(linked_at, now())
   WHERE id = private.drive_url_file(NEW.logo_url) AND kind = 'logo' AND deleted_at IS NULL;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS drive_link_logo ON public.managepay_companies;
CREATE TRIGGER drive_link_logo AFTER INSERT OR UPDATE OF logo_url ON public.managepay_companies
  FOR EACH ROW EXECUTE FUNCTION private.drive_link_logo();

-- ---------------------------------------------------------------------
-- Purging: files let go of, abandoned uploads, and messages whose upload
-- was never finished. Telegram first, then the row (see purge.js).
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.drive_server_stored_purge_list(_limit integer DEFAULT 100)
RETURNS TABLE (source text, id uuid, message_id bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  (SELECT 'stored', f.id, f.message_id FROM private.stored_files f
   WHERE f.deleted_at IS NOT NULL OR (f.linked_at IS NULL AND f.created_at < now() - interval '2 days')
   ORDER BY f.created_at LIMIT LEAST(GREATEST(_limit, 1), 500))
  UNION ALL
  (SELECT 'upload', u.id, u.message_id FROM private.drive_uploads u
   WHERE u.message_id IS NOT NULL AND u.file_id IS NULL AND u.updated_at < now() - interval '2 days'
   ORDER BY u.updated_at LIMIT LEAST(GREATEST(_limit, 1), 500))
$$;

-- After this the file can no longer be linked, so it is safe to delete.
CREATE OR REPLACE FUNCTION public.drive_server_stored_purge_claim(_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE private.stored_files SET deleted_at = COALESCE(deleted_at, now())
   WHERE id = _id AND (deleted_at IS NOT NULL OR (linked_at IS NULL AND created_at < now() - interval '2 days'));
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.drive_server_stored_purge(_source text, _id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF _source = 'stored' THEN
    DELETE FROM private.stored_files WHERE id = _id AND deleted_at IS NOT NULL;
  ELSE
    DELETE FROM private.drive_uploads WHERE id = _id AND file_id IS NULL AND updated_at < now() - interval '2 days';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------
-- Moving existing files out of Supabase Storage (scripts/drive-move-storage.mjs)
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.drive_server_import_stored(
  _kind text, _scope_id uuid, _owner uuid, _name text, _size bigint, _mime text,
  _message_id bigint, _wrapped_key text, _source text)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO private.stored_files (kind, scope_id, owner_id, name, size_bytes, mime_type, message_id, wrapped_key, source)
  VALUES (_kind, _scope_id, _owner, private.drive_clean_name(_name), _size, left(_mime, 255), _message_id, _wrapped_key, _source)
  RETURNING id
$$;

-- Moved files whose Supabase original still exists.
CREATE OR REPLACE FUNCTION public.drive_server_moved_list()
RETURNS TABLE (id uuid, source text, message_id bigint, wrapped_key text, size_bytes bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT f.id, f.source, f.message_id, f.wrapped_key, f.size_bytes FROM private.stored_files f
  WHERE f.source IS NOT NULL AND f.linked_at IS NOT NULL AND f.deleted_at IS NULL ORDER BY f.created_at
$$;

CREATE OR REPLACE FUNCTION public.drive_server_moved_done(_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE private.stored_files SET source = NULL WHERE id = _id
$$;

-- ---------------------------------------------------------------------
-- Execute privileges
-- ---------------------------------------------------------------------
DO $$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig, n.nspname
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.prokind = 'f' AND (
      (n.nspname = 'private' AND p.proname LIKE 'drive\_%')
      OR (n.nspname = 'public' AND p.proname LIKE 'drive\_server\_%'))
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.nspname = 'public' THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig); END IF;
  END LOOP;
END $$;


-- Remember what was applied, so the Supabase CLI doesn't apply it again.
DO $flow_hist$ BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    INSERT INTO supabase_migrations.schema_migrations (version)
    SELECT unnest(ARRAY['20261126000002', '20261127000001', '20261127000002', '20261130000001', '20261130000002', '20261130000005', '20261130235900', '20261201000001']) ON CONFLICT DO NOTHING;
  END IF;
END $flow_hist$;

COMMIT;

SELECT name, CASE WHEN ok THEN 'applied' ELSE 'MISSING' END AS status FROM (VALUES
  ('scheduled messages', to_regclass('public.scheduled_chat_messages') IS NOT NULL),
  ('channel tabs', to_regclass('public.channel_tabs') IS NOT NULL),
  ('huddle invites', to_regclass('public.chat_huddle_announcements') IS NOT NULL),
  ('admin-only org edits', EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Team leads can view office access control')),
  ('admin-only schedules', EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Team leads can view office duty schedules')),
  ('upload cleanup', EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'chat_files_delete_own_unattached')),
  ('shared drive', to_regclass('public.drives') IS NOT NULL),
  ('storage in drive', to_regclass('private.stored_files') IS NOT NULL)
) t(name, ok);
