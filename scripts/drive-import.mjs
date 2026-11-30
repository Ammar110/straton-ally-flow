// Imports the old TelegramDrive into the company drive. Files stay where they
// are in Telegram; only their names, folders and notes are copied.
//   npm run drive:import -- --db telegram_drive.db                 (check only)
//   npm run drive:import -- --db telegram_drive.db --commit
//   optional: --users users.csv   lines of "old username,employee email"
// Work on a COPY of the old database. Safe to run again.
import 'dotenv/config';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { readTelegramConfig } from '../server/drive/config.js';
import { checkFile, parseUserMap, planImport } from '../server/drive/import-plan.js';
import { createTelegram, locationOfMessage } from '../server/drive/telegram.js';

const { values } = parseArgs({ options: { db: { type: 'string' }, users: { type: 'string' }, commit: { type: 'boolean', default: false } } });
const fail = (message) => {
  console.error(message);
  process.exit(1);
};
if (!values.db || !existsSync(values.db)) fail('Give the old database: --db telegram_drive.db');
for (const name of ['VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'TELEGRAM_SESSION']) if (!process.env[name]) fail(`${name} is not set.`);

const sqlite = new DatabaseSync(values.db, { readOnly: true });
const rows = (sql) => {
  try {
    return sqlite.prepare(sql).all();
  } catch {
    return []; // older databases don't have every table
  }
};
// Never reads the old app's tokens, API hash or passwords.
const plan = planImport({
  users: rows('SELECT is_authorized FROM users'),
  folders: rows('SELECT id, name, parent_id, created_at FROM folders'),
  files: rows('SELECT id, telegram_message_id, name, size, mime_type, folder_id, uploaded_by, created_at FROM files'),
  notes: rows('SELECT id, title, body, color, created_by, created_at, updated_at FROM cloud_notes'),
});
sqlite.close();

const list = (title, items) => {
  if (items.length === 0) return;
  console.log(`\n${title} (${items.length})`);
  items.slice(0, 50).forEach((i) => console.log(`  - ${i}`));
  if (items.length > 50) console.log(`  ... and ${items.length - 50} more`);
};

console.log(`Found ${plan.folders.length} folders, ${plan.files.length} files, ${plan.notes.length} notes.`);
list('Needs attention', plan.problems);
if (plan.blockers.length > 0) fail(plan.blockers.join('\n'));

const admin = createClient(process.env.VITE_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const must = async (query, what) => {
  const { data, error } = await query;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
};
const telegram = createTelegram(readTelegramConfig());

try {
  const company = await must(admin.from('drives').select('id, name').eq('is_company', true).single(), 'Company drive (is the drive migration applied?)');

  // Who uploaded what.
  const emails = values.users ? parseUserMap(readFileSync(values.users, 'utf8')) : new Map();
  const people = new Map();
  if (emails.size > 0) {
    const found = await must(admin.from('profiles').select('id, email').in('email', [...new Set(emails.values())]), 'Profiles');
    const byEmail = new Map(found.map((p) => [p.email.toLowerCase(), p.id]));
    for (const [name, email] of emails) if (byEmail.has(email)) people.set(name, byEmail.get(email));
  }
  const person = (name) => people.get(String(name).toLowerCase()) ?? null;
  const authors = new Set([...plan.files.map((f) => f.uploaded_by), ...plan.notes.map((n) => n.author)]);
  list('Names kept as text (no employee matched)', [...authors].filter((n) => !person(n)));

  // Every file must really be in this account's Saved Messages.
  const { selfId } = await telegram.ready();
  const good = [];
  const bad = [];
  for (let i = 0; i < plan.files.length; i += 100) {
    const batch = plan.files.slice(i, i + 100);
    const result = await telegram.call({ _: 'messages.getMessages', id: batch.map((f) => ({ _: 'inputMessageID', id: f.message_id })) });
    const byId = new Map(
      result.messages
        .filter((m) => m._ === 'message' && m.peerId?._ === 'peerUser' && m.peerId.userId === selfId)
        .map((m) => [m.id, { location: locationOfMessage(m), caption: m.message }]),
    );
    for (const f of batch) {
      const check = checkFile(f, byId.get(f.message_id) ?? null);
      if (check.ok) good.push({ ...f, ...check });
      else bad.push(`${f.original_name}: ${check.reason}`);
    }
    process.stdout.write(`\rChecked ${Math.min(i + 100, plan.files.length)} of ${plan.files.length} files in Telegram`);
    await new Promise((r) => setTimeout(r, 300));
  }
  process.stdout.write('\n');
  list('Not imported', bad);
  list('Images the old app stored compressed (the original quality is not in Telegram)', good.filter((f) => f.compressed).map((f) => f.original_name));

  if (!values.commit) {
    console.log(`\nCheck only, nothing was changed. ${good.length} files are ready. Add --commit to import into "${company.name}".`);
  } else {
    for (const f of plan.folders) {
      await must(
        admin.from('drive_folders').upsert({ ...f, updated_at: f.created_at, drive_id: company.id }, { onConflict: 'id', ignoreDuplicates: true }),
        `Folder "${f.name}"`,
      );
    }
    let added = 0;
    for (const f of good) {
      const isNew = await must(
        admin.rpc('drive_server_import_file', {
          _id: f.id, _drive_id: company.id, _folder_id: f.folder_id, _name: f.name, _size: f.size, _mime: f.mime_type,
          _uploaded_by: person(f.uploaded_by), _uploaded_by_name: f.uploaded_by, _created_at: f.created_at, _message_id: f.message_id,
        }),
        `File "${f.name}"`,
      );
      if (isNew) added += 1;
    }
    for (const n of plan.notes) {
      await must(
        admin.from('drive_notes').upsert(
          {
            id: n.id, drive_id: company.id, title: n.title, body: n.body, color: n.color, created_by: person(n.author),
            created_by_name: n.author, created_at: n.created_at, updated_at: n.updated_at,
          },
          { onConflict: 'id', ignoreDuplicates: true },
        ),
        `Note "${n.title}"`,
      );
    }
    console.log(`\nImported: ${added} new files (${good.length - added} were already there), ${plan.folders.length} folders, ${plan.notes.length} notes.`);
    console.log('From now on never delete files in the old app: both systems point at the same Telegram messages.');
  }
} catch (error) {
  console.error(`\nStopped: ${error.message}\nNothing is lost; fix the problem and run it again.`);
  process.exitCode = 1;
} finally {
  await telegram.close();
}
process.exit();
