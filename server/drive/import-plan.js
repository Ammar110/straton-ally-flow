// Pure logic for importing the old TelegramDrive database. No network, no database.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTE_COLORS = new Set(['yellow', 'blue', 'green', 'pink', 'violet']);

/** A name the new drive accepts, as close to the original as possible. */
export function cleanName(name) {
  // eslint-disable-next-line no-control-regex
  let n = String(name ?? '').replace(/[/\\\u0000-\u001f\u007f-\u009f]/g, '_').trim();
  if (n === '' || n === '.' || n === '..') n = 'Untitled';
  if ([...n].length <= 255) return n;
  const dot = n.lastIndexOf('.');
  const ext = dot > 0 && n.length - dot <= 12 ? n.slice(dot) : '';
  return [...n.slice(0, n.length - ext.length)].slice(0, 255 - ext.length).join('').trim() + ext;
}

/** The old app stored UTC times without a zone. */
export function parseOldDate(value) {
  const text = String(value ?? '');
  const date = new Date(/(Z|[+-]\d\d:?\d\d)$/.test(text) ? text : `${text}Z`);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

/** "username,email" per line; a header line and blank lines are ignored. */
export function parseUserMap(csv) {
  const map = new Map();
  for (const line of String(csv).split(/\r?\n/)) {
    const [name, email] = line.split(',').map((s) => s?.trim());
    if (name && email?.includes('@')) map.set(name.toLowerCase(), email.toLowerCase());
  }
  return map;
}

/**
 * @param old { users, folders, files, notes }  rows of the old SQLite tables
 * @returns folders in parent-first order, files, notes, and what needs attention
 */
export function planImport(old) {
  const problems = [];
  const blockers = [];
  const owners = old.users.filter((u) => u.is_authorized);
  if (owners.length > 1) {
    problems.push(`${owners.length} Telegram accounts were connected to the old app. Only files found in the account you are signed in with are imported.`);
  }

  const valid = new Map();
  for (const f of old.folders) {
    if (UUID.test(f.id)) valid.set(f.id, f);
    else problems.push(`Folder "${f.name}" has an unusable id and is skipped; its files go to the top of the drive.`);
  }
  const folders = [];
  const state = new Map();
  const visit = (f) => {
    if (state.get(f.id) === 'done') return true;
    if (state.get(f.id) === 'open') return false; // a loop
    state.set(f.id, 'open');
    let parent = f.parent_id || null;
    if (parent && !valid.has(parent)) {
      problems.push(`Folder "${f.name}": its parent no longer exists, moved to the top of the drive.`);
      parent = null;
    } else if (parent && !visit(valid.get(parent))) {
      problems.push(`Folder "${f.name}": folders contain each other, moved to the top of the drive.`);
      parent = null;
    }
    folders.push({ id: f.id, parent_id: parent, name: cleanName(f.name), created_at: parseOldDate(f.created_at) });
    state.set(f.id, 'done');
    return true;
  };
  for (const f of valid.values()) visit(f);

  const files = [];
  const messages = new Set();
  for (const f of old.files) {
    const messageId = Number(f.telegram_message_id);
    if (!UUID.test(f.id) || !Number.isSafeInteger(messageId) || messageId < 1) {
      problems.push(`File "${f.name}" has no usable Telegram message and is skipped.`);
      continue;
    }
    if (messages.has(messageId)) {
      problems.push(`File "${f.name}" is a second entry for the same Telegram message and is skipped.`);
      continue;
    }
    messages.add(messageId);
    let folder = f.folder_id || null;
    if (folder && !valid.has(folder)) {
      problems.push(`File "${f.name}": its folder no longer exists, moved to the top of the drive.`);
      folder = null;
    }
    files.push({
      id: f.id, folder_id: folder, name: cleanName(f.name), original_name: f.name, size: Number(f.size) || 0,
      mime_type: f.mime_type || null, uploaded_by: f.uploaded_by || 'Owner', created_at: parseOldDate(f.created_at), message_id: messageId,
    });
  }

  const notes = [];
  for (const n of old.notes) {
    if (!UUID.test(n.id)) {
      problems.push(`Note "${n.title}" has an unusable id and is skipped.`);
      continue;
    }
    notes.push({
      id: n.id, title: ([...String(n.title ?? '').trim()].slice(0, 80).join('') || 'Untitled note'), body: [...String(n.body ?? '')].slice(0, 4000).join(''),
      color: NOTE_COLORS.has(n.color) ? n.color : 'yellow', author: n.created_by || 'Owner',
      created_at: parseOldDate(n.created_at), updated_at: parseOldDate(n.updated_at ?? n.created_at),
    });
  }
  if (old.files.length > 0 && files.length === 0) blockers.push('No usable files were found.');
  return { folders, files, notes, problems, blockers };
}

/**
 * Compares a planned file with the Telegram message it points at.
 * @param found { location, caption } or null when there is no such message
 */
export function checkFile(file, found) {
  if (!found?.location) return { ok: false, reason: 'not found in Saved Messages' };
  // The old app used the file name as caption. A different one means this id belongs to something else.
  if ((found.caption ?? '').trim() !== String(file.original_name).trim()) return { ok: false, reason: 'the Telegram message is a different file' };
  if (found.location.compressedPhoto) return { ok: true, size: found.location.size, mime_type: 'image/jpeg', compressed: true };
  if (found.location.size !== file.size) return { ok: false, reason: `size differs: ${file.size} recorded, ${found.location.size} in Telegram` };
  return { ok: true, size: file.size, mime_type: file.mime_type, compressed: false };
}
