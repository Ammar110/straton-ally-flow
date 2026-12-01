// @vitest-environment node
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Long, tl } from '@mtcute/node';
import { CHUNK_BYTES, TELEGRAM_PART_BYTES, parseKey, readDriveConfig } from './config.js';
import { cipherAt, hashDrivePassword, newFileKey, sha256Hex, signTicket, unwrapFileKey, verifyDrivePassword, verifyTicket, wrapFileKey } from './crypto.js';
import { contentDisposition, createByteCache, createQueue, createRateLimiter, createSlots, inlineType, parseRange } from './http.js';
import { purgeOnce } from './purge.js';
import { createDriveRouter } from './routes.js';
import { StoreError } from './store.js';
import { PartsLostError } from './errors.js';
import { createTelegram, locationOfMessage, sentMessageId } from './telegram.js';

const masterKey = randomBytes(32);

describe('config', () => {
  const env = {
    DRIVE_ENABLED: 'true', TELEGRAM_API_ID: '123', TELEGRAM_API_HASH: 'h', TELEGRAM_SESSION: 's', TELEGRAM_CHANNEL_ID: '555',
    TELEGRAM_CHANNEL_ACCESS_HASH: '-77', DRIVE_SIGNING_SECRET: 'x'.repeat(32), DRIVE_ENCRYPTION_KEY: 'ab'.repeat(32),
    VITE_SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 'k',
  };
  it('is off by default and names what is missing', () => {
    expect(readDriveConfig({})).toEqual({ enabled: false, reason: 'DRIVE_ENABLED is not true', allowedOrigins: [] });
    expect(readDriveConfig({ SOCKET_ALLOWED_ORIGINS: 'https://a.com/, bad,https://b.com' }).allowedOrigins).toEqual(['https://a.com', 'https://b.com']);
    expect(readDriveConfig({ ...env, TELEGRAM_API_HASH: '' }).reason).toBe('Missing: TELEGRAM_API_HASH');
  });
  it('waits for the form when there is no session, needing only the Supabase settings', () => {
    const { VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = env;
    const base = { DRIVE_ENABLED: 'true', VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY };
    expect(readDriveConfig(base)).toMatchObject({ enabled: false, form: true, supabaseUrl: 'http://x', maxFileBytes: 2000 * 1024 * 1024 });
    expect(readDriveConfig({ ...base, SUPABASE_SERVICE_ROLE_KEY: '' })).toMatchObject({ enabled: false, reason: 'Missing: SUPABASE_SERVICE_ROLE_KEY' });
    expect(readDriveConfig({ ...base, DRIVE_ENABLED: '' }).form).toBeUndefined();
  });
  it('accepts a complete setup with defaults', () => {
    expect(readDriveConfig(env)).toMatchObject({ enabled: true, maxFileBytes: 2000 * 1024 * 1024, trashDays: 30 });
  });
  it.each([
    ['DRIVE_ENCRYPTION_KEY', 'short'], ['DRIVE_SIGNING_SECRET', 'short'], ['TELEGRAM_API_ID', 'abc'],
    ['TELEGRAM_CHANNEL_ID', '-100x'], ['TELEGRAM_CHANNEL_ID', '-1'], ['TELEGRAM_CHANNEL_ACCESS_HASH', 'abc'], ['DRIVE_MAX_FILE_MB', '0'], ['DRIVE_TRASH_DAYS', '-1'],
  ])('turns off instead of crashing on a bad %s', (name, value) => {
    expect(readDriveConfig({ ...env, [name]: value }).enabled).toBe(false);
  });
  it('reads keys as hex or base64', () => {
    expect(parseKey(masterKey.toString('hex'), 'K')).toEqual(masterKey);
    expect(parseKey(masterKey.toString('base64'), 'K')).toEqual(masterKey);
  });
});

describe('crypto', () => {
  it('hashes drive passwords with a salt and compares them safely', async () => {
    const one = await hashDrivePassword('correct horse');
    const two = await hashDrivePassword('correct horse');
    expect(one).not.toBe(two);
    expect(await verifyDrivePassword('correct horse', one)).toBe(true);
    expect(await verifyDrivePassword('wrong', one)).toBe(false);
    expect(await verifyDrivePassword('correct horse', 'broken')).toBe(false);
  });
  it('wraps file keys and rejects tampering or a wrong master key', () => {
    const file = newFileKey();
    const wrapped = wrapFileKey(file, masterKey);
    expect(unwrapFileKey(wrapped, masterKey)).toEqual(file);
    expect(() => unwrapFileKey(wrapped, randomBytes(32))).toThrow();
    expect(() => unwrapFileKey(`${wrapped.slice(0, -2)}AA`, masterKey)).toThrow();
  });
  it('decrypts from any offset, including across counter overflow', () => {
    const plain = randomBytes(5000);
    for (const iv of [randomBytes(16), Buffer.alloc(16, 0xff)]) {
      const file = { key: randomBytes(32), iv };
      const secret = cipherAt(file, 0).update(plain);
      expect(secret.equals(plain)).toBe(false);
      for (const at of [0, 1, 15, 16, 17, 1000, 4999]) expect(cipherAt(file, at).update(secret.subarray(at))).toEqual(plain.subarray(at));
    }
  });
  it('accepts only valid, unexpired tickets', () => {
    const secret = 's'.repeat(32);
    const ticket = signTicket({ f: 'a', exp: 1000 }, secret);
    expect(verifyTicket(ticket, secret, 999)).toEqual({ f: 'a', exp: 1000 });
    expect(verifyTicket(ticket, secret, 1000)).toBeNull();
    expect(verifyTicket(ticket, 't'.repeat(32), 1)).toBeNull();
    const forged = `${Buffer.from(JSON.stringify({ f: 'b', exp: 9e15 })).toString('base64url')}.${ticket.split('.')[1]}`;
    expect(verifyTicket(forged, secret, 1)).toBeNull();
    for (const bad of ['', '.', 'a', 'a.b.c', `${ticket}.x`]) expect(verifyTicket(bad, secret, 1)).toBeNull();
  });
});

describe('http helpers', () => {
  it('parses ranges', () => {
    expect(parseRange(undefined, 100)).toBeNull();
    expect(parseRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 });
    expect(parseRange('bytes=90-500', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=-500', 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=100-', 100)).toBe('invalid');
    expect(parseRange('bytes=-0', 100)).toBe('invalid');
    for (const odd of ['bytes=5-2', 'bytes=0-1,5-6', 'bytes=-', 'items=0-1']) expect(parseRange(odd, 100)).toBeNull();
  });
  it('never shows active content inline', () => {
    expect(inlineType('a.html', 'text/html')).toBe('text/plain; charset=utf-8');
    expect(inlineType('a.svg', 'image/svg+xml')).toBeNull();
    expect(inlineType('a.xhtml', 'application/xhtml+xml')).toBeNull();
    expect(inlineType('a.js', 'application/javascript')).toBeNull();
    expect(inlineType('a.html', null)).toBeNull();
    expect(inlineType('a.pdf', 'application/pdf')).toBe('application/pdf');
    expect(inlineType('a.JPG', null)).toBe('image/jpeg');
  });
  it('keeps file names from breaking out of the header', () => {
    const value = contentDisposition('attachment', 'a"\r\nX: y/ü\'.pdf');
    expect(value).not.toMatch(/[\r\n]/);
    expect(value.split('"')).toHaveLength(3);
    expect(value).toContain("filename*=UTF-8''a%22%0D%0AX%3A%20y%2F%C3%BC%27.pdf");
  });
  it('queues instead of failing, fairly per person', async () => {
    const q = createQueue({ perKey: 1, total: 2, maxWaiting: 2, waitMs: 40 });
    expect(await q.acquire('a')).toBe(true);
    const a2 = q.acquire('a');
    expect(await q.acquire('b')).toBe(true); // b isn't held up by a's second request
    const c = q.acquire('c');
    expect(await q.acquire('d')).toBe(false); // queue full
    q.release('b');
    expect(await c).toBe(true);
    expect(await a2).toBe(false); // waited too long
    q.release('a');
    q.release('c');
    expect(await q.acquire('a')).toBe(true);
  });
  it('keeps the cache within its size, dropping the least recently used', () => {
    const cache = createByteCache(10);
    cache.set('a', Buffer.alloc(4));
    cache.set('b', Buffer.alloc(4));
    cache.get('a');
    cache.set('c', Buffer.alloc(4));
    expect([Boolean(cache.get('a')), cache.get('b'), Boolean(cache.get('c')), cache.size]).toEqual([true, null, true, 8]);
    cache.set('huge', Buffer.alloc(11));
    cache.set('a', Buffer.alloc(6));
    expect([cache.get('huge'), cache.size]).toEqual([null, 10]);
  });
  it('limits rates and slots', () => {
    const allow = createRateLimiter({ limit: 2, windowMs: 100 });
    expect([allow('a', 0), allow('a', 1), allow('a', 2), allow('b', 2), allow('a', 100)]).toEqual([true, true, false, true, true]);
    const slots = createSlots(1);
    expect([slots.take('a'), slots.take('a'), slots.take('b')]).toEqual([true, false, true]);
    slots.release('a');
    expect(slots.take('a')).toBe(true);
  });
});

