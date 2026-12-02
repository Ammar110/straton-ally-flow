import { MailError } from './errors.js';

// IMAP work for one signed-in connection. Every function takes an ImapFlow
// client from the pool; nothing here knows about Flow users.

const TEXT_BYTES = 1536 * 1024;
const INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
const INLINE_TOTAL_BYTES = 8 * 1024 * 1024;
export const PAGE_SIZE = 50;

const ROLE_BY_USE = {
  '\\Inbox': 'inbox',
  '\\Drafts': 'drafts',
  '\\Sent': 'sent',
  '\\Archive': 'archive',
  '\\Junk': 'spam',
  '\\Trash': 'trash',
};
export const ROLE_ORDER = ['inbox', 'drafts', 'sent', 'archive', 'spam', 'trash'];
/** Folder names used when a server has no folder for a role yet. */
const ROLE_NAMES = { drafts: 'Drafts', sent: 'Sent', archive: 'Archive', spam: 'Junk', trash: 'Trash' };
/** Gmail views of other folders; listing them would show every message twice. */
const HIDDEN_USES = new Set(['\\Flagged', '\\Important']);

const flagsOf = (msg) => (msg.flags instanceof Set ? msg.flags : new Set(msg.flags ?? []));
const isoDate = (value) => (value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : null);
const address = (entry) => (entry ? { name: entry.name || '', address: entry.address || '' } : null);
const addresses = (list) => (Array.isArray(list) ? list.map(address).filter((a) => a.address || a.name) : []);

/** The folders worth showing, with roles, sorted the way people expect. */
export function shapeFolders(list) {
  const folders = [];
  let allMail = null;
  for (const entry of list) {
    const flags = entry.flags instanceof Set ? entry.flags : new Set(entry.flags ?? []);
    if (flags.has('\\Noselect') || flags.has('\\NonExistent')) continue;
    if (HIDDEN_USES.has(entry.specialUse)) continue;
    const folder = {
      path: entry.path,
      name: entry.path.toUpperCase() === 'INBOX' ? 'Inbox' : entry.name,
      delimiter: entry.delimiter ?? '/',
      role: entry.path.toUpperCase() === 'INBOX' ? 'inbox' : ROLE_BY_USE[entry.specialUse] ?? null,
      unread: entry.status?.unseen ?? 0,
      total: entry.status?.messages ?? 0,
      uidNext: entry.status?.uidNext ?? null,
    };
    if (entry.specialUse === '\\All') {
      allMail = folder;
      continue;
    }
    folders.push(folder);
  }
  // Gmail has no Archive folder: archiving there means "All Mail".
  if (allMail) {
    if (!folders.some((f) => f.role === 'archive')) allMail.role = 'archive';
    folders.push(allMail);
  }
  // One folder per role; a second "Sent" is just a custom folder.
  const seen = new Set();
  for (const folder of folders) {
    if (!folder.role) continue;
    if (seen.has(folder.role)) folder.role = null;
    else seen.add(folder.role);
  }
  const rank = (f) => (f.role ? ROLE_ORDER.indexOf(f.role) : ROLE_ORDER.length);
  return folders.sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
}

export async function listFolders(client) {
  const list = await client.list({ statusQuery: { messages: true, unseen: true, uidNext: true } });
  return shapeFolders(list);
}

/** The path of the folder for a role, created when the server has none. */
export async function roleFolder(client, role, { create = true } = {}) {
  const folders = shapeFolders(await client.list());
  const found = folders.find((f) => f.role === role);
  if (found) return found.path;
  const name = ROLE_NAMES[role];
  if (!name) throw new MailError(400, 'bad_folder', 'That folder does not exist.');
  const byName = folders.find((f) => f.name.toLowerCase() === name.toLowerCase() || (role === 'spam' && f.name.toLowerCase() === 'spam'));
  if (byName) return byName.path;
  if (!create) return null;
  const prefix = client.namespace?.prefix ?? '';
  const created = await client.mailboxCreate(`${prefix}${name}`);
  return created.path;
}

