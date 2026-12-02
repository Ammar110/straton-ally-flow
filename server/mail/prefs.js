import { createClient } from '@supabase/supabase-js';
import { MailError } from './errors.js';

// Settings that live beside a mailbox rather than inside it: signatures,
// templates, categories, contacts, rules, scheduled sending, snoozes, blocked
// senders and what a person marked on a single message. Like the account store,
// every access is scoped to the user id taken from a verified access token; the
// browser never reaches this database directly.

const notFound = (what) => new MailError(404, 'not_found', what);
const addressOf = (entry) => String(entry?.address ?? entry ?? '').trim().toLowerCase();

export function createPrefsStore({ supabaseUrl, serviceRoleKey }) {
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const fail = (what, error) => {
    if (error?.code === '23505') return new MailError(409, 'duplicate', 'That already exists.');
    return new Error(`${what} failed: ${error?.code ?? ''} ${error?.message ?? ''}`.trim());
  };

  const rows = async (table, userId, order) => {
    let query = admin.from(table).select('*').eq('user_id', userId);
    for (const { column, ascending = true } of order ?? [{ column: 'created_at' }]) query = query.order(column, { ascending });
    const { data, error } = await query;
    if (error) throw fail(`Listing ${table}`, error);
    return data ?? [];
  };

  const insert = async (table, userId, row) => {
    const { data, error } = await admin.from(table).insert({ ...row, user_id: userId }).select('*').single();
    if (error) throw fail(`Saving ${table}`, error);
    return data;
  };

  const update = async (table, userId, id, patch) => {
    if (Object.keys(patch).length === 0) throw new MailError(400, 'nothing', 'Nothing to change.');
    const { data, error } = await admin.from(table).update(patch).eq('id', id).eq('user_id', userId).select('*').maybeSingle();
    if (error) throw fail(`Updating ${table}`, error);
    if (!data) throw notFound('That is no longer here.');
    return data;
  };

  const remove = async (table, userId, id) => {
    const { data, error } = await admin.from(table).delete().eq('id', id).eq('user_id', userId).select('id');
    if (error) throw fail(`Removing from ${table}`, error);
    if (!data?.length) throw notFound('That is no longer here.');
  };

  /** Throws unless the account belongs to this user. */
  const ownAccount = async (userId, accountId) => {
    const { data, error } = await admin.from('mail_accounts').select('id').eq('id', accountId).eq('user_id', userId).maybeSingle();
    if (error) throw fail('Checking a mail account', error);
    if (!data) throw notFound('This mail account was not found.');
  };

  const signatures = {
    async list(userId) { return rows('mail_signatures', userId, [{ column: 'created_at' }]); },
    async insert(userId, row) {
      if (row.is_default) await admin.from('mail_signatures').update({ is_default: false }).eq('user_id', userId).eq('is_default', true);
      return insert('mail_signatures', userId, row);
    },
    async update(userId, id, patch) {
      if (patch.is_default) await admin.from('mail_signatures').update({ is_default: false }).eq('user_id', userId).eq('is_default', true).neq('id', id);
      return update('mail_signatures', userId, id, patch);
    },
    async remove(userId, id) { return remove('mail_signatures', userId, id); },
  };

  const templates = {
    async list(userId) { return rows('mail_templates', userId, [{ column: 'name' }]); },
    async insert(userId, row) { return insert('mail_templates', userId, row); },
    async update(userId, id, patch) { return update('mail_templates', userId, id, patch); },
    async remove(userId, id) { return remove('mail_templates', userId, id); },
  };

  const categories = {
    async list(userId) { return rows('mail_categories', userId, [{ column: 'position' }, { column: 'name' }]); },
    async insert(userId, row) {
      const existing = await categories.list(userId);
      return insert('mail_categories', userId, { position: existing.length, ...row });
    },
    async update(userId, id, patch) { return update('mail_categories', userId, id, patch); },
    async remove(userId, id) { return remove('mail_categories', userId, id); },
  };

  const contacts = {
    async list(userId, search) {
      let query = admin.from('mail_contacts').select('*').eq('user_id', userId).order('name').limit(500);
      const q = String(search ?? '').replace(/[^A-Za-z0-9@._+\- ]/g, '').trim();
      if (q) query = query.or(`name.ilike.%${q}%,email.ilike.%${q}%,company.ilike.%${q}%`);
      const { data, error } = await query;
      if (error) throw fail('Listing contacts', error);
      return data ?? [];
    },
    async insert(userId, row) { return insert('mail_contacts', userId, row); },
    async update(userId, id, patch) { return update('mail_contacts', userId, id, patch); },
    async remove(userId, id) { return remove('mail_contacts', userId, id); },
    async importMany(userId, list) {
      let added = 0;
      for (const entry of list) {
        const email = addressOf(entry.email);
        if (!email) continue;
        const { error } = await admin.from('mail_contacts').upsert({
          user_id: userId, email,
          name: String(entry.name ?? '').slice(0, 120),
          company: String(entry.company ?? '').slice(0, 120),
          title: String(entry.title ?? '').slice(0, 120),
          phone: String(entry.phone ?? '').slice(0, 60),
        }, { onConflict: 'user_id,email', ignoreDuplicates: false });
        if (error) throw fail('Importing a contact', error);
        added += 1;
      }
      return added;
    },
  };

  const groups = {
    async list(userId) {
      const list = await rows('mail_contact_groups', userId, [{ column: 'name' }]);
      if (list.length === 0) return [];
      const { data, error } = await admin.from('mail_contact_group_members').select('group_id, contact_id').in('group_id', list.map((g) => g.id));
      if (error) throw fail('Listing group members', error);
      return list.map((group) => ({
        ...group,
        contactIds: (data ?? []).filter((m) => m.group_id === group.id).map((m) => m.contact_id),
      }));
    },
    async insert(userId, name) { return insert('mail_contact_groups', userId, { name }); },
    async remove(userId, id) {
      await groups.list(userId).then((all) => all.some((g) => g.id === id));
      return remove('mail_contact_groups', userId, id);
    },
    async setMembers(userId, groupId, contactIds) {
      const mine = (await groups.list(userId)).find((g) => g.id === groupId);
      if (!mine) throw notFound('That group is no longer here.');
      const { error } = await admin.from('mail_contact_group_members').delete().eq('group_id', groupId);
      if (error) throw fail('Updating group members', error);
      const unique = [...new Set(Array.isArray(contactIds) ? contactIds : [])];
      if (unique.length === 0) return mine;
      const { error: membersError } = await admin.from('mail_contact_group_members')
        .insert(unique.map((contactId) => ({ group_id: groupId, contact_id: contactId })));
      if (membersError) throw fail('Updating group members', membersError);
      return { ...mine, contactIds: unique };
    },
  };

  const recent = {
    async list(userId, limit = 20) {
      const { data, error } = await admin.from('mail_recent_recipients').select('*').eq('user_id', userId)
        .order('last_used_at', { ascending: false }).limit(Math.min(Math.max(limit, 1), 50));
      if (error) throw fail('Listing recent recipients', error);
      return data ?? [];
    },
    async touch(userId, recipients) {
      const seen = new Set();
      for (const entry of Array.isArray(recipients) ? recipients : []) {
        const address = addressOf(entry);
        if (!address || seen.has(address)) continue;
        seen.add(address);
        const { error } = await admin.from('mail_recent_recipients').upsert({
          user_id: userId, address, name: String(entry.name ?? '').slice(0, 120), last_used_at: new Date().toISOString(),
        }, { onConflict: 'user_id,address' });
        if (error) throw fail('Saving a recent recipient', error);
      }
    },
  };

  const meta = {
    async list(userId, accountId, folder, uids) {
      if (uids.length === 0) return [];
      await ownAccount(userId, accountId);
      const { data, error } = await admin.from('mail_message_meta').select('*')
        .eq('user_id', userId).eq('account_id', accountId).eq('folder', folder).in('uid', uids);
      if (error) throw fail('Reading message details', error);
      return data ?? [];
    },
    async set(userId, accountId, folder, uids, patch) {
      await ownAccount(userId, accountId);
      for (const uid of uids) {
        const { error } = await admin.from('mail_message_meta').upsert({
          user_id: userId, account_id: accountId, folder, uid,
          ...patch,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'account_id,folder,uid' });
        if (error) throw fail('Saving message details', error);
      }
    },
    async addCategory(userId, accountId, folder, uid, category) {
      const [current] = await meta.list(userId, accountId, folder, [uid]);
      const categories = new Set(current?.categories ?? []);
      categories.add(category);
      await meta.set(userId, accountId, folder, [uid], { categories: [...categories] });
    },
  };

  const snoozes = {
    async list(userId, accountId, folder) {
      await ownAccount(userId, accountId);
      const { data, error } = await admin.from('mail_snoozes').select('uid, until')
        .eq('user_id', userId).eq('account_id', accountId).eq('folder', folder);
      if (error) throw fail('Reading snoozes', error);
      return data ?? [];
    },
    async set(userId, accountId, folder, uids, until) {
      await ownAccount(userId, accountId);
      if (until === null) {
        const { error } = await admin.from('mail_snoozes').delete()
          .eq('user_id', userId).eq('account_id', accountId).eq('folder', folder).in('uid', uids);
        if (error) throw fail('Snoozing messages', error);
        return;
      }
      for (const uid of uids) {
        const { error } = await admin.from('mail_snoozes').upsert({ user_id: userId, account_id: accountId, folder, uid, until },
          { onConflict: 'account_id,folder,uid' });
        if (error) throw fail('Snoozing messages', error);
      }
    },
  };

  const blocks = {
    async list(userId) { return rows('mail_blocked_senders', userId, [{ column: 'created_at', ascending: false }]); },
    async add(userId, address) {
      const { error } = await admin.from('mail_blocked_senders').upsert({ user_id: userId, address: addressOf(address) },
        { onConflict: 'user_id,address', ignoreDuplicates: true });
      if (error) throw fail('Blocking a sender', error);
    },
    async remove(userId, id) { return remove('mail_blocked_senders', userId, id); },
  };

  const rules = {
    async list(userId) { return rows('mail_rules', userId, [{ column: 'position' }, { column: 'created_at' }]); },
    async insert(userId, row) {
      const count = (await rules.list(userId)).length;
      return insert('mail_rules', userId, { position: count, ...row });
    },
    async update(userId, id, patch) { return update('mail_rules', userId, id, patch); },
    async remove(userId, id) { return remove('mail_rules', userId, id); },
  };

  const scheduled = {
    async list(userId) {
      const { data, error } = await admin.from('mail_scheduled')
        .select('id, user_id, account_id, send_at, status, error, created_at, sent_at, mail')
        .eq('user_id', userId).order('send_at');
      if (error) throw fail('Listing scheduled mail', error);
      // The list shows the subject and recipients, never the files.
      return (data ?? []).map(({ mail, ...row }) => ({ ...row, subject: mail?.subject ?? null, to: mail?.to ?? null }));
    },
    async insert(userId, row) { return insert('mail_scheduled', userId, row); },
    async update(userId, id, patch) { return update('mail_scheduled', userId, id, patch); },
    async remove(userId, id) { return remove('mail_scheduled', userId, id); },
    /** Pending mail that is due, oldest deadline first. */
    async due(now = new Date(), limit = 20) {
      const { data, error } = await admin.from('mail_scheduled').select('*')
        .eq('status', 'pending').lte('send_at', now.toISOString()).order('send_at').limit(limit);
      if (error) throw fail('Reading scheduled mail', error);
      return data ?? [];
    },
  };

  return { signatures, templates, categories, contacts, groups, recent, meta, snoozes, blocks, rules, scheduled };
}