describe('telegram', () => {
  const ref = new Uint8Array([1]);
  const doc = (over = {}) => ({
    _: 'message', id: 9, peerId: { _: 'peerUser', userId: 42 },
    media: { _: 'messageMediaDocument', document: { _: 'document', id: Long.ONE, accessHash: Long.ONE, fileReference: ref, size: 1300000, dcId: 2 } },
    ...over,
  });
  const data = randomBytes(1300000);
  const setup = (handler) => {
    const calls = [];
    const client = {
      importSession: async () => {}, connect: async () => {}, destroy: async () => {}, getMe: async () => ({ id: 42, isPremium: false }),
      call: async (request, options) => {
        calls.push({ request, options });
        return handler(request, options);
      },
    };
    const telegram = createTelegram({ session: 's', channelId: 5, channelAccessHash: '-77' }, { createClient: () => client });
    return { telegram, calls };
  };
  const read = async (telegram, start, end) => {
    const out = [];
    for await (const b of telegram.read({ peer: 'channel', messageId: 9, location: locationOfMessage(doc()), start, end })) out.push(b);
    return Buffer.concat(out);
  };
  const serve = (r) => ({ _: 'upload.file', bytes: data.subarray(r.offset, r.offset + r.limit) });

  it('keeps files in Saved Messages when that is where they go, and nowhere else', async () => {
    let from = 42;
    const calls = [];
    const client = {
      importSession: async () => {}, connect: async () => {}, destroy: async () => {}, getMe: async () => ({ id: 42 }),
      call: async (r) => {
        calls.push(r);
        if (r._ === 'messages.sendMedia') return { _: 'updates', updates: [{ _: 'updateNewMessage', message: { id: 31 } }] };
        return r._ === 'messages.getMessages' ? { messages: [doc({ peerId: { _: 'peerUser', userId: from } })] } : null;
      },
    };
    const t = createTelegram({ session: 's', channelId: 0, channelAccessHash: '0' }, { createClient: () => client });
    expect(t.inSaved).toBe(true);
    expect(await t.sendDocument({ fileId: '1', randomId: '2', totalParts: 1, totalBytes: 5, caption: 'x' })).toBe(31);
    expect(calls[0].peer).toEqual({ _: 'inputPeerSelf' });
    expect(await t.locate('channel', 9)).toMatchObject({ size: 1300000 });
    await t.deleteMessage('channel', 9);
    expect(calls.at(-1)).toMatchObject({ _: 'messages.deleteMessages', id: [9] });
    // An id that belongs to a conversation with somebody must never be read or deleted.
    from = 43;
    const before = calls.length;
    expect(await t.locate('channel', 9)).toBeNull();
    await t.deleteMessage('channel', 9);
    expect(calls.slice(before).map((c) => c._)).toEqual(['messages.getMessages', 'messages.getMessages']);
  });
  it('reads every kind of file in Saved Messages, page by page, and nothing else', async () => {
    const stored = '123e4567-e89b-42d3-a456-426614174000_clip.mp4';
    const at = (id, media, over = {}) => ({ _: 'message', id, date: 1_767_225_600, message: 'c', peerId: { _: 'peerUser', userId: 42 }, media, ...over });
    const file = (mimeType, name) => ({ _: 'messageMediaDocument', document: { _: 'document', size: 9, mimeType, attributes: name ? [{ _: 'documentAttributeVideo' }, { _: 'documentAttributeFilename', fileName: name }] : [] } });
    const photo = { _: 'messageMediaPhoto', photo: { _: 'photo', sizes: [{ _: 'photoSize', type: 'y', size: 77 }] } };
    const first = [
      at(300, file('video/mp4', stored)), at(299, photo), at(298, undefined), at(297, file('audio/mpeg', 'x'), { peerId: { _: 'peerUser', userId: 43 } }),
      at(296, file('audio/mpeg', null), { fwdFrom: {} }), { _: 'messageEmpty', id: 295 },
    ];
    const pages = { 0: first, 295: [at(2, file('application/pdf', 'y'))], 2: [] };
    const { telegram, calls } = setup((r) => (r._ === 'messages.getHistory' ? { messages: pages[r.offsetId] } : null));
    const out = [];
    for await (const page of telegram.savedMessages()) out.push(...page);
    expect(out.map((m) => [m.messageId, m.mimeType, m.storedName, m.size, m.photo, m.forwarded])).toEqual([
      [300, 'video/mp4', stored, 9, false, false], [299, null, null, 77, true, false], [296, 'audio/mpeg', null, 9, false, true], [2, 'application/pdf', 'y', 9, false, false],
    ]);
    expect(out[0].createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(calls.map((c) => [c.request.peer._, c.request.offsetId])).toEqual([['inputPeerSelf', 0], ['inputPeerSelf', 295], ['inputPeerSelf', 2]]);
  });

  it('picks the largest size of a compressed photo', () => {
    const media = { _: 'messageMediaPhoto', photo: { _: 'photo', id: 1, accessHash: 1, fileReference: ref, dcId: 4, sizes: [
      { _: 'photoStrippedSize', type: 'i' }, { _: 'photoSize', type: 'm', size: 100 }, { _: 'photoSizeProgressive', type: 'y', sizes: [10, 900] }] } };
    expect(locationOfMessage({ media })).toMatchObject({ size: 900, dcId: 4, compressedPhoto: true, input: { thumbSize: 'y' } });
    expect(locationOfMessage({ media: { _: 'messageMediaWebPage' } })).toBeNull();
    expect(locationOfMessage(null)).toBeNull();
  });
  it('reads any range exactly, with aligned requests', async () => {
    const { telegram, calls } = setup(serve);
    for (const [a, b] of [[0, data.length - 1], [0, 0], [524287, 524288], [524288, 1048575], [700000, 1299999], [1299999, 1299999]]) {
      expect((await read(telegram, a, b)).equals(data.subarray(a, b + 1))).toBe(true);
    }
    for (const { request } of calls) expect(request.offset % TELEGRAM_PART_BYTES).toBe(0);
  });
  it('follows data center redirects and refreshes expired references', async () => {
    let step = 0;
    const { telegram, calls } = setup((r) => {
      if (r._ === 'channels.getMessages') return { messages: [doc()] };
      step += 1;
      if (step === 1) throw Object.assign(new tl.RpcError(303, 'FILE_MIGRATE_%d'), { newDc: 4 });
      if (step === 2) throw new tl.RpcError(400, 'FILE_REFERENCE_EXPIRED');
      return serve(r);
    });
    expect((await read(telegram, 0, 99)).equals(data.subarray(0, 100))).toBe(true);
    expect(calls.at(-1).options.dcId).toBe(4);
  });
  it('fails loudly when Telegram returns short data', async () => {
    const { telegram } = setup((r) => ({ _: 'upload.file', bytes: data.subarray(r.offset, r.offset + 10) }));
    await expect(read(telegram, 0, 99)).rejects.toThrow('less data');
  });
  it('only accepts Saved Messages for imported files', async () => {
    const other = setup(() => ({ messages: [doc({ peerId: { _: 'peerUser', userId: 7 } })] }));
    expect(await other.telegram.locate('self', 9)).toBeNull();
    await other.telegram.deleteMessage('self', 9);
    expect(other.calls.some((c) => c.request._ === 'messages.deleteMessages')).toBe(false);
    const own = setup(() => ({ messages: [doc()] }));
    expect(await own.telegram.locate('self', 9)).toMatchObject({ size: 1300000 });
  });
  it('uses the right upload method for the file size', async () => {
    const { telegram, calls } = setup(() => true);
    await telegram.sendPart({ fileId: '5', part: 0, totalParts: 1, totalBytes: 100, bytes: ref });
    await telegram.sendPart({ fileId: '-5', part: 3, totalParts: 40, totalBytes: 20 * 1024 * 1024, bytes: ref });
    expect(calls.map((c) => c.request._)).toEqual(['upload.saveFilePart', 'upload.saveBigFilePart']);
    expect(calls[1].request.fileId.toString()).toBe('-5');
  });
  it('finds the message id, also after a duplicate send', async () => {
    const random = Long.fromString('12');
    expect(sentMessageId({ updates: [{ _: 'updateMessageID', randomId: Long.fromString('12'), id: 33 }] }, random)).toBe(33);
    expect(() => sentMessageId({ updates: [] }, random)).toThrow();
    const { telegram } = setup((r) => {
      if (r._ === 'messages.sendMedia') throw new tl.RpcError(500, 'RANDOM_ID_DUPLICATE');
      return { messages: [{ _: 'message', id: 1, message: 'other' }, { _: 'message', id: 77, message: 'cap' }] };
    });
    expect(await telegram.sendDocument({ fileId: '1', randomId: '12', totalParts: 1, totalBytes: 5, caption: 'cap' })).toBe(77);
  });
  it('reports lost parts distinctly', async () => {
    for (const text of ['FILE_PART_%d_MISSING', 'FILE_PARTS_INVALID']) {
      const { telegram } = setup(() => { throw new tl.RpcError(400, text); });
      await expect(telegram.sendDocument({ fileId: '1', randomId: '1', totalParts: 1, totalBytes: 5, caption: 'c' })).rejects.toBeInstanceOf(PartsLostError);
    }
  });
  it('retries connecting after a failure', async () => {
    let n = 0;
    const telegram = createTelegram({ session: 's', channelId: 1, channelAccessHash: '1' }, {
      createClient: () => ({
        importSession: async () => {}, connect: async () => { n += 1; if (n === 1) throw new Error('down'); },
        destroy: async () => {}, getMe: async () => ({ id: 1, isPremium: true }),
      }),
    });
    await expect(telegram.ready()).rejects.toThrow('down');
    expect(telegram.status()).toMatchObject({ connected: false, lastError: 'down' });
    await telegram.ready();
    expect(telegram.status()).toMatchObject({ connected: true, lastError: null });
    expect(await telegram.maxBytes()).toBe(8000 * TELEGRAM_PART_BYTES);
  });
});

describe('routes', () => {
  const config = { enabled: true, allowedOrigins: ['https://site.example'], maxFileBytes: 50 * 1024 * 1024, trashDays: 30, signingSecret: 's'.repeat(32), encryptionKey: masterKey };
  const driveId = randomUUID();
  let base;
  let server;
  let uploads;
  let files;
  let parts;
  let messages;
  let revoked;
  let failSend;
  let reads;
  let rpcCalls;
  let drivePassword;
  let imported;
  let due = 0;
  const store = {
    userId: async (t) => ({ alice: 'alice', bob: 'bob' })[t] ?? null,
    rpc: async (name, a) => {
      rpcCalls.push(name);
      switch (name) {
        case 'has_role': return a._user_id === 'bob';
        case 'drive_server_is_admin': return a._user_id === 'bob' && !revoked.has('bob');
        case 'drive_server_empty_trash':
          if (a._user_id !== 'bob') throw new StoreError('Only admins can empty the trash.', 403);
          due = 250;
          return due;
        case 'drive_server_purge_list': return Array.from({ length: Math.min(due, 100) }, (_, i) => ({ file_id: `f${due - i}`, peer: 'self', message_id: '1' }));
        case 'drive_server_purge_claim': return true;
        case 'drive_server_purge_file':
          due -= 1;
          return null;
        case 'drive_server_stored_purge_list': return [];
        case 'drive_server_cleanup': return null;
        case 'drive_server_set_password':
          if (a._user_id !== 'bob') throw new StoreError('Only admins can set a drive password.', 403);
          drivePassword = a._hash;
          return null;
        case 'drive_server_begin_unlock': return drivePassword;
        case 'drive_server_unlock': return a._hash === drivePassword ? '2026-01-01T08:00:00Z' : null;
        case 'drive_server_import_root':
          if (a._user_id !== 'bob') throw new StoreError('Only admins can import the old drive.', 403);
          return randomUUID();
        case 'drive_server_import_known': return a._ids.includes(82) ? [82] : [];
        case 'drive_server_import':
          imported.push(...a._files);
          return { added: a._files.length, moved: 0, notes: 0 };
        case 'drive_server_start_upload':
          if (a._drive_id !== driveId) throw new StoreError("You can't upload to this drive", 403);
          uploads.set(a._id, { id: a._id, user_id: a._user_id, name: a._name, size_bytes: String(a._size), chunk_bytes: a._chunk_bytes,
            telegram_file_id: a._telegram_file_id, random_id: a._random_id, wrapped_key: a._wrapped_key, mime_type: a._mime, next_chunk: 0, message_id: null, file_id: null });
          return null;
        case 'drive_server_get_upload': { const u = uploads.get(a._id); return u?.user_id === a._user_id ? { ...u } : null; }
        case 'drive_server_chunk_done': uploads.get(a._id).next_chunk = a._chunk + 1; return a._chunk + 1;
        case 'drive_server_upload_sent': uploads.get(a._id).message_id = a._message_id; return null;
        case 'drive_server_finish_upload': {
          const u = uploads.get(a._id);
          u.file_id ??= randomUUID();
          files.set(u.file_id, { id: u.file_id, name: u.name, size_bytes: u.size_bytes, mime_type: u.mime_type, peer: 'channel', message_id: u.message_id, wrapped_key: u.wrapped_key });
          return u.file_id;
        }
        case 'drive_server_open_file': return revoked.has(a._user_id) ? null : files.get(a._file_id) ?? null;
        case 'drive_server_start_attachment':
          if (a._scope_id !== driveId) throw new StoreError("You can't attach files here", 403);
          return store.rpc('drive_server_start_upload', { ...a, _drive_id: driveId });
        case 'drive_server_list_attachments':
          return revoked.has(a._user_id) ? [] : a._ids.filter((id) => files.has(id)).map((id) => files.get(id));
        case 'drive_server_open_attachment': return revoked.has(a._user_id) ? null : files.get(a._id) ?? null;
        case 'drive_server_open_public': return files.get(a._id) ?? null;
        case 'drive_server_open_share': return a._token_hash === sha256Hex('a'.repeat(64)) ? [...files.values()][0] ?? null : null;
        default: throw new Error(`unexpected ${name}`);
      }
    },
  };
  const telegram = {
    ready: async () => ({}), maxBytes: async () => 4000 * TELEGRAM_PART_BYTES, status: () => ({ connected: true }),
    sendPart: async (p) => { parts.set(p.part, Buffer.from(p.bytes)); },
    sendDocument: async ({ totalParts }) => {
      if (failSend) throw failSend;
      messages.set(101, Buffer.concat(Array.from({ length: totalParts }, (_, i) => parts.get(i))));
      return 101;
    },
    locate: async (_, id) => (messages.has(id) ? { size: messages.get(id).length } : null),
    deleteMessage: async () => {},
    async *savedMessages() {
      yield [81, 82].map((messageId) => ({
        messageId, caption: `${messageId}.pdf`, storedName: `123e4567-e89b-42d3-a456-426614174000_${messageId}.pdf`,
        size: messageId, mimeType: 'application/pdf', createdAt: '2026-01-01T00:00:00Z', photo: false, forwarded: false,
      }));
    },
    async *read({ messageId, start, end }) {
      reads += 1;
      const all = messages.get(messageId);
      for (let i = start; i <= end; i += 100_000) yield all.subarray(i, Math.min(i + 100_000, end + 1));
    },
  };
  const req = (path, { as = 'alice', json, ...init } = {}) => fetch(`${base}${path}`, {
    ...init,
    headers: { ...(as ? { Authorization: `Bearer ${as}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
    body: json ? JSON.stringify(json) : init.body,
  });
  const start = (size, over = {}) => req('/uploads', { method: 'POST', json: { driveId, name: 'a.bin', size, ...over } });
  const put = (id, n, body, opts) => req(`/uploads/${id}/parts/${n}`, { method: 'PUT', body, headers: { 'Content-Type': 'application/octet-stream' }, ...opts });
  const upload = async (data, over) => {
    const { id, totalChunks } = await (await start(data.length, over)).json();
    for (let n = 0; n < totalChunks; n += 1) expect((await put(id, n, data.subarray(n * CHUNK_BYTES, (n + 1) * CHUNK_BYTES))).status).toBe(200);
    const done = await req(`/uploads/${id}/complete`, { method: 'POST' });
    expect(done.status).toBe(200);
    return (await done.json()).fileId;
  };
  const ticket = async (fileId, kind = 'attachment') => (await (await req(`/files/${fileId}/ticket`, { method: 'POST', json: { kind } })).json()).url.replace('/api/drive', '');

  beforeAll(async () => {
    const app = express();
    app.use('/off', createDriveRouter({ config: { enabled: false } }));
    app.use('/', createDriveRouter({ config, telegram, store, log: { error: vi.fn(), log: vi.fn() } }));
    server = createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => server.close());
  beforeEach(() => {
    uploads = new Map(); files = new Map(); parts = new Map(); messages = new Map(); revoked = new Set(); failSend = null; rpcCalls = []; reads = 0;
    drivePassword = null; imported = [];
  });

  it('answers 503 when the drive is off', async () => {
    expect((await req('/off/status')).status).toBe(503);
  });
  it('requires sign-in on every private route', async () => {
    const id = randomUUID();
    for (const [m, p] of [['POST', '/attachments/tickets'], ['GET', '/status'], ['GET', '/health'], ['GET', '/legacy-import'], ['POST', '/legacy-import/scan'], ['POST', '/legacy-import/run'], ['POST', `/drives/${id}/password`], ['DELETE', `/drives/${id}/password`], ['POST', `/drives/${id}/unlock`], ['POST', `/drives/${id}/empty-trash`], ['POST', '/uploads'], ['GET', `/uploads/${id}`], ['PUT', `/uploads/${id}/parts/0`], ['POST', `/uploads/${id}/complete`], ['POST', `/files/${id}/ticket`]]) {
      for (const as of [null, 'stranger']) expect((await req(p, { method: m, as })).status, `${m} ${p}`).toBe(401);
    }
    expect(rpcCalls).toEqual([]);
  });
  it('reports health to admins only', async () => {
    expect((await req('/health')).status).toBe(403);
    expect((await req('/health', { as: 'bob' })).status).toBe(200);
  });
  it('lets only admins set a department password and unlocks with the right one', async () => {
    expect((await req(`/drives/${driveId}/password`, { method: 'POST', json: { password: 'password1', scope: 'open' } })).status).toBe(403);
    expect((await req(`/drives/${driveId}/password`, { method: 'POST', as: 'bob', json: { password: 'short', scope: 'open' } })).status).toBe(400);
    expect((await req(`/drives/${driveId}/password`, { method: 'POST', as: 'bob', json: { password: 'password1', scope: 'open' } })).status).toBe(200);
    expect(drivePassword).toMatch(/^scrypt-v1\$/);
    expect((await req(`/drives/${driveId}/unlock`, { method: 'POST', json: { password: 'wrong-pass' } })).status).toBe(401);
    expect(await (await req(`/drives/${driveId}/unlock`, { method: 'POST', json: { password: 'password1' } })).json()).toEqual({ unlockedUntil: '2026-01-01T08:00:00Z' });
    expect((await req(`/drives/${driveId}/password`, { method: 'DELETE', as: 'bob' })).status).toBe(200);
    expect(drivePassword).toBeNull();
  });
  it('finds old files, shows them, and imports them for an admin', async () => {
    const body = { driveId };
    for (const as of ['alice']) {
      expect((await req('/legacy-import', { as })).status).toBe(403);
      expect((await req('/legacy-import/scan', { method: 'POST', as })).status).toBe(403);
      expect((await req('/legacy-import/run', { method: 'POST', as, json: body })).status).toBe(403);
    }
    revoked.add('bob'); // deactivated, but still an admin by role
    expect((await req('/legacy-import/scan', { method: 'POST', as: 'bob' })).status).toBe(403);
    revoked.delete('bob');
    expect((await req('/legacy-import/run', { method: 'POST', as: 'bob', json: body })).status).toBe(409);
    expect((await req('/legacy-import/scan', { method: 'POST', as: 'bob', body: Buffer.from('junk'), headers: { 'Content-Type': 'application/octet-stream' } })).status).toBe(400);
    expect((await req('/legacy-import/scan', { method: 'POST', as: 'bob' })).status).toBe(202);
    const settled = async () => {
      for (;;) {
        const s = await (await req('/legacy-import', { as: 'bob' })).json();
        if (s.state !== 'scanning' && s.state !== 'importing') return s;
      }
    };
    expect(await settled()).toMatchObject({ state: 'ready', scanned: 2, files: 1, alreadyImported: 1 });
    expect(rpcCalls).not.toContain('drive_server_import_root');
    expect((await req('/legacy-import/run', { method: 'POST', as: 'bob', json: { driveId: 'x' } })).status).toBe(400);
    expect((await req('/legacy-import/run', { method: 'POST', as: 'bob', json: body })).status).toBe(202);
    expect(await settled()).toMatchObject({ state: 'done', added: 1 });
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({ name: '81.pdf', message_id: 81 });
  });
  it('empties a large trash completely, after answering', async () => {
    const id = randomUUID();
    expect((await req(`/drives/${id}/empty-trash`, { method: 'POST' })).status).toBe(403);
    expect(await (await req(`/drives/${id}/empty-trash`, { method: 'POST', as: 'bob' })).json()).toEqual({ queued: 250 });
    for (let i = 0; i < 200 && due > 0; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(due).toBe(0);
  });
  it('validates uploads', async () => {
    for (const over of [{ size: 0 }, { size: -1 }, { size: 1.5 }, { size: '9' }, { name: 5 }, { driveId: 'x' }, { folderId: 'x' }]) {
      expect((await start(10, over)).status, JSON.stringify(over)).toBe(400);
    }
    expect((await start(51 * 1024 * 1024)).status).toBe(413);
    expect((await start(10, { driveId: randomUUID() })).status).toBe(403);
    expect((await req('/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' })).status).toBe(400);
  });
  it('stores files encrypted and returns them byte for byte', async () => {
    const data = randomBytes(CHUNK_BYTES + 700_000);
    const fileId = await upload(data);
    expect(messages.get(101).length).toBe(data.length);
    expect(messages.get(101).equals(data)).toBe(false);
    const res = await req(await ticket(fileId), { as: null });
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(data)).toBe(true);
  });
  it('serves ranges of encrypted files', async () => {
    const data = randomBytes(900_000);
    const url = await ticket(await upload(data));
    for (const [a, b] of [[0, 0], [1, 17], [524_287, 524_290], [899_999, 899_999]]) {
      const res = await req(url, { headers: { Range: `bytes=${a}-${b}` } });
      expect(res.status).toBe(206);
      expect(res.headers.get('content-range')).toBe(`bytes ${a}-${b}/900000`);
      expect(Buffer.from(await res.arrayBuffer()).equals(data.subarray(a, b + 1))).toBe(true);
    }
    expect((await req(url, { headers: { Range: 'bytes=900000-' } })).status).toBe(416);
    const head = await req(url, { method: 'HEAD' });
    expect([head.status, head.headers.get('content-length')]).toEqual([200, '900000']);
  });
  it('accepts a repeated chunk, refuses skipped, oversized and undersized ones', async () => {
    const data = randomBytes(CHUNK_BYTES + 10);
    const { id } = await (await start(data.length)).json();
    const skipped = await put(id, 1, data.subarray(CHUNK_BYTES));
    expect([skipped.status, (await skipped.json()).nextChunk]).toEqual([409, 0]);
    expect((await put(id, 0, data.subarray(0, 100))).status).toBe(400);
    expect((await put(id, 0, data)).status).toBe(413);
    expect((await put(id, 0, data.subarray(0, CHUNK_BYTES))).status).toBe(200);
    expect(await (await put(id, 0, data.subarray(0, CHUNK_BYTES))).json()).toEqual({ nextChunk: 1 });
    expect((await req(`/uploads/${id}/complete`, { method: 'POST' })).status).toBe(409);
    expect(await (await req(`/uploads/${id}`)).json()).toMatchObject({ nextChunk: 1, totalChunks: 2 });
    for (const n of ['-1', 'x', '1e3', '..']) expect((await put(id, n, data.subarray(0, 5))).status).toBeGreaterThanOrEqual(400);
  });
  it("hides other people's uploads", async () => {
    const { id } = await (await start(10)).json();
    expect((await put(id, 0, randomBytes(10), { as: 'bob' })).status).toBe(404);
    expect((await req(`/uploads/${id}/complete`, { method: 'POST', as: 'bob' })).status).toBe(404);
  });
  it('can be completed twice without sending twice', async () => {
    const { id } = await (await start(10)).json();
    await put(id, 0, randomBytes(10));
    const first = await (await req(`/uploads/${id}/complete`, { method: 'POST' })).json();
    failSend = new Error('must not send again');
    expect(await (await req(`/uploads/${id}/complete`, { method: 'POST' })).json()).toEqual(first);
  });
  it('tells the browser to restart when Telegram lost the parts', async () => {
    const { id } = await (await start(10)).json();
    await put(id, 0, randomBytes(10));
    failSend = new PartsLostError('x');
    const res = await req(`/uploads/${id}/complete`, { method: 'POST' });
    expect([res.status, (await res.json()).restart]).toEqual([410, true]);
  });
  it('checks access again on every content request', async () => {
    const url = await ticket(await upload(randomBytes(50)));
    expect((await req(url, { as: null })).status).toBe(200);
    revoked.add('alice');
    expect((await req(url, { as: null })).status).toBe(404);
  });
  it('refuses forged and expired tickets', async () => {
    const fileId = await upload(randomBytes(50));
    const forged = signTicket({ f: fileId, u: 'alice', k: 'inline', exp: Date.now() + 1e6 }, 'wrong'.repeat(10));
    const expired = signTicket({ f: fileId, u: 'alice', k: 'inline', exp: Date.now() - 1 }, config.signingSecret);
    for (const t of [forged, expired, 'x', 'a.b']) expect((await req(`/content/${t}`)).status).toBe(403);
  });
  it('forces active content to download', async () => {
    const svg = await req(await ticket(await upload(Buffer.from('<svg onload="x"/>'), { name: 'x.svg', mimeType: 'image/svg+xml' }), 'inline'));
    expect(svg.headers.get('content-type')).toBe('application/octet-stream');
    expect(svg.headers.get('content-disposition')).toMatch(/^attachment/);
    const html = await req(await ticket(await upload(Buffer.from('<script>1</script>'), { name: 'x.html', mimeType: 'text/html' }), 'inline'));
    expect(html.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(html.headers.get('content-security-policy')).toContain('sandbox');
    expect(html.headers.get('x-content-type-options')).toBe('nosniff');
  });
  it('downloads through a valid share link only', async () => {
    const data = randomBytes(2000);
    await upload(data, { name: 'r.pdf', mimeType: 'application/pdf' });
    const good = 'a'.repeat(64);
    expect(await (await req(`/share/${good}`, { as: null })).json()).toMatchObject({ name: 'r.pdf', size: 2000 });
    const res = await req(`/share/${good}/download`, { as: null });
    expect(res.headers.get('content-disposition')).toMatch(/^attachment/);
    expect(Buffer.from(await res.arrayBuffer()).equals(data)).toBe(true);
    for (const bad of ['b'.repeat(64), 'short', 'A'.repeat(64)]) expect((await req(`/share/${bad}/download`, { as: null })).status).toBe(404);
  });
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), randomBytes(3000)]);
  const attach = async (data, over) => upload(data, { kind: 'chat', scopeId: driveId, driveId: undefined, ...over });
  it('stores attachments through the same encrypted path', async () => {
    const data = randomBytes(5000);
    const id = await attach(data, { name: 'r.pdf', mimeType: 'application/pdf' });
    expect(rpcCalls).toContain('drive_server_start_attachment');
    expect(messages.get(101).equals(data)).toBe(false);
    const { files: links } = await (await req('/attachments/tickets', { method: 'POST', json: { ids: [id, randomUUID()] } })).json();
    expect(Object.keys(links)).toEqual([id]);
    expect(links[id].type).toBe('application/pdf');
    for (const [url, disp] of [[links[id].url, /^inline/], [links[id].download, /^attachment/]]) {
      const res = await req(url.replace('/api/drive', ''), { as: null });
      expect(res.headers.get('content-disposition')).toMatch(disp);
      expect(Buffer.from(await res.arrayBuffer()).equals(data)).toBe(true);
    }
    revoked.add('alice');
    expect((await req(links[id].url.replace('/api/drive', ''), { as: null })).status).toBe(404);
  });
  it('validates attachment requests', async () => {
    for (const over of [{ kind: 'nope', scopeId: driveId }, { kind: 'chat' }, { kind: 'chat', scopeId: 'x' }, { kind: 'constructor', scopeId: driveId }, { kind: 'chat', scopeId: driveId, size: 0 }]) {
      expect((await start(10, over)).status, JSON.stringify(over)).toBe(400);
    }
    expect((await start(10, { kind: 'chat', scopeId: randomUUID() })).status).toBe(403);
    for (const ids of [undefined, [], ['x'], Array.from({ length: 201 }, () => randomUUID())]) {
      expect((await req('/attachments/tickets', { method: 'POST', json: { ids } })).status).toBe(400);
    }
  });
  it('does not accept a drive ticket for an attachment or the reverse', async () => {
    const id = await attach(randomBytes(10));
    rpcCalls = [];
    await req(`/content/${signTicket({ a: id, u: 'alice', k: 'attachment', exp: Date.now() + 1e6 }, config.signingSecret)}`);
    expect(rpcCalls).toEqual(['drive_server_open_attachment']);
    rpcCalls = [];
    await req(`/content/${signTicket({ f: id, u: 'alice', k: 'attachment', exp: Date.now() + 1e6 }, config.signingSecret)}`);
    expect(rpcCalls).toEqual(['drive_server_open_file']);
  });
  it('keeps image links stable so browsers can cache them, and reads each image once', async () => {
    const id = await attach(PNG, { name: 'p.png', mimeType: 'image/png' });
    const link = async () => (await (await req('/attachments/tickets', { method: 'POST', json: { ids: [id] } })).json()).files[id].url;
    const url = await link();
    expect(await link()).toBe(url);
    const all = await Promise.all(Array.from({ length: 40 }, () => req(url.replace('/api/drive', ''), { as: null })));
    for (const res of all) {
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
    }
    expect(all[0].headers.get('cache-control')).toBe('private, max-age=3600');
    expect(all[0].headers.get('content-security-policy')).toContain('sandbox');
    expect(reads).toBe(1);
    revoked.add('alice');
    expect((await req(url.replace('/api/drive', ''), { as: null })).status).toBe(404); // cached bytes don't bypass access
  });
  it('serves a burst of downloads by queueing, not refusing', async () => {
    const id = await attach(randomBytes(200_000), { name: 'a.zip', mimeType: 'application/zip' });
    const { files: links } = await (await req('/attachments/tickets', { method: 'POST', json: { ids: [id] } })).json();
    const all = await Promise.all(Array.from({ length: 30 }, async () => {
      const res = await req(links[id].download.replace('/api/drive', ''), { as: null });
      return [res.status, (await res.arrayBuffer()).byteLength];
    }));
    expect(all.every(([s, n]) => s === 200 && n === 200_000)).toBe(true);
  });
  it('serves photos and logos publicly, images only', async () => {
    const id = await attach(PNG, { name: 'me.png', mimeType: 'image/png' });
    const res = await req(`/public/${id}`, { as: null });
    expect([res.status, res.headers.get('content-type'), res.headers.get('cross-origin-resource-policy')]).toEqual([200, 'image/png', 'cross-origin']);
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
    const svg = await req(`/public/${await attach(Buffer.from('<svg onload="alert(1)"/>'), { name: 'l.svg', mimeType: 'image/svg+xml' })}`, { as: null });
    expect(svg.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    const html = await attach(Buffer.from('<script>1</script>'), { name: 'x.html', mimeType: 'text/html' });
    for (const bad of [html, randomUUID(), 'x']) expect((await req(`/public/${bad}`, { as: null })).status).toBe(404);
  });

  it('answers a website on an allowed address, and no other', async () => {
    const preflight = (origin) => req('/uploads', { method: 'OPTIONS', as: null, headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT' } });
    const ok = await preflight('https://site.example');
    expect([ok.status, ok.headers.get('access-control-allow-origin')]).toEqual([204, 'https://site.example']);
    expect(ok.headers.get('access-control-allow-methods')).toContain('PUT');
    expect(ok.headers.get('access-control-allow-credentials')).toBeNull();
    for (const origin of ['https://evil.example', 'https://site.example.evil.com', 'null']) {
      expect((await preflight(origin)).headers.get('access-control-allow-origin')).toBeNull();
    }
    const pdf = await req(await ticket(await upload(randomBytes(50), { name: 'a.pdf', mimeType: 'application/pdf' }), 'inline'));
    expect(pdf.headers.get('content-security-policy')).toBe("frame-ancestors 'self' https://site.example");
  });
  it('sends voice and video clips in pieces players can continue from', async () => {
    const data = randomBytes(CHUNK_BYTES + 1000);
    const url = await ticket(await upload(data, { name: 'clip.webm', mimeType: 'video/webm;codecs=vp8,opus' }), 'inline');
    let at = 0;
    const parts = [];
    while (at < data.length) {
      const res = await req(url, { headers: { Range: `bytes=${at}-` } });
      expect([res.status, res.headers.get('content-type')]).toEqual([206, 'video/webm']);
      const piece = Buffer.from(await res.arrayBuffer());
      expect(piece.length).toBeLessThanOrEqual(4 * 1024 * 1024);
      parts.push(piece);
      at += piece.length;
    }
    expect(Buffer.concat(parts).equals(data)).toBe(true);
    const voice = await req(await ticket(await upload(randomBytes(50), { name: 'v.webm', mimeType: 'audio/webm;codecs=opus' }), 'inline'));
    expect(voice.headers.get('content-type')).toBe('audio/webm');
  });

  it('gives a clean 404 when the Telegram message is gone', async () => {
    const url = await ticket(await upload(randomBytes(50)));
    messages.clear();
    const res = await req(url);
    expect([res.status, res.headers.get('content-disposition')]).toEqual([404, null]);
  });
  it('limits public requests per address', async () => {
    let last;
    for (let i = 0; i < 125; i += 1) last = (await req(`/share/${'c'.repeat(64)}`, { as: null })).status;
    expect(last).toBe(429);
  });
});

describe('purge', () => {
  it('keeps the row when Telegram fails, and skips restored files', async () => {
    const done = [];
    const store = {
      rpc: async (name, a) => {
        if (name === 'drive_server_purge_list') return ['ok', 'restored', 'fails'].map((id, i) => ({ file_id: id, peer: 'channel', message_id: String(i) }));
        if (name === 'drive_server_purge_claim') return a._file_id !== 'restored';
        if (name === 'drive_server_stored_purge_list') {
          return [['stored', 's1', 11], ['stored', 'reused', 12], ['upload', 'u1', 13], ['stored', 's2', 2]].map(([source, id, m]) => ({ source, id, message_id: String(m) }));
        }
        if (name === 'drive_server_stored_purge_claim') return a._id !== 'reused';
        done.push([name, a._file_id ?? a._id]);
        return null;
      },
    };
    const deleted = [];
    const telegram = { deleteMessage: async (_, id) => { if (id === 2) throw new Error('flood'); deleted.push(id); } };
    expect(await purgeOnce({ config: { trashDays: 30 }, telegram, store, log: { error() {} } })).toBe(3);
    expect(deleted).toEqual([0, 11, 13]);
    expect(done).toEqual([
      ['drive_server_purge_file', 'ok'], ['drive_server_stored_purge', 's1'], ['drive_server_stored_purge', 'u1'], ['drive_server_cleanup', undefined],
    ]);
  });
});
