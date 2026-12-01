import { randomUUID } from 'node:crypto';
import express from 'express';
import { CHUNK_BYTES, TELEGRAM_PART_BYTES } from './config.js';
import { cipherAt, hashDrivePassword, newFileKey, randomInt64, sha256Hex, signTicket, unwrapFileKey, verifyDrivePassword, verifyTicket, wrapFileKey } from './crypto.js';
import { PartsLostError } from './errors.js';
import { contentDisposition, createByteCache, createQueue, createRateLimiter, createSlots, inlineType, parseRange } from './http.js';
import { LegacyError, MAX_DATABASE_BYTES, createLegacyImport } from './legacy.js';
import { purgeOnce } from './purge.js';
import { StoreError } from './store.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHARE_TOKEN = /^[0-9a-f]{64}$/;
/** Long enough to watch a video. Access is checked again on every request. */
const TICKET_MS = 6 * 60 * 60 * 1000;
const UPLOAD_SLOTS_PER_USER = 3;
const UPLOAD_SLOTS_TOTAL = 12;
const DOWNLOADS = { perKey: 8, total: 40, maxWaiting: 400, waitMs: 45_000 };
/** Images come and go quickly; give them their own lane so long downloads can't block them. */
const IMAGES = { perKey: 12, total: 24, maxWaiting: 800, waitMs: 45_000 };
const ATTACHMENT_KINDS = new Set(['chat', 'task', 'work_chat', 'work_task', 'avatar', 'logo']);
/** Images up to this size are kept in memory after the first view, 64 MB in all. */
const CACHED_IMAGE_BYTES = 2 * 1024 * 1024;
const MEDIA_PIECE_BYTES = 4 * 1024 * 1024;
const PUBLIC_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_CACHE_BYTES = 64 * 1024 * 1024;

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function requireUuid(value, what) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new HttpError(400, `${what} is not valid`);
  return value;
}

/**
 * Ticket expiry, the same for everything issued within one window. The URL of
 * an image therefore stays the same, and the browser can cache it.
 */
const ticketExpiry = (now = Date.now()) => (Math.floor(now / TICKET_MS) + 2) * TICKET_MS;

/** Holds a concurrency slot until the response ends. */
function slotGuard(perKey, total, keyOf, message) {
  return (req, res, next) => {
    const key = keyOf(req);
    if (!total.take('all')) return next(new HttpError(503, message));
    if (!perKey.take(key)) {
      total.release('all');
      return next(new HttpError(429, message));
    }
    res.once('close', () => {
      perKey.release(key);
      total.release('all');
    });
    next();
  };
}

/** Response headers every drive answer has, and permission for a website hosted elsewhere. */
export function commonHeaders(allowedOrigins = []) {
  return (req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // A website hosted elsewhere. Access is by Bearer token or signed link, never by cookie.
    const { origin } = req.headers;
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Range');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
        res.setHeader('Access-Control-Max-Age', '600');
        return res.sendStatus(204);
      }
    }
    next();
  };
}

