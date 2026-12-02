// Finding the files of the old TelegramDrive, in the admin's browser: look through
// Saved Messages, show what was found, then import it. Works in the background,
// because a large account takes longer than a web request may.
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFile, legacyFileFromMessage, planImport } from './import-plan.js';

const MAX_MESSAGES = 200_000;
const SHOWN = 100;
const BATCH = 100;
/** The old database is small: it holds names, not files. */
export const MAX_DATABASE_BYTES = 64 * 1024 * 1024;
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

/** A problem to show the admin. */
export class LegacyError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * The parts of telegram_drive.db that describe files. Never reads the old app's
 * tokens, API hash or passwords. The copy on disk exists only while it is read.
 */
export async function readOldDatabase(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.subarray(0, 16).equals(SQLITE_HEADER)) {
    throw new LegacyError("That isn't a telegram_drive.db file.");
  }
  const { DatabaseSync } = await import('node:sqlite');
  const dir = await mkdtemp(join(tmpdir(), 'flow-import-'));
  const path = join(dir, `${randomBytes(8).toString('hex')}.db`);
  let db = null;
  try {
    await writeFile(path, bytes, { mode: 0o600, flag: 'wx' });
    db = new DatabaseSync(path, { readOnly: true });
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name));
    if (!tables.has('files')) throw new LegacyError('This database has no files in it.');
    // Older databases don't have every table or column.
    const rows = (table, columns) => {
      if (!tables.has(table)) return [];
      const known = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
      return db.prepare(`SELECT ${columns.map((c) => (known.has(c) ? c : `NULL AS ${c}`)).join(', ')} FROM ${table}`).all();
    };
    return {
      users: rows('users', ['is_authorized']),
      folders: rows('folders', ['id', 'name', 'parent_id', 'created_at']),
      files: rows('files', ['id', 'telegram_message_id', 'name', 'size', 'mime_type', 'folder_id', 'uploaded_by', 'created_at']),
      notes: rows('cloud_notes', ['id', 'title', 'body', 'color', 'created_by', 'created_at', 'updated_at']),
    };
  } catch (error) {
    if (error instanceof LegacyError) throw error;
    throw new LegacyError("The old database couldn't be read. Copy the file again while the old drive is stopped.");
  } finally {
    db?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

/** Matches the messages with the old database, if there is one, and sorts out what can be imported. */
export function matchMessages(messages, plan) {
  const byId = new Map(messages.map((m) => [m.messageId, m]));
  const problems = [...(plan?.problems ?? [])];
  const files = [];
  const photos = [];
  const inDatabase = new Set();
  for (const f of plan?.files ?? []) {
    inDatabase.add(f.message_id);
    const m = byId.get(f.message_id);
    const check = checkFile(f, m ? { location: { size: m.size, compressedPhoto: m.photo }, caption: m.caption, storedName: m.storedName } : null);
    if (check.ok) files.push({ ...f, size: check.size, mime_type: check.mime_type });
    else problems.push(`${f.original_name}: ${check.reason}`);
  }
  for (const m of messages) {
    if (inDatabase.has(m.messageId)) continue;
    const found = legacyFileFromMessage(m);
    if (found) (m.photo ? photos : files).push(found);
  }
  return { files, photos, problems };
}

export function createLegacyImport({ telegram, store, log = console }) {
  let job = { state: 'idle' };
  let found = null;

  const view = () => ({ ...job });
  const busy = () => job.state === 'scanning' || job.state === 'importing';

  /** Runs in the background; a failure is kept for the next look at the state. */
  function background(work, message) {
    const mine = job;
    work().catch((error) => {
      log.error(`Drive: ${message}`, error?.message ?? error);
      found = null;
      if (job === mine) job = { state: 'error', error: `${message} Nothing is lost: try again.` };
    });
  }

  async function known(ids) {
    const have = new Set();
    for (let i = 0; i < ids.length; i += 500) {
      for (const id of (await store.rpc('drive_server_import_known', { _ids: ids.slice(i, i + 500) })) ?? []) have.add(Number(id));
    }
    return have;
  }

  return {
    status: view,

    /** Looks through Saved Messages. Changes nothing. */
    async scan(database) {
      if (busy()) throw new LegacyError('Already working. Wait until it is done.', 409);
      const state = { state: 'scanning', scanned: 0 };
      job = state;
      found = null;
      let plan = null;
      try {
        plan = database ? planImport(await readOldDatabase(database)) : null;
      } catch (error) {
        job = { state: 'idle' };
        throw error;
      }
      background(async () => {
        const messages = [];
        let truncated = false;
        for await (const page of telegram.savedMessages()) {
          state.scanned += page.length;
          messages.push(...page);
          if (state.scanned >= MAX_MESSAGES) {
            truncated = true;
            break;
          }
        }
        const { files, photos, problems } = matchMessages(messages, plan);
        const have = await known([...files, ...photos].map((f) => f.message_id));
        const isNew = (f) => !have.has(f.message_id);
        const newPhotos = photos.filter(isNew);
        const newFiles = files.filter(isNew);
        // With the old database, known files are sent too: they get their folder and name.
        found = { folders: plan?.folders ?? [], notes: plan?.notes ?? [], files: plan ? files : newFiles, photos: newPhotos };
        job = {
          state: 'ready',
          scanned: state.scanned,
          truncated,
          database: Boolean(plan),
          files: newFiles.length,
          photos: newPhotos.length,
          folders: found.folders.length,
          notes: found.notes.length,
          alreadyImported: files.length + photos.length - newFiles.length - newPhotos.length,
          fileNames: newFiles.slice(0, SHOWN).map((f) => f.name),
          photoNames: newPhotos.slice(0, SHOWN).map((f) => f.name),
          problems: problems.slice(0, SHOWN),
          problemCount: problems.length,
        };
      }, 'Saved Messages could not be read.');
      return view();
    },

    /** Adds what the scan found to a drive. Photos only when the admin said so. */
    async run(userId, { driveId, photos = false }) {
      if (busy()) throw new LegacyError('Already working. Wait until it is done.', 409);
      if (job.state !== 'ready' || !found) throw new LegacyError('Look for old files first.', 409);
      const items = found;
      const files = [...items.files, ...(photos ? items.photos : [])];
      const total = files.length;
      const root = await store.rpc('drive_server_import_root', { _user_id: userId, _drive_id: driveId });
      const state = { state: 'importing', done: 0, total };
      job = state;
      found = null;
      background(async () => {
        const result = { added: 0, moved: 0, notes: 0 };
        const send = async (part) => {
          const r = await store.rpc('drive_server_import', {
            _user_id: userId, _drive_id: driveId, _root: root, _folders: [], _files: [], _notes: [], ...part,
          });
          for (const key of Object.keys(result)) result[key] += Number(r?.[key] ?? 0);
        };
        // Parents come before their children.
        for (let i = 0; i < items.folders.length; i += BATCH) await send({ _folders: items.folders.slice(i, i + BATCH) });
        for (let i = 0; i < files.length; i += BATCH) {
          // eslint-disable-next-line no-unused-vars
          await send({ _files: files.slice(i, i + BATCH).map(({ original_name, ...f }) => f) });
          state.done = Math.min(i + BATCH, total);
        }
        for (let i = 0; i < items.notes.length; i += BATCH) await send({ _notes: items.notes.slice(i, i + BATCH) });
        job = { state: 'done', ...result };
      }, 'The import stopped.');
      return view();
    },
  };
}
