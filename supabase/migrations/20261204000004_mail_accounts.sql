-- Mail: each person's own mailboxes (IMAP/SMTP), used through the Node server.
--
-- mail_accounts holds the settings. The owner may read their own rows; nobody
-- writes them from the browser, because the Node server first tests the
-- connection and checks the server address (a row written directly could point
-- the server at an internal address).
--
-- mail_account_secrets holds the password, sealed with MAIL_ENCRYPTION_KEY,
-- which only the Node server has. No browser role can read or write it.

CREATE TABLE IF NOT EXISTS public.mail_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('hostinger', 'godaddy', 'gmail', 'other')),
  label text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 60),
  email text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254 AND position('@' IN email) > 1),
  display_name text NOT NULL DEFAULT '' CHECK (char_length(display_name) <= 120),
  username text NOT NULL CHECK (char_length(username) BETWEEN 1 AND 254),
  imap_host text NOT NULL CHECK (char_length(imap_host) BETWEEN 1 AND 253),
  imap_port integer NOT NULL CHECK (imap_port BETWEEN 1 AND 65535),
  imap_security text NOT NULL CHECK (imap_security IN ('tls', 'starttls', 'none')),
  smtp_host text NOT NULL CHECK (char_length(smtp_host) BETWEEN 1 AND 253),
  smtp_port integer NOT NULL CHECK (smtp_port BETWEEN 1 AND 65535),
  smtp_security text NOT NULL CHECK (smtp_security IN ('tls', 'starttls', 'none')),
  auth_type text NOT NULL DEFAULT 'password' CHECK (auth_type IN ('password', 'oauth')),
  save_sent boolean NOT NULL DEFAULT true,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, email)
);

CREATE INDEX IF NOT EXISTS mail_accounts_user_idx ON public.mail_accounts (user_id, position, created_at);

CREATE TABLE IF NOT EXISTS public.mail_account_secrets (
  account_id uuid PRIMARY KEY REFERENCES public.mail_accounts(id) ON DELETE CASCADE,
  sealed text NOT NULL CHECK (sealed LIKE 'v1:%'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mail_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_account_secrets ENABLE ROW LEVEL SECURITY;

-- Owners read their own settings. No insert, update or delete policy: the
-- server does those with the service role after its own checks.
DROP POLICY IF EXISTS "mail_accounts_owner_read" ON public.mail_accounts;
CREATE POLICY "mail_accounts_owner_read" ON public.mail_accounts
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

REVOKE ALL ON public.mail_accounts FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.mail_accounts FROM authenticated;
GRANT SELECT ON public.mail_accounts TO authenticated;

-- Secrets: no policy at all, and no grants, for anon and authenticated.
REVOKE ALL ON public.mail_account_secrets FROM anon, authenticated;

GRANT ALL ON public.mail_accounts, public.mail_account_secrets TO service_role;

CREATE OR REPLACE FUNCTION public.mail_accounts_touch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mail_accounts_touch ON public.mail_accounts;
CREATE TRIGGER mail_accounts_touch
  BEFORE UPDATE ON public.mail_accounts
  FOR EACH ROW EXECUTE FUNCTION public.mail_accounts_touch();

COMMENT ON TABLE public.mail_accounts IS 'Mailboxes a Flow user connected in Mail. Written only by the Node server.';
COMMENT ON TABLE public.mail_account_secrets IS 'Mailbox passwords sealed with MAIL_ENCRYPTION_KEY. Service role only.';