export function createDriveRouter({ config, telegram, store, log = console }) {
  const router = express.Router();
  const { allowedOrigins = [] } = config;
  /** Files may only be embedded by Flow itself, wherever the website is hosted. */
  const resourcePolicy = allowedOrigins.length > 0 ? 'cross-origin' : 'same-origin';
  const frameAncestors = `frame-ancestors ${["'self'", ...allowedOrigins].join(' ')}`;
  router.use(commonHeaders(allowedOrigins));

  if (!config.enabled) {
    const error = config.form
      ? "File storage isn't connected yet. An admin can connect it under Drive, Storage connection."
      : "The shared drive isn't set up on this server.";
    router.use((req, res) => res.status(503).json({ error, enabled: false }));
    return router;
  }

  const json = express.json({ limit: '16kb' });
  const uploadSlots = slotGuard(
    createSlots(UPLOAD_SLOTS_PER_USER), createSlots(UPLOAD_SLOTS_TOTAL), (req) => req.userId, 'Too many uploads at once. Retrying shortly.',
  );
  const downloads = createQueue(DOWNLOADS);
  const images = createQueue(IMAGES);
  /** Waits for a place and keeps it until the response ends. */
  async function takeTurn(queue, req, res) {
    if (!(await queue.acquire(req.slotKey))) throw new HttpError(503, 'Too many downloads at once. Try again shortly.');
    if (res.destroyed) {
      queue.release(req.slotKey);
      return false;
    }
    res.once('close', () => queue.release(req.slotKey));
    return true;
  }
  const imageCache = createByteCache(IMAGE_CACHE_BYTES);
  const imageLoads = new Map();
  const publicImageLimit = createRateLimiter({ limit: 3000, windowMs: 10 * 60_000 });
  const shareLimit = createRateLimiter({ limit: 120, windowMs: 10 * 60_000 });
  const legacyImportLimit = createRateLimiter({ limit: 10, windowMs: 15 * 60_000 });
  /** Uploads being worked on right now: one request at a time per upload. */
  const busy = new Set();

  const signedIn = wrap(async (req, res, next) => {
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    const userId = match ? await store.userId(match[1]) : null;
    if (!userId) throw new HttpError(401, 'Please sign in again.');
    req.userId = userId;
    next();
  });

  async function exclusive(id, work) {
    if (busy.has(id)) throw new HttpError(409, 'This upload is already in progress.');
    busy.add(id);
    try {
      return await work();
    } finally {
      busy.delete(id);
    }
  }

  async function getUpload(req) {
    const id = requireUuid(req.params.id, 'Upload');
    const upload = await store.rpc('drive_server_get_upload', { _user_id: req.userId, _id: id });
    if (!upload) throw new HttpError(404, 'Upload not found.');
    return {
      ...upload,
      size: Number(upload.size_bytes),
      totalChunks: Math.ceil(Number(upload.size_bytes) / upload.chunk_bytes),
      totalParts: Math.ceil(Number(upload.size_bytes) / TELEGRAM_PART_BYTES),
    };
  }

  // ---------------------------------------------------------------- status
  router.get('/status', signedIn, wrap(async (req, res) => {
    let limit = config.maxFileBytes;
    try {
      limit = Math.min(limit, await telegram.maxBytes());
    } catch (error) {
      log.error('Drive: Telegram is not connected:', error.message);
    }
    res.json({ enabled: true, connected: telegram.status().connected, maxFileBytes: limit, chunkBytes: CHUNK_BYTES });
  }));

  router.get('/health', signedIn, wrap(async (req, res) => {
    const admin = await store.rpc('has_role', { _user_id: req.userId, _role: 'admin' });
    if (!admin) throw new HttpError(403, 'Only admins can see this.');
    await telegram.ready().catch(() => {});
    res.json(telegram.status());
  }));

  // -------------------------------------------------------- department security
  router.post('/drives/:id/password', signedIn, json, wrap(async (req, res) => {
    const id = requireUuid(req.params.id, 'Drive');
    const { password, scope } = req.body ?? {};
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      throw new HttpError(400, 'Use a password between 8 and 128 characters.');
    }
    if (scope !== 'open' && scope !== 'edit') throw new HttpError(400, 'Choose whether the password protects opening or editing.');
    const hash = await hashDrivePassword(password);
    await store.rpc('drive_server_set_password', { _user_id: req.userId, _drive_id: id, _hash: hash, _scope: scope });
    res.json({ scope });
  }));

  router.delete('/drives/:id/password', signedIn, wrap(async (req, res) => {
    const id = requireUuid(req.params.id, 'Drive');
    await store.rpc('drive_server_set_password', { _user_id: req.userId, _drive_id: id, _hash: null, _scope: null });
    res.json({ removed: true });
  }));

  router.post('/drives/:id/unlock', signedIn, json, wrap(async (req, res) => {
    const id = requireUuid(req.params.id, 'Drive');
    const password = req.body?.password;
    if (typeof password !== 'string' || password.length > 128) throw new HttpError(400, 'Enter the drive password.');
    const stored = await store.rpc('drive_server_begin_unlock', { _user_id: req.userId, _drive_id: id });
    if (stored === 'too many') throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
    if (!stored) throw new HttpError(404, 'This drive is not locked, or you no longer have access.');
    if (!(await verifyDrivePassword(password, stored))) throw new HttpError(401, 'That password is not correct.');
    const until = await store.rpc('drive_server_unlock', { _user_id: req.userId, _drive_id: id, _hash: stored });
    if (!until) throw new HttpError(409, 'The password changed. Try the new password.');
    res.json({ unlockedUntil: until });
  }));

  let purging = null;
  /** Every file that is due, 100 at a time. What fails is tried again by the hourly clean-up. */
  const purgeAll = () => {
    const run = async () => {
      try {
        while ((await purgeOnce({ config, telegram, store, log })) > 0);
      } catch (error) {
        log.error('Drive: emptying the trash stopped:', error?.message ?? error);
      }
    };
    // One at a time. A second one starts after the first, so it sees what was added meanwhile.
    purging = (purging ?? Promise.resolve()).then(run);
    return purging;
  };
  router.post('/drives/:id/empty-trash', signedIn, wrap(async (req, res) => {
    const id = requireUuid(req.params.id, 'Drive');
    const queued = await store.rpc('drive_server_empty_trash', { _user_id: req.userId, _drive_id: id });
    // A large trash takes longer than a web request may, so it goes on after the answer.
    if (queued > 0) void purgeAll();
    res.json({ queued });
  }));

  // -------------------------------------------------------- old drive recovery
  const legacy = createLegacyImport({ telegram, store, log });
  /** Unlike has_role, also says no to an admin who was deactivated. */
  const adminOnly = wrap(async (req, res, next) => {
    if ((await store.rpc('drive_server_is_admin', { _user_id: req.userId })) !== true) throw new HttpError(403, 'Only admins can import the old drive.');
    next();
  });
  router.get('/legacy-import', signedIn, adminOnly, (req, res) => res.json(legacy.status()));
  // The body is telegram_drive.db, or empty to look at Saved Messages alone.
  router.post('/legacy-import/scan', signedIn, adminOnly, express.raw({ type: 'application/octet-stream', limit: MAX_DATABASE_BYTES, inflate: false }), wrap(async (req, res) => {
    if (!legacyImportLimit(req.userId)) throw new HttpError(429, 'Please wait a few minutes before looking again.');
    res.status(202).json(await legacy.scan(Buffer.isBuffer(req.body) && req.body.length > 0 ? req.body : null));
  }));
  router.post('/legacy-import/run', signedIn, adminOnly, json, wrap(async (req, res) => {
    const driveId = requireUuid(req.body?.driveId, 'Drive');
    res.status(202).json(await legacy.run(req.userId, { driveId, photos: req.body?.photos === true }));
  }));

  // ---------------------------------------------------------------- uploads
  router.post('/uploads', signedIn, json, wrap(async (req, res) => {
    const { driveId, folderId = null, kind = 'drive', scopeId, name, size, mimeType = null } = req.body ?? {};
    const isDrive = kind === 'drive';
    if (isDrive) {
      requireUuid(driveId, 'Drive');
      if (folderId !== null) requireUuid(folderId, 'Folder');
    } else {
      if (!ATTACHMENT_KINDS.has(kind)) throw new HttpError(400, 'Unknown kind of file.');
      requireUuid(scopeId, 'Place');
    }
    if (typeof name !== 'string') throw new HttpError(400, 'The file needs a name.');
    if (!Number.isSafeInteger(size) || size < 1) throw new HttpError(400, "Empty files can't be uploaded.");
    if (size > Math.min(config.maxFileBytes, await telegram.maxBytes())) throw new HttpError(413, 'This file is too large.');
    const id = randomUUID();
    await store.rpc(isDrive ? 'drive_server_start_upload' : 'drive_server_start_attachment', {
      _user_id: req.userId, _id: id, _name: name, _size: size,
      ...(isDrive ? { _drive_id: driveId, _folder_id: folderId } : { _kind: kind, _scope_id: scopeId }),
      _mime: typeof mimeType === 'string' ? mimeType : null,
      _chunk_bytes: CHUNK_BYTES, _telegram_file_id: randomInt64(), _random_id: randomInt64(),
      _wrapped_key: wrapFileKey(newFileKey(), config.encryptionKey),
    });
    res.status(201).json({ id, chunkBytes: CHUNK_BYTES, nextChunk: 0, totalChunks: Math.ceil(size / CHUNK_BYTES) });
  }));

  // Where to continue after a lost connection.
  router.get('/uploads/:id', signedIn, wrap(async (req, res) => {
    const upload = await getUpload(req);
    res.json({ id: upload.id, chunkBytes: upload.chunk_bytes, nextChunk: upload.next_chunk, totalChunks: upload.totalChunks, fileId: upload.file_id });
  }));

  // The signed-in check runs before the body is read into memory.
  router.put('/uploads/:id/parts/:n', signedIn, uploadSlots, express.raw({ type: () => true, limit: CHUNK_BYTES, inflate: false }), wrap(async (req, res) => {
    const n = Number(req.params.n);
    if (!/^\d{1,6}$/.test(req.params.n)) throw new HttpError(400, 'Chunk is not valid.');
    const next = await exclusive(req.params.id, async () => {
      const upload = await getUpload(req);
      if (n < upload.next_chunk) return upload.next_chunk; // a retry of something we already have
      if (n !== upload.next_chunk || n >= upload.totalChunks) {
        throw new HttpError(409, 'Unexpected chunk.', { nextChunk: upload.next_chunk });
      }
      const offset = n * upload.chunk_bytes;
      const expected = Math.min(upload.chunk_bytes, upload.size - offset);
      if (!Buffer.isBuffer(req.body) || req.body.length !== expected) throw new HttpError(400, 'The chunk has the wrong size.');
      const data = cipherAt(unwrapFileKey(upload.wrapped_key, config.encryptionKey), offset).update(req.body);

      const firstPart = offset / TELEGRAM_PART_BYTES;
      const parts = Math.ceil(expected / TELEGRAM_PART_BYTES);
      let cursor = 0;
      const worker = async () => {
        while (cursor < parts) {
          const i = cursor;
          cursor += 1;
          await telegram.sendPart({
            fileId: upload.telegram_file_id, part: firstPart + i, totalParts: upload.totalParts, totalBytes: upload.size,
            bytes: data.subarray(i * TELEGRAM_PART_BYTES, (i + 1) * TELEGRAM_PART_BYTES),
          });
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      return store.rpc('drive_server_chunk_done', { _id: upload.id, _chunk: n });
    });
    res.json({ nextChunk: next });
  }));

  router.post('/uploads/:id/complete', signedIn, wrap(async (req, res) => {
    const fileId = await exclusive(req.params.id, async () => {
      const upload = await getUpload(req);
      if (upload.file_id) return upload.file_id;
      if (upload.next_chunk !== upload.totalChunks) {
        throw new HttpError(409, 'The upload is not finished.', { nextChunk: upload.next_chunk });
      }
      if (!upload.message_id) {
        const messageId = await telegram.sendDocument({
          fileId: upload.telegram_file_id, randomId: upload.random_id,
          totalParts: upload.totalParts, totalBytes: upload.size, caption: upload.id,
        });
        await store.rpc('drive_server_upload_sent', { _id: upload.id, _message_id: messageId });
      }
      return store.rpc('drive_server_finish_upload', { _user_id: req.userId, _id: upload.id });
    });
    res.json({ fileId });
  }));

  // ---------------------------------------------------------------- downloads
  async function locateFile(file) {
    const location = await telegram.locate(file.peer, Number(file.message_id));
    if (!location) throw new HttpError(404, 'This file is no longer in storage.');
    return location;
  }

  /** The whole of a small image, decrypted. Concurrent requests share one read. */
  async function loadImage(file) {
    const hit = imageCache.get(file.id);
    if (hit) return hit;
    if (!imageLoads.has(file.id)) {
      const load = (async () => {
        const location = await locateFile(file);
        const cipher = file.wrapped_key ? cipherAt(unwrapFileKey(file.wrapped_key, config.encryptionKey), 0) : null;
        const chunks = [];
        for await (const b of telegram.read({
          peer: file.peer, messageId: Number(file.message_id), location, start: 0, end: location.size - 1,
        })) chunks.push(cipher ? cipher.update(b) : b);
        const bytes = Buffer.concat(chunks);
        imageCache.set(file.id, bytes);
        return bytes;
      })().finally(() => imageLoads.delete(file.id));
      load.catch(() => {});
      imageLoads.set(file.id, load);
    }
    return imageLoads.get(file.id);
  }

  /** Sends a small image from memory, loading it on first use. */
  async function sendImage(req, res, file, type, headers) {
    if (!imageCache.get(file.id) && !(await takeTurn(images, req, res))) return;
    const bytes = await loadImage(file);
    res.status(200).set({
      'Content-Type': type,
      'Content-Length': String(bytes.length),
      'Content-Disposition': contentDisposition('inline', file.name),
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      ...headers,
    });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  }

  async function stream(req, res, file, kind) {
    const type = kind === 'inline' ? inlineType(file.name, file.mime_type) : null;
    if (type?.startsWith('image/') && !req.headers.range && Number(file.size_bytes) <= CACHED_IMAGE_BYTES) {
      return sendImage(req, res, file, type, { 'Cache-Control': 'private, max-age=3600', 'Cross-Origin-Resource-Policy': resourcePolicy });
    }
    if (!(await takeTurn(downloads, req, res))) return;
    const location = await locateFile(file);
    const { size } = location;
    res.setHeader('Content-Type', type ?? 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(type ? 'inline' : 'attachment', file.name));
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cross-Origin-Resource-Policy', resourcePolicy);
    // Chrome's PDF viewer doesn't work inside a CSP sandbox; every other type is locked down.
    res.setHeader('Content-Security-Policy', type === 'application/pdf'
      ? frameAncestors
      : `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'; ${frameAncestors}; sandbox`);

    const range = parseRange(req.headers.range, size);
    if (range === 'invalid') {
      res.setHeader('Content-Range', `bytes */${size}`);
      return res.status(416).end();
    }
    const start = range?.start ?? 0;
    let end = range?.end ?? size - 1;
    // Players ask for "everything from here" and then pause. Answer in pieces, so a channel
    // full of voice and video clips doesn't hold a download slot for each of them.
    if (range && kind === 'inline' && /^(audio|video)\//.test(type ?? '')) end = Math.min(end, start + MEDIA_PIECE_BYTES - 1);
    res.status(range ? 206 : 200);
    if (range) res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    res.setHeader('Content-Length', String(end - start + 1));
    if (req.method === 'HEAD') return res.end();

    const abort = new AbortController();
    res.once('close', () => abort.abort());
    const cipher = file.wrapped_key ? cipherAt(unwrapFileKey(file.wrapped_key, config.encryptionKey), start) : null;
    try {
      for await (const bytes of telegram.read({
        peer: file.peer, messageId: Number(file.message_id), location, start, end, signal: abort.signal,
      })) {
        if (res.destroyed) return;
        if (!res.write(cipher ? cipher.update(bytes) : bytes)) {
          await new Promise((resolve) => {
            const done = () => {
              res.off('drain', done);
              res.off('close', done);
              resolve();
            };
            res.once('drain', done);
            res.once('close', done);
          });
          if (res.destroyed) return;
        }
      }
      res.end();
    } catch (error) {
      if (abort.signal.aborted) return;
      log.error('Drive: download failed:', error.message);
      // Headers are out: cut the connection so the browser sees a failed download, not a short file.
      if (res.headersSent) res.destroy();
      else throw error;
    }
  }

  // A signed link the browser can open directly, so access tokens never appear in URLs.
  router.post('/files/:id/ticket', signedIn, json, wrap(async (req, res) => {
    const id = requireUuid(req.params.id, 'File');
    const kind = req.body?.kind === 'inline' ? 'inline' : 'attachment';
    const file = await store.rpc('drive_server_open_file', { _user_id: req.userId, _file_id: id, _log: kind === 'attachment' });
    if (!file) throw new HttpError(404, 'File not found.');
    const ticket = signTicket({ f: id, u: req.userId, k: kind, exp: ticketExpiry() }, config.signingSecret);
    res.json({ url: `/api/drive/content/${ticket}`, type: inlineType(file.name, file.mime_type) });
  }));

  // Links for a page of attachments at once. Files the caller can't read are left out.
  router.post('/attachments/tickets', signedIn, json, wrap(async (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 200) throw new HttpError(400, 'Give between 1 and 200 files.');
    ids.forEach((id) => requireUuid(id, 'File'));
    const rows = (await store.rpc('drive_server_list_attachments', { _user_id: req.userId, _ids: ids })) ?? [];
    const exp = ticketExpiry();
    const url = (a, k) => `/api/drive/content/${signTicket({ a, u: req.userId, k, exp }, config.signingSecret)}`;
    res.json({
      files: Object.fromEntries(rows.map((f) => [f.id, {
        url: url(f.id, 'inline'), download: url(f.id, 'attachment'), type: inlineType(f.name, f.mime_type),
      }])),
    });
  }));

  router.get('/content/:ticket', wrap(async (req, res) => {
    const ticket = verifyTicket(req.params.ticket, config.signingSecret);
    if (!ticket) throw new HttpError(403, 'This link has expired. Open the file again from the drive.');
    req.slotKey = `u:${ticket.u}`;
    const file = ticket.a
      ? await store.rpc('drive_server_open_attachment', { _user_id: ticket.u, _id: ticket.a })
      : await store.rpc('drive_server_open_file', { _user_id: ticket.u, _file_id: ticket.f, _log: false });
    if (!file) throw new HttpError(404, 'File not found, or you no longer have access.');
    await stream(req, res, file, ticket.k);
  }));

  // ---------------------------------------------------------------- profile photos and company logos
  // Public, as they were in Supabase Storage. A new photo gets a new id.
  router.get('/public/:id', wrap(async (req, res) => {
    if (!publicImageLimit(req.ip)) throw new HttpError(429, 'Too many requests. Try again in a few minutes.');
    req.slotKey = `ip:${req.ip}`;
    const file = UUID.test(req.params.id) ? await store.rpc('drive_server_open_public', { _id: req.params.id }) : null;
    // SVG is safe here: the response's CSP sandbox stops scripts even if it is opened directly.
    const type = file?.mime_type === 'image/svg+xml' ? file.mime_type : file && inlineType(file.name, file.mime_type);
    if (!type?.startsWith('image/') || Number(file.size_bytes) > PUBLIC_IMAGE_BYTES) throw new HttpError(404, 'Image not found.');
    await sendImage(req, res, file, type, { 'Cache-Control': 'public, max-age=86400', 'Cross-Origin-Resource-Policy': 'cross-origin' });
  }));

  // ---------------------------------------------------------------- public share links
  const publicLimit = (req, res, next) => {
    req.slotKey = `ip:${req.ip}`;
    next(shareLimit(req.ip) ? undefined : new HttpError(429, 'Too many requests. Try again in a few minutes.'));
  };
  const openShare = async (token, count) => {
    const share = SHARE_TOKEN.test(token)
      ? await store.rpc('drive_server_open_share', { _token_hash: sha256Hex(token), _count: count })
      : null;
    if (!share) throw new HttpError(404, 'This link is not valid or has expired.');
    return share;
  };

  router.get('/share/:token', publicLimit, wrap(async (req, res) => {
    const share = await openShare(req.params.token, false);
    res.json({ name: share.name, size: Number(share.size_bytes), expiresAt: share.expires_at });
  }));

  router.get('/share/:token/download', publicLimit, wrap(async (req, res) => {
    // Count a download once, not for every range request of a resumed one.
    const firstRequest = req.method === 'GET' && (!req.headers.range || /^bytes=0-/.test(req.headers.range));
    const share = await openShare(req.params.token, firstRequest);
    await stream(req, res, share, 'attachment');
  }));

  // ---------------------------------------------------------------- errors
  router.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  // eslint-disable-next-line no-unused-vars
  router.use((error, req, res, next) => {
    if (res.headersSent) return res.destroy();
    for (const header of ['Content-Disposition', 'Content-Length', 'Content-Range', 'Accept-Ranges']) res.removeHeader(header);
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message, ...error.extra });
    if (error instanceof StoreError || error instanceof LegacyError) return res.status(error.status).json({ error: error.message });
    if (error instanceof PartsLostError) {
      return res.status(410).json({ error: 'Telegram dropped this unfinished upload. Please upload the file again.', restart: true });
    }
    if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'That is too large.' });
    if (error?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
    log.error('Drive: request failed:', error?.message ?? error);
    return res.status(502).json({ error: "The drive couldn't reach its storage. Please try again." });
  });

  return router;
}
