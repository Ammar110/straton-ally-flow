// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createLegacyImport, matchMessages, readOldDatabase } from './legacy.js';
import { planImport } from './import-plan.js';

// Vite's resolver doesn't know node:sqlite.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

const ID = '123e4567-e89b-42d3-a456-426614174000';
const message = (messageId, over = {}) => ({
  messageId, caption: `f${messageId}.pdf`, storedName: `${ID}_f${messageId}.pdf`, size: 10, mimeType: 'application/pdf',
  photo: false, forwarded: false, createdAt: '2026-01-01T00:00:00Z', ...over,
});

const dirs = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
/** A telegram_drive.db, built by the old app's own statements. */
function oldDatabase({ folders = [], files = [], notes = [], old = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'flow-test-'));
  dirs.push(dir);
  const path = join(dir, 'telegram_drive.db');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE users (token TEXT PRIMARY KEY, phone TEXT, api_hash TEXT, is_authorized INTEGER DEFAULT 0)');
  db.exec("INSERT INTO users VALUES ('secret-token', '+100', 'secret-hash', 1)");
  db.exec('CREATE TABLE folders (id TEXT PRIMARY KEY, name TEXT NOT NULL, parent_id TEXT, created_at TEXT)');
  db.exec(`CREATE TABLE files (id TEXT PRIMARY KEY, telegram_message_id INTEGER, name TEXT NOT NULL, size INTEGER, mime_type TEXT, folder_id TEXT${old ? '' : ', uploaded_by TEXT'}, created_at TEXT)`);
  if (!old) db.exec('CREATE TABLE cloud_notes (id TEXT PRIMARY KEY, title TEXT, body TEXT, color TEXT, created_by TEXT, created_at TEXT, updated_at TEXT)');
  for (const f of folders) db.prepare('INSERT INTO folders VALUES (?, ?, ?, ?)').run(f.id, f.name, f.parent ?? null, '2026-01-01T00:00:00');
  for (const f of files) {
    const values = [f.id, f.message, f.name, f.size ?? 10, f.mime ?? 'application/pdf', f.folder ?? null];
    db.prepare(`INSERT INTO files VALUES (${'?, '.repeat(old ? 6 : 7)}?)`).run(...values, ...(old ? [] : [f.by ?? 'Owner']), '2026-01-01T00:00:00');
  }
  for (const n of notes) db.prepare('INSERT INTO cloud_notes VALUES (?, ?, ?, ?, ?, ?, ?)').run(n.id, n.title, 'b', 'blue', 'Owner', '2026-01-01T00:00:00', '2026-01-01T00:00:00');
  db.close();
  return readFileSync(path);
}
const leftovers = () => readdirSync(tmpdir()).filter((n) => n.startsWith('flow-import-'));

describe('reading the old database', () => {
  it('reads what describes files, and nothing secret', async () => {
    const [folder, file, note] = [randomUUID(), randomUUID(), randomUUID()];
    const before = leftovers();
    const rows = await readOldDatabase(oldDatabase({ folders: [{ id: folder, name: 'A' }], files: [{ id: file, message: 5, name: 'x.pdf', folder, by: 'ali' }], notes: [{ id: note, title: 'n' }] }));
    expect(rows.files[0]).toMatchObject({ id: file, telegram_message_id: 5, name: 'x.pdf', folder_id: folder, uploaded_by: 'ali' });
    expect([rows.folders.length, rows.notes.length, rows.users.length]).toEqual([1, 1, 1]);
    expect(JSON.stringify(rows)).not.toMatch(/secret|\+100/);
    expect(leftovers()).toEqual(before); // the copy is gone
  });
  it('accepts a database from an older version', async () => {
    const rows = await readOldDatabase(oldDatabase({ files: [{ id: randomUUID(), message: 5, name: 'x' }], old: true }));
    expect(rows.files[0].uploaded_by).toBeNull();
    expect(rows.notes).toEqual([]);
  });
  it('refuses anything else, and cleans up', async () => {
    const before = leftovers();
    await expect(readOldDatabase(Buffer.from('not a database'))).rejects.toThrow("isn't a telegram_drive.db");
    await expect(readOldDatabase(null)).rejects.toThrow();
    const broken = Buffer.from(oldDatabase({ files: [{ id: randomUUID(), message: 1, name: 'x' }] }));
    broken.fill(0xff, 100);
    await expect(readOldDatabase(broken)).rejects.toThrow("couldn't be read");
    const dir = mkdtempSync(join(tmpdir(), 'flow-test-'));
    dirs.push(dir);
    const other = new DatabaseSync(join(dir, 'o.db'));
    other.exec('CREATE TABLE a (b)');
    other.close();
    await expect(readOldDatabase(readFileSync(join(dir, 'o.db')))).rejects.toThrow('no files');
    expect(leftovers()).toEqual(before);
  });
});

