-- Mail productivity, the settings and per-message state Outlook carries with a
-- mailbox: signatures, templates, categories, contacts and groups, rules,
-- scheduled sending, snoozes, blocked senders, and per-message metadata.
--
-- Like mail_accounts, every table is written only by the Node server. Browser
-- roles get no grant at all; the server checks the account belongs to the
-- signed-in Flow user before writing anything.

CREATE TABLE IF NOT EXISTS public.mail_signatures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  html text NOT NULL DEFAULT '' CHECK (char_length(html) <= 20000),
  is_default boolean NOT NULL DEFAULT false,
  auto_new boolean NOT NULL DEFAULT true,
  auto_reply boolean NOT NULL DEFAULT true,
  auto_forward boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS mail_signatures_default_idx ON public.mail_signatures (user_id) WHERE is_default;

CREATE TABLE IF NOT EXISTS public.mail_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  subject text NOT NULL DEFAULT '' CHECK (char_length(subject) <= 900),
  html text NOT NULL DEFAULT '' CHECK (char_length(html) <= 20000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_templates_user_idx ON public.mail_templates (user_id, name);

CREATE TABLE IF NOT EXISTS public.mail_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 40),
  color text NOT NULL DEFAULT 'slate' CHECK (color IN ('slate', 'red', 'amber', 'green', 'blue', 'indigo', 'violet', 'rose', 'teal')),
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS mail_categories_name_idx ON public.mail_categories (user_id, name);

CREATE TABLE IF NOT EXISTS public.mail_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '' CHECK (char_length(name) <= 120),
  email text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254 AND position('@' IN email) > 1),
  company text NOT NULL DEFAULT '' CHECK (char_length(company) <= 120),
  title text NOT NULL DEFAULT '' CHECK (char_length(title) <= 120),
  phone text NOT NULL DEFAULT '' CHECK (char_length(phone) <= 60),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS mail_contacts_email_idx ON public.mail_contacts (user_id, email);

CREATE TABLE IF NOT EXISTS public.mail_contact_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS mail_contact_groups_name_idx ON public.mail_contact_groups (user_id, name);

CREATE TABLE IF NOT EXISTS public.mail_contact_group_members (
  group_id uuid NOT NULL REFERENCES public.mail_contact_groups(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.mail_contacts(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, contact_id)
);

CREATE TABLE IF NOT EXISTS public.mail_recent_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '' CHECK (char_length(name) <= 120),
  address text NOT NULL CHECK (char_length(address) BETWEEN 3 AND 254),
  last_used_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS mail_recent_recipients_address_idx ON public.mail_recent_recipients (user_id, address);

-- What a person marked on one message: a pin, categories, a follow-up date.
CREATE TABLE IF NOT EXISTS public.mail_message_meta (
  account_id uuid NOT NULL REFERENCES public.mail_accounts(id) ON DELETE CASCADE,
  folder text NOT NULL CHECK (char_length(folder) BETWEEN 1 AND 500),
  uid integer NOT NULL CHECK (uid >= 1),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  pinned boolean NOT NULL DEFAULT false,
  categories text[] NOT NULL DEFAULT '{}',
  follow_up_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, folder, uid)
);
CREATE INDEX IF NOT EXISTS mail_message_meta_user_idx ON public.mail_message_meta (user_id);

CREATE TABLE IF NOT EXISTS public.mail_snoozes (
  account_id uuid NOT NULL REFERENCES public.mail_accounts(id) ON DELETE CASCADE,
  folder text NOT NULL CHECK (char_length(folder) BETWEEN 1 AND 500),
  uid integer NOT NULL CHECK (uid >= 1),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  until timestamptz NOT NULL,
  PRIMARY KEY (account_id, folder, uid)
);

CREATE TABLE IF NOT EXISTS public.mail_blocked_senders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  address text NOT NULL CHECK (char_length(address) BETWEEN 3 AND 254),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS mail_blocked_senders_address_idx ON public.mail_blocked_senders (user_id, address);

