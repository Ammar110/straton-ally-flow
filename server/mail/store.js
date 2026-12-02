import { createHash } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { MailError } from './errors.js';

// Database access with the service role. Every query is scoped to the user id
// taken from a verified access token, so one person can never reach another's
// account, whatever id they send.

const TOKEN_CACHE_MS = 30_000;
export const MAX_ACCOUNTS = 10;

/** The columns the browser may see. Never the sealed password. */
export const PUBLIC_COLUMNS = 'id, provider, label, email, display_name, username, imap_host, imap_port, imap_security, smtp_host, smtp_port, smtp_security, auth_type, save_sent, position, created_at, updated_at';

export function createMailStore({ supabaseUrl, serviceRoleKey }) {
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const tokens = new Map();

  const fail = (what, error) => {
    if (error?.code === '23505') return new MailError(409, 'duplicate', 'This mailbox is already connected.');
    return new Error(`${what} failed: ${error?.code ?? ''} ${error?.message ?? ''}`.trim());
  };

  return {
    /** The id of the signed-in, active Flow user for an access token, or null. */
    async userId(token) {
      const key = createHash('sha256').update(token).digest('hex');
      const now = Date.now();
      const cached = tokens.get(key);
      if (cached && cached.until > now) return cached.id;
      const { data, error } = await admin.auth.getUser(token);
      if (error || !data.user) return null;
      const { data: profile } = await admin.from('profiles').select('status').eq('id', data.user.id).maybeSingle();
      const id = profile && profile.status !== 'active' ? null : data.user.id;
      if (tokens.size > 1000) for (const [k, v] of tokens) if (v.until <= now) tokens.delete(k);
      tokens.set(key, { id, until: now + TOKEN_CACHE_MS });
      return id;
    },

    async list(userId) {
      const { data, error } = await admin.from('mail_accounts').select(PUBLIC_COLUMNS)
        .eq('user_id', userId).order('position').order('created_at');
      if (error) throw fail('Listing mail accounts', error);
      return data ?? [];
    },

    /** The account with its sealed password, or a 404 when it isn't this user's. */
    async get(userId, accountId) {
      const { data, error } = await admin.from('mail_accounts')
        .select(`${PUBLIC_COLUMNS}, user_id, mail_account_secrets(sealed)`)
        .eq('id', accountId).eq('user_id', userId).maybeSingle();
      if (error) throw fail('Reading a mail account', error);
      if (!data) throw new MailError(404, 'not_found', 'This mail account was not found.');
      const secret = Array.isArray(data.mail_account_secrets) ? data.mail_account_secrets[0] : data.mail_account_secrets;
      const { mail_account_secrets: _omit, ...account } = data;
      return { account, sealed: secret?.sealed ?? null };
    },

    async count(userId) {
      const { count, error } = await admin.from('mail_accounts').select('id', { count: 'exact', head: true }).eq('user_id', userId);
      if (error) throw fail('Counting mail accounts', error);
      return count ?? 0;
    },

    async insert(row, sealed) {
      const { data, error } = await admin.from('mail_accounts').insert(row).select(PUBLIC_COLUMNS).single();
      if (error) throw fail('Saving a mail account', error);
      const { error: secretError } = await admin.from('mail_account_secrets').insert({ account_id: data.id, sealed });
      if (secretError) {
        await admin.from('mail_accounts').delete().eq('id', data.id);
        throw fail('Saving a mail password', secretError);
      }
      return data;
    },

    async update(userId, accountId, patch) {
      const { data, error } = await admin.from('mail_accounts').update(patch)
        .eq('id', accountId).eq('user_id', userId).select(PUBLIC_COLUMNS).maybeSingle();
      if (error) throw fail('Updating a mail account', error);
      if (!data) throw new MailError(404, 'not_found', 'This mail account was not found.');
      return data;
    },

    async setSecret(userId, accountId, sealed) {
      // Ownership first: the secrets table has no user column.
      await this.get(userId, accountId);
      const { error } = await admin.from('mail_account_secrets')
        .upsert({ account_id: accountId, sealed, updated_at: new Date().toISOString() });
      if (error) throw fail('Saving a mail password', error);
    },

    async remove(userId, accountId) {
      const { data, error } = await admin.from('mail_accounts').delete()
        .eq('id', accountId).eq('user_id', userId).select('id');
      if (error) throw fail('Removing a mail account', error);
      if (!data?.length) throw new MailError(404, 'not_found', 'This mail account was not found.');
    },
  };
}