describe('matching messages', () => {
  it('keeps photos apart, and takes them from the database without asking', () => {
    const photo = message(2, { photo: true, storedName: null, caption: 'holiday.jpg', mimeType: null });
    const alone = matchMessages([message(1), photo, message(3, { storedName: 'private.pdf' })], null);
    expect([alone.files.map((f) => f.message_id), alone.photos.map((f) => f.message_id)]).toEqual([[1], [2]]);
    const plan = planImport({ users: [], folders: [], notes: [], files: [{ id: randomUUID(), telegram_message_id: 2, name: 'holiday.jpg', size: 999, created_at: '2026-01-01' }] });
    const both = matchMessages([message(1), photo], plan);
    expect([both.files.map((f) => f.message_id), both.photos]).toEqual([[2, 1], []]);
    expect(both.files[0]).toMatchObject({ size: 10, mime_type: 'image/jpeg' }); // what Telegram really has
  });
  it('reports what the database lists but Telegram does not have', () => {
    const file = (n, over) => ({ id: randomUUID(), telegram_message_id: n, name: `f${n}.pdf`, size: 10, created_at: '2026-01-01', ...over });
    const plan = planImport({ users: [], folders: [], notes: [], files: [file(1), file(2), file(3, { size: 11 }), file(4, { name: 'other.zip' })] });
    const { files, problems } = matchMessages([message(1), message(3), message(4)], plan);
    expect(files.map((f) => f.message_id)).toEqual([1]);
    expect(problems).toEqual([
      'f2.pdf: not found in Saved Messages', 'f3.pdf: size differs: 11 recorded, 10 in Telegram', 'other.zip: the Telegram message is a different file',
    ]);
  });
});