/** IMAP SEARCH criteria for the list's search box and filters. */
export function searchCriteria({ query, filter, from, to, subject, since, before, gmail = false } = {}) {
  const criteria = {};
  if (filter === 'unread') criteria.seen = false;
  if (filter === 'starred') criteria.flagged = true;
  const term = (value) => String(value ?? '').replace(/[\r\n"\\]+/g, ' ').trim().slice(0, 200);
  if (from) criteria.from = term(from);
  if (to) criteria.to = term(to);
  if (subject) criteria.subject = term(subject);
  if (since) criteria.since = since;
  if (before) criteria.before = before;
  const q = term(query);
  if (q) {
    if (gmail) criteria.gmraw = q;
    else criteria.or = [{ subject: q }, { from: q }, { to: q }, { body: q }];
  }
  return Object.keys(criteria).length > 0 ? criteria : null;
}

/**
 * Some servers refuse FROM/TO searches for text that isn't an address. Then
 * subject and body are searched, then the subject alone.
 */
async function searchWithFallback(client, criteria) {
  const result = await client.search(criteria, { uid: true });
  if (result !== false || !criteria.or) return result || [];
  const { or, ...rest } = criteria;
  const q = or[0].subject;
  for (const fallback of [{ ...rest, or: [{ subject: q }, { body: q }] }, { ...rest, subject: q }]) {
    const uids = await client.search(fallback, { uid: true });
    if (uids !== false) return uids;
  }
  throw new MailError(400, 'search_failed', 'The mail server could not search for this. Try other words.');
}

function leafInfo(node) {
  const type = String(node.type ?? 'application/octet-stream').toLowerCase();
  const filename = node.dispositionParameters?.filename || node.parameters?.name || '';
  return {
    part: node.part || '1',
    type,
    filename,
    disposition: String(node.disposition ?? '').toLowerCase(),
    contentId: node.id ? String(node.id).replace(/^<|>$/g, '') : '',
    encoding: String(node.encoding ?? '').toLowerCase(),
    charset: node.parameters?.charset ?? '',
    encodedSize: node.size ?? 0,
    // Encoded size; base64 is a third larger than the file.
    size: node.encoding === 'base64' ? Math.floor((node.size ?? 0) * 0.75) : node.size ?? 0,
  };
}

export function decodeQuotedPrintable(raw) {
  const text = Buffer.isBuffer(raw) ? raw.toString('latin1') : String(raw);
  const clean = text.replace(/=\r?\n/g, '');
  const out = Buffer.alloc(clean.length);
  let n = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const hex = clean.slice(i + 1, i + 3);
    if (clean[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      out[n++] = Number.parseInt(hex, 16);
      i += 2;
    } else {
      out[n++] = clean.charCodeAt(i) & 0xff;
    }
  }
  return out.subarray(0, n);
}

/** Undoes base64 or quoted-printable, as BODYSTRUCTURE says the part was sent. */
export function decodeTransfer(raw, encoding) {
  if (encoding === 'base64') return Buffer.from(raw.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (encoding === 'quoted-printable') return decodeQuotedPrintable(raw);
  return raw;
}

export function decodeText(buffer, charset) {
  const label = String(charset || 'utf-8').trim().toLowerCase().replace(/^"|"$/g, '');
  try {
    return new TextDecoder(label).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

/** Which parts are the text, which are attachments, which are pictures in the text. */
export function describeParts(structure) {
  const found = { html: null, text: null, inline: [], attachments: [] };
  const walk = (node) => {
    if (!node) return;
    if (Array.isArray(node.childNodes) && node.childNodes.length > 0 && String(node.type).startsWith('multipart/')) {
      node.childNodes.forEach(walk);
      return;
    }
    const leaf = leafInfo(node);
    const attached = leaf.disposition === 'attachment';
    if (!attached && !leaf.filename && leaf.type === 'text/html' && !found.html) found.html = leaf;
    else if (!attached && !leaf.filename && leaf.type === 'text/plain' && !found.text) found.text = leaf;
    else if (!attached && leaf.contentId && leaf.type.startsWith('image/')) found.inline.push(leaf);
    else if (attached || leaf.filename || !leaf.type.startsWith('text/')) {
      found.attachments.push({
        part: leaf.part,
        filename: leaf.filename || (leaf.type === 'message/rfc822' ? 'message.eml' : `attachment-${leaf.part}`),
        type: leaf.type,
        size: leaf.size,
        encoding: leaf.encoding,
        encodedSize: leaf.encodedSize,
      });
    }
  };
  walk(structure);
  return found;
}

export function hasAttachments(structure) {
  return describeParts(structure).attachments.length > 0;
}

function summary(msg, { gmail = false } = {}) {
  const flags = flagsOf(msg);
  const env = msg.envelope ?? {};
  return {
    uid: msg.uid,
    seen: flags.has('\\Seen'),
    flagged: flags.has('\\Flagged'),
    answered: flags.has('\\Answered'),
    draft: flags.has('\\Draft'),
    from: address(env.from?.[0]) ?? address(env.sender?.[0]),
    to: addresses(env.to),
    cc: addresses(env.cc),
    subject: env.subject ?? '',
    date: isoDate(env.date) ?? isoDate(msg.internalDate),
    size: msg.size ?? 0,
    attachments: msg.bodyStructure ? hasAttachments(msg.bodyStructure) : false,
    messageId: env.messageId ?? null,
    threadId: gmail ? msg.threadId ?? null : null,
  };
}

const LIST_FIELDS = { uid: true, flags: true, envelope: true, internalDate: true, size: true, bodyStructure: true, threadId: true };

/** One page of a folder, newest first. */
export async function listMessages(client, path, { page = 0, query, filter, pageSize = PAGE_SIZE } = {}) {
  const gmail = client.capabilities?.has?.('X-GM-EXT-1') ?? false;
  const lock = await client.getMailboxLock(path);
  try {
    const exists = client.mailbox?.exists ?? 0;
    const criteria = searchCriteria({ query, filter, gmail });
    const messages = [];
    let total;
    if (!criteria) {
      total = exists;
      const end = exists - page * pageSize;
      if (end >= 1) {
        const start = Math.max(1, end - pageSize + 1);
        for await (const msg of client.fetch(`${start}:${end}`, LIST_FIELDS)) messages.push(summary(msg, { gmail }));
      }
    } else {
      const uids = (await searchWithFallback(client, criteria)).sort((a, b) => b - a);
      total = uids.length;
      const slice = uids.slice(page * pageSize, (page + 1) * pageSize);
      if (slice.length > 0) {
        for await (const msg of client.fetch(slice.join(','), LIST_FIELDS, { uid: true })) messages.push(summary(msg, { gmail }));
      }
    }
    messages.sort((a, b) => b.uid - a.uid);
    return { messages, total, page, pageSize, hasMore: (page + 1) * pageSize < total, uidNext: client.mailbox?.uidNext ?? null };
  } finally {
    lock.release();
  }
}

/**
 * The decoded bytes of one part. The part is fetched as sent and decoded here,
 * from BODYSTRUCTURE: some servers answer the part's own MIME header wrongly.
 */
async function readPart(client, uid, leaf, maxEncodedBytes) {
  if (leaf.encodedSize > maxEncodedBytes) throw new MailError(413, 'too_large', 'This part of the message is too large to open here.');
  const msg = await client.fetchOne(String(uid), { uid: true, bodyParts: [leaf.part] }, { uid: true });
  const raw = msg?.bodyParts?.get(leaf.part) ?? msg?.bodyParts?.get(leaf.part.toLowerCase());
  if (!raw) throw new MailError(404, 'not_found', 'This part of the message is no longer here.');
  return decodeTransfer(Buffer.isBuffer(raw) ? raw : Buffer.from(raw), leaf.encoding);
}

async function readTextPart(client, uid, leaf) {
  if (leaf.encodedSize > TEXT_BYTES * 2) return null;
  return decodeText(await readPart(client, uid, leaf, TEXT_BYTES * 2), leaf.charset);
}

function parseReferences(headers) {
  const text = Buffer.isBuffer(headers) ? headers.toString('utf8') : String(headers ?? '');
  return [...text.matchAll(/<[^<>\s]+>/g)].map((m) => m[0]).slice(-30);
}

/** A whole message: text, attachments, and pictures shown in the text. */
export async function getMessage(client, path, uid, { markSeen = true } = {}) {
  const gmail = client.capabilities?.has?.('X-GM-EXT-1') ?? false;
  const lock = await client.getMailboxLock(path);
  try {
    const msg = await client.fetchOne(String(uid), { ...LIST_FIELDS, headers: ['references', 'reply-to'] }, { uid: true });
    if (!msg) throw new MailError(404, 'not_found', 'This message is no longer here. It may have been moved or deleted.');
    const parts = describeParts(msg.bodyStructure);
    const html = parts.html ? await readTextPart(client, uid, parts.html) : null;
    const text = parts.text ? await readTextPart(client, uid, parts.text) : null;

    let shownHtml = html;
    const attachments = [...parts.attachments];
    let inlineBytes = 0;
    for (const image of parts.inline) {
      const pattern = new RegExp(`cid:${image.contentId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'gi');
      const used = shownHtml && pattern.test(shownHtml);
      if (used && image.size <= INLINE_IMAGE_BYTES && inlineBytes + image.size <= INLINE_TOTAL_BYTES) {
        const data = await readPart(client, uid, image, INLINE_IMAGE_BYTES * 2);
        inlineBytes += data.length;
        shownHtml = shownHtml.replace(pattern, `data:${image.type};base64,${data.toString('base64')}`);
      } else if (!used) {
        attachments.push({ part: image.part, filename: image.filename || `image-${image.part}`, type: image.type, size: image.size, encoding: image.encoding, encodedSize: image.encodedSize });
      }
    }

    const flags = flagsOf(msg);
    if (markSeen && !flags.has('\\Seen')) {
      await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
      flags.add('\\Seen');
    }
    const env = msg.envelope ?? {};
    return {
      ...summary({ ...msg, flags }, { gmail }),
      bcc: addresses(env.bcc),
      replyTo: addresses(env.replyTo),
      inReplyTo: env.inReplyTo ?? null,
      references: parseReferences(msg.headers),
      html: shownHtml,
      text,
      tooLarge: Boolean((parts.html && html === null) || (parts.text && text === null)),
      attachments: attachments.map(({ part, filename, type, size }) => ({ part, filename, type, size })),
      folder: path,
    };
  } finally {
    lock.release();
  }
}

/**
 * Other messages of the same conversation in these folders, oldest first.
 * Gmail knows its threads; elsewhere they are found by Message-ID headers.
 */
export async function findThread(client, folders, message, { limit = 20 } = {}) {
  const gmail = client.capabilities?.has?.('X-GM-EXT-1') ?? false;
  const ids = [...new Set([...(message.references ?? []), message.inReplyTo, message.messageId].filter(Boolean))].slice(-15);
  const results = [];
  for (const path of folders) {
    const lock = await client.getMailboxLock(path);
    try {
      let uids = [];
      if (gmail && message.threadId) {
        uids = (await client.search({ threadId: message.threadId }, { uid: true })) || [];
      } else if (ids.length > 0) {
        const or = ids.flatMap((id) => [{ header: { 'message-id': id } }, { header: { references: id } }]);
        uids = (await client.search(or.length === 1 ? or[0] : { or }, { uid: true })) || [];
      }
      const wanted = uids.filter((uid) => !(path === message.folder && uid === message.uid)).slice(-limit);
      if (wanted.length > 0) {
        for await (const msg of client.fetch(wanted.join(','), LIST_FIELDS, { uid: true })) {
          results.push({ ...summary(msg, { gmail }), folder: path });
        }
      }
    } finally {
      lock.release();
    }
  }
  const unique = new Map();
  for (const item of results) unique.set(item.messageId || `${item.folder}:${item.uid}`, item);
  return [...unique.values()].sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(-limit);
}

export async function setFlags(client, path, uids, { seen, flagged }) {
  const lock = await client.getMailboxLock(path);
  try {
    const range = uids.join(',');
    const add = [];
    const remove = [];
    if (seen === true) add.push('\\Seen');
    if (seen === false) remove.push('\\Seen');
    if (flagged === true) add.push('\\Flagged');
    if (flagged === false) remove.push('\\Flagged');
    if (add.length) await client.messageFlagsAdd(range, add, { uid: true });
    if (remove.length) await client.messageFlagsRemove(range, remove, { uid: true });
  } finally {
    lock.release();
  }
}

export async function moveMessages(client, path, uids, destination) {
  if (destination === path) return;
  const lock = await client.getMailboxLock(path);
  try {
    const moved = await client.messageMove(uids.join(','), destination, { uid: true });
    if (!moved) throw new MailError(409, 'move_failed', 'The messages could not be moved. They may already be gone.');
  } finally {
    lock.release();
  }
}

/** Into Trash, or gone for good when they are already in Trash or Spam. */
export async function deleteMessages(client, path, uids) {
  const trash = await roleFolder(client, 'trash');
  const spam = await roleFolder(client, 'spam', { create: false });
  if (path === trash || path === spam) {
    const lock = await client.getMailboxLock(path);
    try {
      await client.messageDelete(uids.join(','), { uid: true });
    } finally {
      lock.release();
    }
    return { permanent: true };
  }
  await moveMessages(client, path, uids, trash);
  return { permanent: false };
}

/** Copies messages into another folder, keeping the originals where they are. */
export async function copyMessages(client, path, uids, destination) {
  if (destination === path) return;
  const lock = await client.getMailboxLock(path);
  try {
    const copied = await client.messageCopy(uids.join(','), destination, { uid: true });
    if (!copied) throw new MailError(409, 'copy_failed', 'The messages could not be copied. They may already be gone.');
  } finally {
    lock.release();
  }
}

/** A whole message as it arrived, to forward it as an attachment or to print it. */
export async function readRawMessage(client, path, uid, maxBytes = 40 * 1024 * 1024) {
  const lock = await client.getMailboxLock(path);
  try {
    const msg = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
    if (!msg?.source) throw new MailError(404, 'not_found', 'This message is no longer here.');
    const raw = Buffer.isBuffer(msg.source) ? msg.source : Buffer.from(msg.source);
    if (raw.length > maxBytes) throw new MailError(413, 'too_large', 'This message is too large to copy in full.');
    return raw;
  } finally {
    lock.release();
  }
}

export async function appendMessage(client, path, raw, flags = []) {
  const result = await client.append(path, raw, flags);
  return { uid: result?.uid ?? null, path };
}

/** The attachments of one message, in order: to point a saved draft's files at the new copy. */
export async function attachmentsOf(client, path, uid) {
  const lock = await client.getMailboxLock(path);
  try {
    const msg = await client.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true });
    return msg ? describeParts(msg.bodyStructure).attachments.map(({ part, filename, type, size }) => ({ part, filename, type, size })) : [];
  } finally {
    lock.release();
  }
}

/** Removes one message for good (an old copy of a draft). */
export async function expungeMessage(client, path, uid) {
  const lock = await client.getMailboxLock(path);
  try {
    await client.messageDelete(String(uid), { uid: true });
  } finally {
    lock.release();
  }
}

const ATTACHMENT_ENCODED_BYTES = 55 * 1024 * 1024;

/** One attachment, decoded, with its type and name. */
export async function readAttachment(client, path, uid, part, maxBytes = ATTACHMENT_ENCODED_BYTES) {
  const lock = await client.getMailboxLock(path);
  try {
    const msg = await client.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true });
    if (!msg) throw new MailError(404, 'not_found', 'This message is no longer here.');
    const parts = describeParts(msg.bodyStructure);
    const known = [...parts.attachments, ...parts.inline].find((p) => p.part === part);
    if (!known) throw new MailError(404, 'not_found', 'This attachment is no longer here.');
    if (known.size > maxBytes) throw new MailError(413, 'too_large', 'The attachments are too large. The limit is 25 MB to send and 40 MB to download.');
    const content = await readPart(client, uid, known, ATTACHMENT_ENCODED_BYTES);
    return { filename: known.filename || `attachment-${part}`, contentType: known.type, content };
  } finally {
    lock.release();
  }
}

const FOLDER_NAME = /^[^\r\n\0*%"\\]{1,100}$/;

export async function createFolder(client, name, parent) {
  const clean = String(name ?? '').trim();
  if (!FOLDER_NAME.test(clean)) throw new MailError(400, 'bad_name', 'Folder names can be up to 100 characters, without * % " or \\.');
  const prefix = client.namespace?.prefix ?? '';
  const path = parent ? [parent, clean] : `${prefix}${clean}`;
  const created = await client.mailboxCreate(path);
  return { path: created.path };
}

export async function renameFolder(client, path, name) {
  const clean = String(name ?? '').trim();
  if (!FOLDER_NAME.test(clean)) throw new MailError(400, 'bad_name', 'Folder names can be up to 100 characters, without * % " or \\.');
  const folder = shapeFolders(await client.list()).find((f) => f.path === path);
  if (!folder) throw new MailError(404, 'not_found', 'This folder no longer exists.');
  if (folder.role) throw new MailError(400, 'protected_folder', `${folder.name} cannot be renamed.`);
  const parentPath = path.includes(folder.delimiter) ? path.slice(0, path.lastIndexOf(folder.delimiter) + 1) : '';
  const renamed = await client.mailboxRename(path, `${parentPath}${clean}`);
  return { path: renamed.newPath };
}

export async function deleteFolder(client, path) {
  const folder = shapeFolders(await client.list()).find((f) => f.path === path);
  if (!folder) throw new MailError(404, 'not_found', 'This folder no longer exists.');
  if (folder.role) throw new MailError(400, 'protected_folder', `${folder.name} cannot be deleted.`);
  await client.mailboxDelete(path);
}
