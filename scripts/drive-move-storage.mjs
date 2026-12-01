// Moves existing files from Supabase Storage to the drive's Telegram storage:
// chat, project tasks, the old work module, profile photos and company logos.
//   npm run drive:move-storage                       (report only)
//   npm run drive:move-storage -- --commit           copy, verify, switch over
//   npm run drive:move-storage -- --delete-originals remove verified originals
// Copying and deleting are separate on purpose. Safe to stop and run again.
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { readDriveConfig } from '../server/drive/config.js';
import { readBytes, sha256, storeBytes } from '../server/drive/ingest.js';
import { cleanName } from '../server/drive/import-plan.js';
import { BUCKETS, planMove, replaceInvoiceLogo } from '../server/drive/move-plan.js';
import { createTelegram } from '../server/drive/telegram.js';

const { values } = parseArgs({
  options: { commit: { type: 'boolean', default: false }, 'delete-originals': { type: 'boolean', default: false }, 'app-url': { type: 'string' } },
});
const config = readDriveConfig({ ...process.env, DRIVE_ENABLED: 'true' });
if (!config.enabled) {
  console.error(config.reason);
  process.exit(1);
}
const admin = createClient(config.supabaseUrl, config.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
const telegram = createTelegram(config.telegram);
const { encryptionKey } = config;

const must = async (query, what) => {
  const { data, error } = await query;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
};
async function all(table, columns) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const batch = await must(admin.from(table).select(columns).order('id').range(from, from + 999), table);
    rows.push(...batch);
    if (batch.length < 1000) return rows;
  }
}
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