describe('the import', () => {
  let calls;
  let known;
  let pages;
  let fail;
  const telegram = { async *savedMessages() { for (const p of pages) { if (fail) throw new Error('no connection'); yield p; } } };
  const store = {
    rpc: async (name, a) => {
      calls.push([name, a]);
      if (name === 'drive_server_import_known') return a._ids.filter((id) => known.has(id));
      if (name === 'drive_server_import_root') return 'root';
      return { added: a._files.length, moved: 0, notes: a._notes.length };
    },
  };
  const make = () => createLegacyImport({ telegram, store, log: { error() {} } });
  const settle = async (legacy) => {
    for (let i = 0; i < 500 && ['scanning', 'importing'].includes(legacy.status().state); i += 1) await new Promise((r) => setTimeout(r, 2));
    return legacy.status();
  };
  beforeEach(() => { calls = []; known = new Set(); pages = [[message(1), message(2)], [message(3)]]; fail = false; });

  it('shows what it found and changes nothing until told to', async () => {
    const legacy = make();
    expect((await legacy.scan(null)).state).toBe('scanning');
    expect(await settle(legacy)).toMatchObject({ state: 'ready', scanned: 3, files: 3, photos: 0, alreadyImported: 0, fileNames: ['f1.pdf', 'f2.pdf', 'f3.pdf'], database: false });
    expect(calls.map((c) => c[0])).toEqual(['drive_server_import_known']);
    await legacy.run('admin', { driveId: 'd' });
    expect(await settle(legacy)).toEqual({ state: 'done', added: 3, moved: 0, notes: 0 });
    expect(calls.at(-1)[1]).toMatchObject({ _user_id: 'admin', _drive_id: 'd', _root: 'root' });
    await expect(legacy.run('admin', { driveId: 'd' })).rejects.toThrow('Look for old files first'); // never twice by accident
  });
  it('leaves out what Flow has already', async () => {
    known = new Set([1, 2]);
    const legacy = make();
    await legacy.scan(null);
    expect(await settle(legacy)).toMatchObject({ files: 1, alreadyImported: 2 });
    await legacy.run('admin', { driveId: 'd' });
    expect((await settle(legacy)).added).toBe(1);
  });
  it('imports photos only when asked', async () => {
    pages = [[message(1), message(2, { photo: true, storedName: null, caption: 'me.png' })]];
    const legacy = make();
    await legacy.scan(null);
    expect(await settle(legacy)).toMatchObject({ files: 1, photos: 1, photoNames: ['me.png'] });
    await legacy.run('admin', { driveId: 'd' });
    expect((await settle(legacy)).added).toBe(1);
    await legacy.scan(null);
    await settle(legacy);
    await legacy.run('admin', { driveId: 'd', photos: true });
    expect((await settle(legacy)).added).toBe(2);
  });
  it('with the old database, brings folders, names and notes, also for known files', async () => {
    const [top, sub, file, note] = Array.from({ length: 4 }, () => randomUUID());
    known = new Set([1]);
    const legacy = make();
    await legacy.scan(oldDatabase({
      folders: [{ id: sub, name: 'Sub', parent: top }, { id: top, name: 'Top' }], files: [{ id: file, message: 1, name: 'f1.pdf', folder: sub, by: 'ali' }], notes: [{ id: note, title: 'n' }],
    }));
    expect(await settle(legacy)).toMatchObject({ state: 'ready', database: true, files: 2, folders: 2, notes: 1, alreadyImported: 1, problemCount: 0 });
    await legacy.run('admin', { driveId: 'd' });
    expect(await settle(legacy)).toMatchObject({ state: 'done', notes: 1 });
    const sent = calls.filter((c) => c[0] === 'drive_server_import').map((c) => c[1]);
    expect(sent[0]._folders.map((f) => f.name)).toEqual(['Top', 'Sub']);
    const files = sent.flatMap((s) => s._files);
    expect(files.map((f) => f.message_id).sort()).toEqual([1, 2, 3]);
    expect(files.find((f) => f.message_id === 1)).toMatchObject({ id: file, folder_id: sub, uploaded_by: 'ali' });
    expect(files[0]).not.toHaveProperty('original_name');
  });
  it('sends large collections in pieces', async () => {
    pages = [Array.from({ length: 1234 }, (_, i) => message(i + 1))];
    const legacy = make();
    await legacy.scan(null);
    expect(await settle(legacy)).toMatchObject({ files: 1234 });
    expect(legacy.status().fileNames).toHaveLength(100);
    expect(calls.filter((c) => c[0] === 'drive_server_import_known')).toHaveLength(3);
    await legacy.run('admin', { driveId: 'd' });
    expect((await settle(legacy)).added).toBe(1234);
    expect(Math.max(...calls.filter((c) => c[0] === 'drive_server_import').map((c) => c[1]._files.length))).toBe(100);
  });
  it('does one thing at a time, and can be tried again after a failure', async () => {
    const legacy = make();
    const first = legacy.scan(null);
    await expect(legacy.scan(null)).rejects.toThrow('Already working');
    await first;
    await settle(legacy);
    fail = true;
    await legacy.scan(null);
    expect(await settle(legacy)).toMatchObject({ state: 'error', error: expect.stringContaining('could not be read') });
    await expect(legacy.run('admin', { driveId: 'd' })).rejects.toThrow('Look for old files first');
    fail = false;
    await legacy.scan(null);
    expect((await settle(legacy)).state).toBe('ready');
    await expect(legacy.scan(Buffer.from('x'))).rejects.toThrow("isn't a telegram_drive.db");
    expect(legacy.status().state).toBe('idle');
  });
});