CREATE TABLE IF NOT EXISTS public.mail_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id uuid REFERENCES public.mail_accounts(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  enabled boolean NOT NULL DEFAULT true,
  position integer NOT NULL DEFAULT 0,
  match_from text NOT NULL DEFAULT '' CHECK (char_length(match_from) <= 254),
  match_subject text NOT NULL DEFAULT '' CHECK (char_length(match_subject) <= 200),
  match_to text NOT NULL DEFAULT '' CHECK (char_length(match_to) <= 254),
  has_attachment boolean NOT NULL DEFAULT false,
  action_move_role text CHECK (action_move_role IN ('inbox', 'archive', 'spam', 'trash')),
  action_move_path text CHECK (char_length(action_move_path) <= 500),
  action_mark_read boolean NOT NULL DEFAULT false,
  action_star boolean NOT NULL DEFAULT false,
  action_category text CHECK (char_length(action_category) <= 40),
  action_delete boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_rules_user_idx ON public.mail_rules (user_id, position);

CREATE TABLE IF NOT EXISTS public.mail_scheduled (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES public.mail_accounts(id) ON DELETE CASCADE,
  send_at timestamptz NOT NULL,
  mail jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'cancelled')),
  error text CHECK (char_length(error) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS mail_scheduled_due_idx ON public.mail_scheduled (status, send_at);
CREATE INDEX IF NOT EXISTS mail_scheduled_user_idx ON public.mail_scheduled (user_id, send_at);

ALTER TABLE public.mail_signatures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_contact_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_contact_group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_recent_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_message_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_snoozes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_blocked_senders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_scheduled ENABLE ROW LEVEL SECURITY;

-- No browser role reads or writes any of these: they are served through
-- /api/mail with the user taken from a verified token.
REVOKE ALL ON public.mail_signatures, public.mail_templates, public.mail_categories,
  public.mail_contacts, public.mail_contact_groups, public.mail_contact_group_members,
  public.mail_recent_recipients, public.mail_message_meta, public.mail_snoozes,
  public.mail_blocked_senders, public.mail_rules, public.mail_scheduled FROM anon, authenticated;

GRANT ALL ON public.mail_signatures, public.mail_templates, public.mail_categories,
  public.mail_contacts, public.mail_contact_groups, public.mail_contact_group_members,
  public.mail_recent_recipients, public.mail_message_meta, public.mail_snoozes,
  public.mail_blocked_senders, public.mail_rules, public.mail_scheduled TO service_role;

CREATE OR REPLACE FUNCTION public.mail_settings_touch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mail_signatures_touch ON public.mail_signatures;
CREATE TRIGGER mail_signatures_touch BEFORE UPDATE ON public.mail_signatures
  FOR EACH ROW EXECUTE FUNCTION public.mail_settings_touch();
DROP TRIGGER IF EXISTS mail_templates_touch ON public.mail_templates;
CREATE TRIGGER mail_templates_touch BEFORE UPDATE ON public.mail_templates
  FOR EACH ROW EXECUTE FUNCTION public.mail_settings_touch();
DROP TRIGGER IF EXISTS mail_contacts_touch ON public.mail_contacts;
CREATE TRIGGER mail_contacts_touch BEFORE UPDATE ON public.mail_contacts
  FOR EACH ROW EXECUTE FUNCTION public.mail_settings_touch();
DROP TRIGGER IF EXISTS mail_rules_touch ON public.mail_rules;
CREATE TRIGGER mail_rules_touch BEFORE UPDATE ON public.mail_rules
  FOR EACH ROW EXECUTE FUNCTION public.mail_settings_touch();
DROP TRIGGER IF EXISTS mail_message_meta_touch ON public.mail_message_meta;
CREATE TRIGGER mail_message_meta_touch BEFORE UPDATE ON public.mail_message_meta
  FOR EACH ROW EXECUTE FUNCTION public.mail_settings_touch();

COMMENT ON TABLE public.mail_signatures IS 'Signatures a Flow user writes in Mail. Written only by the Node server.';
COMMENT ON TABLE public.mail_message_meta IS 'Pins, categories and follow-up dates for one message, per Flow user.';
COMMENT ON TABLE public.mail_scheduled IS 'Mail waiting to be sent at a later time. Sent by the Node server.';