async function downloadOriginal(bucket, path) {
  const { data, error } = await admin.storage.from(bucket).download(path);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

async function plan() {
  const deleted = new Set((await all('messages', 'id, deleted_at')).filter((m) => m.deleted_at).map((m) => m.id));
  return planMove({
    supabaseUrl: config.supabaseUrl,
    deletedMessages: deleted,
    messageAttachments: await all('message_attachments', 'id, message_id, channel_id, uploader_id, storage_path, file_name, mime_type'),
    taskAttachments: await all('task_attachments', 'id, project_id, uploader_id, storage_path, file_name, mime_type'),
    workTaskAttachments: await all('work_task_attachments', 'id, task_id, user_id, name, type, path'),
    workMessages: await all('work_chat_messages', 'id, room_id, user_id, attachments'),
    profiles: await all('profiles', 'id, avatar_url'),
    companies: await all('managepay_companies', 'id, logo_url, created_by'),
  });
}

/** Points the row at the copy. Only if it still points at the original. */
async function switchOver(item, fileId) {
  const { row } = item;
  const path = `${item.scope}/drive/${fileId}`;
  if (row.json) {
    const message = await must(admin.from(row.table).select('attachments').eq('id', row.id).maybeSingle(), row.table);
    if (!message) return false;
    const attachments = message.attachments.map((a) => (a.path === item.path ? { ...a, path } : a));
    if (!attachments.some((a) => a.path === path)) return false;
    await must(admin.from(row.table).update({ attachments }).eq('id', row.id), row.table);
    return true;
  }
  const next = item.kind === 'avatar' ? `/api/drive/public/${fileId}` : item.kind === 'logo' ? `${values['app-url'].replace(/\/+$/, '')}/api/drive/public/${fileId}` : path;
  const update = admin.from(row.table).update({ [row.column]: next }).eq(row.column, row.url ?? item.path);
  const changed = await must((item.kind === 'logo' ? update : update.eq('id', row.id)).select('id'), row.table);
  if (changed.length === 0) return false;
  if (item.kind === 'logo') {
    for (const invoice of await all('managepay_invoices', 'id, metadata')) {
      const metadata = replaceInvoiceLogo(invoice.metadata, row.url, next);
      if (metadata) await must(admin.from('managepay_invoices').update({ metadata }).eq('id', invoice.id), 'Invoice logo');
    }
  }
  return true;
}

async function copyAll(items) {
  let moved = 0;
  let bytesMoved = 0;
  const problems = [];
  for (const [i, item] of items.entries()) {
    process.stdout.write(`\r${i + 1} of ${items.length}  `);
    let messageId = null;
    let switched = false;
    try {
      const bytes = await downloadOriginal(item.bucket, item.path);
      if (!bytes || bytes.length === 0) {
        problems.push(`${item.source}: the original is missing or empty`);
        continue;
      }
      const stored = await storeBytes({ telegram, encryptionKey, bytes, caption: randomUUID() });
      messageId = stored.messageId;
      const back = await readBytes({ telegram, encryptionKey, messageId, wrappedKey: stored.wrappedKey });
      if (!back || sha256(back) !== sha256(bytes)) throw new Error('the copy does not match the original');
      const fileId = await must(
        admin.rpc('drive_server_import_stored', {
          _kind: item.kind, _scope_id: item.scope, _owner: item.owner, _name: cleanName(item.name), _size: bytes.length,
          _mime: item.mime, _message_id: messageId, _wrapped_key: stored.wrappedKey, _source: item.source,
        }),
        'Record',
      );
      // From here the server's cleanup removes the copy by itself if it ends up unused.
      messageId = null;
      switched = await switchOver(item, fileId);
      if (!switched) problems.push(`${item.source}: changed while moving, left as it is`);
      else {
        moved += 1;
        bytesMoved += bytes.length;
      }
    } catch (error) {
      problems.push(`${item.source}: ${/stored_files_source_key/.test(error.message) ? 'an earlier copy is waiting to be cleaned up, try again in 2 days' : error.message}`);
      if (messageId) await telegram.deleteMessage('channel', messageId).catch(() => {});
    }
  }
  process.stdout.write('\n');
  console.log(`Moved and verified: ${moved} files, ${mb(bytesMoved)}.`);
  return problems;
}

async function deleteOriginals() {
  const list = await must(admin.rpc('drive_server_moved_list'), 'Moved files');
  const stillUsed = new Set((await plan()).map((i) => i.source));
  let removed = 0;
  let freed = 0;
  const problems = [];
  for (const [i, f] of list.entries()) {
    process.stdout.write(`\r${i + 1} of ${list.length}  `);
    const bucket = f.source.slice(0, f.source.indexOf('/'));
    const path = f.source.slice(bucket.length + 1);
    try {
      if (!BUCKETS.includes(bucket)) throw new Error('unknown bucket');
      if (stillUsed.has(f.source)) throw new Error('something still uses the original, kept');
      const original = await downloadOriginal(bucket, path);
      if (original) {
        // Compare again right before deleting: this is the last moment the original exists.
        const copy = await readBytes({ telegram, encryptionKey, messageId: f.message_id, wrappedKey: f.wrapped_key });
        if (!copy || sha256(copy) !== sha256(original)) throw new Error('the copy does not match, original kept');
        await must(admin.storage.from(bucket).remove([path]), 'Delete');
        removed += 1;
        freed += original.length;
      } else if (f.size_bytes) {
        const { data, error } = await admin.storage.from(bucket).list(path.split('/').slice(0, -1).join('/'), { search: path.split('/').pop() });
        if (error || data.some((o) => o.name === path.split('/').pop())) throw new Error('the original could not be read, kept');
      }
      await must(admin.rpc('drive_server_moved_done', { _id: f.id }), 'Record');
    } catch (error) {
      problems.push(`${f.source}: ${error.message}`);
    }
  }
  process.stdout.write('\n');
  console.log(`Originals deleted from Supabase Storage: ${removed} files, ${mb(freed)} freed.`);
  return problems;
}

try {
  let problems = [];
  if (values['delete-originals']) {
    await telegram.ready();
    problems = await deleteOriginals();
  } else {
    const items = await plan();
    for (const bucket of BUCKETS) console.log(`${bucket.padEnd(26)} ${items.filter((i) => i.bucket === bucket).length} files to move`);
    if (!values.commit) console.log('\nReport only, nothing was changed. Add --commit to move them.');
    else if (items.some((i) => i.kind === 'logo') && !/^https?:\/\/[^/]+/.test(values['app-url'] ?? '')) {
      throw new Error('Company logos need the address of Flow: add --app-url https://your-flow-address');
    } else {
      await telegram.ready();
      problems = await copyAll(items);
      console.log('The originals are still in Supabase Storage. Check a few files in Flow, then run with --delete-originals.');
    }
  }
  if (problems.length > 0) {
    console.log(`\nNeeds attention (${problems.length})`);
    problems.forEach((p) => console.log(`  - ${p}`));
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`\nStopped: ${error.message}`);
  process.exitCode = 1;
} finally {
  await telegram.close();
}
process.exit();
