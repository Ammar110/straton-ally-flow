// @vitest-environment node
import { createServer } from 'node:http';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Long, tl } from '@mtcute/node';
import { createDrive } from './index.js';
import { createLogins, readProxy, readSignIn } from './login.js';
import { loadSettings, seal, unseal } from './settings.js';
import { StoreError } from './store.js';
import { createTelegram, newTelegramClient } from './telegram.js';

const rpcError = (text, code = 400) => new tl.RpcError(code, text);
const HASH = 'ab'.repeat(16);
const FORM = { apiId: '123', apiHash: HASH, phone: '+92 300-1234567', proxy: null };
const KEY = 'sb_secret_one';
const ENV = { DRIVE_ENABLED: 'true', VITE_SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: KEY };

/** A stand-in for Telegram: accounts, sessions and which connections are open. */
function fakeTelegram() {
  const world = {
    me: { id: 77, displayName: 'Company', isPremium: false }, password: null, code: '12345', channels: new Map(), sessions: new Map(),
    messages: new Map(), refuseChannel: null, refuseUpload: false, open: 0, maxOpen: 0, badProxies: new Set(), loggedOut: [], clients: [], createdChannels: 0,
  };
  world.createClient = (options) => {
    const c = { options, session: null, isOpen: false, calls: [], parts: new Map() };
    world.clients.push(c);
    return Object.assign(c, {
      async connect() {
        if (options.proxy && world.badProxies.has(options.proxy.host)) await new Promise(() => {});
        c.isOpen = true;
        world.open += 1;
        world.maxOpen = Math.max(world.maxOpen, world.open);
      },
      async importSession(s) {
        c.session = s;
      },
      async sendCode({ phone }) {
        c.phone = phone;
        if (options.apiId === 999) throw rpcError('API_ID_INVALID');
        return { phoneCodeHash: 'pch', type: 'app' };
      },
      async signIn({ phoneCode, phoneCodeHash }) {
        expect(phoneCodeHash).toBe('pch');
        if (phoneCode !== world.code) throw rpcError('PHONE_CODE_INVALID');
        if (world.password) throw rpcError('SESSION_PASSWORD_NEEDED', 401);
        c.me = world.me;
      },
      async checkPassword(p) {
        if (p !== world.password) throw rpcError('PASSWORD_HASH_INVALID');
        c.me = world.me;
      },
      async exportSession() {
        const s = `session-secret-${world.sessions.size + 1}`;
        world.sessions.set(s, c.me);
        return s;
      },
      async getMe() {
        const me = c.me ?? world.sessions.get(c.session);
        if (!me) throw rpcError('AUTH_KEY_UNREGISTERED', 401);
        return me;
      },
      async call(request) {
        c.calls.push(request._);
        if (request._ === 'channels.createChannel') {
          if (world.refuseChannel) throw rpcError(...world.refuseChannel);
          world.createdChannels += 1;
          const chat = { _: 'channel', id: 5000 + world.createdChannels, accessHash: Long.fromString('-77') };
          world.channels.set(chat.id, c.me.id);
          return { chats: [chat] };
        }
        if (request._ === 'channels.getChannels') {
          const { channelId } = request.id[0];
          if (world.channels.get(channelId) !== c.me.id) throw rpcError('CHANNEL_INVALID');
          return { chats: [{ _: 'channel', id: channelId }] };
        }
        if (request._ === 'upload.saveFilePart') return world.refuseUpload ? Promise.reject(rpcError('CHAT_WRITE_FORBIDDEN', 403)) : Boolean(c.parts.set(request.filePart, Buffer.from(request.bytes)));
        if (request._ === 'messages.sendMedia') {
          const id = world.messages.size + 1;
          world.messages.set(id, { peer: request.peer._, bytes: Buffer.concat([...c.parts.values()]) });
          c.parts.clear();
          return { updates: [{ _: 'updateMessageID', id, randomId: request.randomId }] };
        }
        if (request._ === 'channels.getMessages' || request._ === 'messages.getMessages') {
          const { id } = request.id[0];
          const m = world.messages.get(id);
          if (!m || (m.peer === 'inputPeerSelf') !== (request._ === 'messages.getMessages')) return { messages: [] };
          return { messages: [{
            _: 'message', id, peerId: { _: 'peerUser', userId: world.sessions.get(c.session).id },
            media: { _: 'messageMediaDocument', document: { _: 'document', id: Long.ONE, accessHash: Long.ONE, fileReference: new Uint8Array([1]), size: m.bytes.length, dcId: 2, message: id } },
          }] };
        }
        if (request._ === 'upload.getFile') return { _: 'upload.file', bytes: [...world.messages.values()].at(-1).bytes.subarray(request.offset, request.offset + request.limit) };
        if (/deleteMessages$/.test(request._)) request.id.forEach((id) => world.messages.delete(id));
        if (request._ === 'auth.logOut') world.loggedOut.push(c.me?.id ?? null);
        return null;
      },
      async destroy() {
        if (c.isOpen) world.open -= 1;
        c.isOpen = false;
      },
    });
  };
  return world;
}

/** The drive_settings functions, with the same rules as the migration. */
function fakeStore() {
  const db = { saved: null, hasFiles: false, down: null, admins: new Set(['admin']), calls: [] };
  db.userId = async (token) => (['admin', 'employee'].includes(token) ? token : null);
  db.rpc = async (name, a) => {
    db.calls.push(name);
    if (db.down) throw new Error(`${name} failed: ${db.down}`);
    if (name === 'drive_server_is_admin' || name === 'has_role') return db.admins.has(a._user_id);
    if (name === 'drive_server_get_settings') return { has_files: db.hasFiles, saved: db.saved && { ...db.saved } };
    if (name === 'drive_server_save_settings') {
      if (!db.admins.has(a._user_id)) throw new StoreError('Only admins can change the storage connection.', 403);
      expect(a._file_key).toMatch(/^[0-9a-f]{64}$/);
      if (db.saved && db.saved.file_key !== a._file_key) throw new StoreError('The file key cannot be changed.', 400);
      if (db.saved && db.hasFiles && (db.saved.account_id !== a._account_id || db.saved.channel_id !== a._channel_id)) throw new StoreError('Files are already stored', 400);
      db.saved = {
        sealed: a._sealed, account_id: a._account_id, account_name: a._account_name, channel_id: a._channel_id,
        channel_access_hash: a._channel_access_hash, file_key: a._file_key,
      };
    }
    return null;
  };
  return db;
}

const servers = [];
afterEach(() => {
  servers.splice(0).forEach((s) => s.close());
  vi.useRealTimers();
});

async function boot({ env = ENV, tg = fakeTelegram(), db = fakeStore() } = {}) {
  const lines = [];
  const log = { log: (...a) => lines.push(a.join(' ')), error: (...a) => lines.push(a.join(' ')) };
  const app = express();
  app.use('/api/drive', await createDrive(env, log, { createClient: tg.createClient, store: db }));
  const server = createServer(app);
  servers.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const req = async (path, body, as = 'admin', method = body === undefined ? 'GET' : 'POST') => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/drive${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(as ? { Authorization: `Bearer ${as}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    });
    return { status: res.status, body: await res.json(), headers: res.headers };
  };
  const signIn = async (form = FORM) => {
    const { body } = await req('/setup/code', form);
    return req('/setup/sign-in', { loginId: body.loginId, code: '12345' });
  };
  return { tg, db, req, signIn, lines };
}

describe('storage connection form', () => {
  it('needs nothing but the form, and starts working without a restart', async () => {
    const { tg, db, req, lines } = await boot();
    expect((await req('/status')).status).toBe(503);
    expect((await req('/setup')).body).toMatchObject({ mode: 'form', connected: false, account: null, problem: null });

    const sent = await req('/setup/code', FORM);
    expect([sent.status, sent.body.sentTo]).toEqual([200, 'app']);
    expect(tg.clients.at(-1)).toMatchObject({ phone: '+923001234567', options: { apiId: 123, apiHash: HASH, proxy: null } });
    expect((await req('/setup/sign-in', { loginId: sent.body.loginId, code: '12 345' })).body).toEqual({ done: true, warning: null });

    expect((await req('/status')).body).toMatchObject({ enabled: true, connected: true });
    expect((await req('/setup')).body).toMatchObject({ connected: true, account: 'Company', phone: '+92••••••••67', apiId: 123, proxy: null, sharedKey: false });
    expect(db.saved).toMatchObject({ account_id: '77', channel_id: '5001', channel_access_hash: '-77' });
    expect([tg.createdChannels, tg.open, tg.maxOpen, tg.loggedOut]).toEqual([1, 1, 1, []]); // never two connections at once
    expect(lines.join('\n')).toContain('connected to Telegram');
  });

  it.each([['USER_RESTRICTED', 403], ['CHANNELS_TOO_MUCH', 400]])('keeps files in Saved Messages when Telegram refuses a channel (%s)', async (...refusal) => {
    const tg = fakeTelegram();
    tg.refuseChannel = refusal;
    const one = await boot({ tg });
    expect((await one.signIn()).body).toEqual({ done: true, warning: null });
    expect((await one.req('/setup')).body).toMatchObject({ connected: true, savedMessages: true, problem: null });
    expect(one.db.saved).toMatchObject({ channel_id: '0', channel_access_hash: '0' });
    expect([tg.loggedOut, tg.messages.size]).toEqual([[], 0]); // still signed in, and the test file is gone
    const calls = tg.clients.at(-1).calls;
    expect(calls).toContain('messages.sendMedia');
    expect(calls.filter((c) => c.startsWith('channels.'))).toEqual([]);

    // It stays there, also once Telegram would allow a channel again.
    tg.refuseChannel = null;
    one.db.hasFiles = true;
    expect((await one.signIn()).body).toEqual({ done: true, warning: null });
    expect([one.db.saved.channel_id, tg.createdChannels]).toEqual(['0', 0]);
    const two = await boot({ tg, db: one.db });
    expect((await two.req('/status')).body.connected).toBe(true);
  });

  it.each([['FLOOD_WAIT_%d', 420], ['AUTH_KEY_UNREGISTERED', 401], ['INTERNAL', 500]])('does not settle for Saved Messages because of a passing problem (%s)', async (...refusal) => {
    const { tg, db, signIn } = await boot();
    tg.refuseChannel = refusal;
    expect((await signIn()).status).toBe(400);
    expect(db.saved).toBeNull();
    tg.refuseChannel = null;
    expect((await signIn()).body.done).toBe(true);
    expect(db.saved.channel_id).toBe('5001');
  });

  it('says so when the account is connected but cannot store files', async () => {
    const { tg, req, signIn } = await boot();
    tg.refuseUpload = true;
    const { body } = await signIn();
    expect([body.done, body.warning]).toEqual([true, expect.stringContaining('storing a test file failed')]);
    expect((await req('/setup')).body.connected).toBe(true);
  });

  it('asks for the two-step password when the account has one', async () => {
    const { tg, req } = await boot();
    tg.password = 'two step';
    const { loginId } = (await req('/setup/code', FORM)).body;
    expect((await req('/setup/password', { loginId, password: 'two step' })).body.error).toContain('code first');
    expect((await req('/setup/sign-in', { loginId, code: '12345' })).body).toEqual({ needsPassword: true });
    expect((await req('/setup/password', { loginId, password: 'wrong' }))).toMatchObject({ status: 400, body: { error: 'That password is not correct.' } });
    expect((await req('/setup/password', { loginId, password: 'two step' })).body).toEqual({ done: true, warning: null });
    expect((await req('/status')).body.connected).toBe(true);
  });

  it('allows another try after a wrong code', async () => {
    const { req } = await boot();
    const { loginId } = (await req('/setup/code', FORM)).body;
    expect((await req('/setup/sign-in', { loginId, code: '00000' })).body.error).toBe('That code is not correct.');
    expect((await req('/setup/sign-in', { loginId, code: '12345' })).body).toEqual({ done: true, warning: null });
    expect((await req('/setup/sign-in', { loginId, code: '12345' })).body.error).toContain('expired');
  });

  it('is for admins only', async () => {
    const { req, db } = await boot();
    const routes = [['/setup'], ['/setup/code', FORM], ['/setup/sign-in', {}], ['/setup/password', {}], ['/setup/proxy', { proxy: null }], ['/setup/cancel', {}]];
    for (const [path, body] of routes) {
      for (const as of [null, 'stranger']) expect((await req(path, body, as)).status, path).toBe(401);
      expect((await req(path, body, 'employee')).status, path).toBe(403);
    }
    expect(db.calls).not.toContain('drive_server_save_settings');
  });

  it('keeps a sign-in to the admin who started it', async () => {
    const { req, db } = await boot();
    const { loginId } = (await req('/setup/code', FORM)).body;
    db.admins.add('employee');
    expect((await req('/setup/sign-in', { loginId, code: '12345' }, 'employee')).status).toBe(400);
    db.admins.delete('admin'); // demoted half-way
    expect((await req('/setup/sign-in', { loginId, code: '12345' })).status).toBe(403);
  });

  it('never shows, logs or stores the login in readable form', async () => {
    const { tg, db, req, lines } = await boot();
    tg.password = 'two step';
    const proxy = { type: 'socks5', host: 'proxy.example.com', port: '1080', user: 'proxyuser', password: 'proxy-pass' };
    const { loginId } = (await req('/setup/code', { ...FORM, proxy })).body;
    await req('/setup/sign-in', { loginId, code: '12345' });
    await req('/setup/password', { loginId, password: 'two step' });
    const seen = JSON.stringify([(await req('/setup')).body, (await req('/status')).body, (await req('/health')).body, db.saved, lines]);
    for (const secret of [HASH, 'session-secret', 'proxy-pass', 'two step', '923001234567', '1234567']) expect(seen).not.toContain(secret);
    expect((await req('/setup')).body.proxy).toEqual({ type: 'socks5', host: 'proxy.example.com', port: 1080, user: 'proxyuser' });
    expect((await req('/setup')).headers.get('cache-control')).toBe('private, no-store');
  });

  it('remembers the connection after a restart', async () => {
    const one = await boot();
    await one.signIn({ ...FORM, proxy: { type: 'socks5', host: 'p.example', port: 1080 } });
    one.tg.open = 0;
    const two = await boot({ tg: one.tg, db: one.db });
    expect((await two.req('/status')).body).toMatchObject({ connected: true });
    expect(two.tg.clients.at(-1)).toMatchObject({ session: 'session-secret-1', options: { proxy: { host: 'p.example' } } });
  });

  it('after a replaced Supabase key, asks to sign in again and keeps the file key and channel', async () => {
    const one = await boot();
    await one.signIn();
    const { file_key: fileKey, channel_id: channelId } = one.db.saved;
    one.db.hasFiles = true;
    const two = await boot({ env: { ...ENV, SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_two' }, tg: one.tg, db: one.db });
    expect((await two.req('/status')).status).toBe(503);
    expect((await two.req('/setup')).body).toMatchObject({ connected: false, account: 'Company', problem: expect.stringContaining('sign in to Telegram again') });
    expect((await two.signIn()).body).toEqual({ done: true, warning: null });
    expect(one.db.saved).toMatchObject({ file_key: fileKey, channel_id: channelId });
    expect((await two.req('/status')).body.connected).toBe(true);
    expect(one.tg.createdChannels).toBe(1);
  });

  it('refuses another account once files are stored, and ends that login', async () => {
    const { tg, db, req, signIn } = await boot();
    await signIn();
    db.hasFiles = true;
    const before = { ...db.saved };
    tg.me = { id: 88, displayName: 'Someone else' };
    const res = await signIn();
    expect([res.status, res.body.error]).toEqual([400, expect.stringContaining('"Company"')]);
    expect(db.saved).toEqual(before);
    expect(tg.loggedOut).toEqual([88]);
    expect((await req('/status')).body.connected).toBe(true);
  });

  it('allows another account while nothing is stored, with a channel of its own', async () => {
    const { tg, db, signIn } = await boot();
    await signIn();
    const key = db.saved.file_key;
    tg.me = { id: 88, displayName: 'Second' };
    expect((await signIn()).body).toEqual({ done: true, warning: null });
    expect(db.saved).toMatchObject({ account_id: '88', channel_id: '5002', file_key: key });
  });

  it('does not invent a new file key when files already use one from the environment', async () => {
    const { tg, db, signIn } = await boot();
    db.hasFiles = true;
    const res = await signIn();
    expect([res.status, res.body.error]).toEqual([400, expect.stringContaining('DRIVE_ENCRYPTION_KEY')]);
    expect([db.saved, tg.loggedOut]).toEqual([null, [77]]);
    tg.channels.set(555, 77);
    const key = 'cd'.repeat(32);
    const two = await boot({ tg, db, env: { ...ENV, DRIVE_ENCRYPTION_KEY: key, TELEGRAM_CHANNEL_ID: '555', TELEGRAM_CHANNEL_ACCESS_HASH: '-9' } });
    expect((await two.signIn()).body).toEqual({ done: true, warning: null });
    expect(db.saved).toMatchObject({ file_key: key, channel_id: '555', channel_access_hash: '-9' });
    const three = await boot({ tg, db, env: { ...ENV, DRIVE_ENCRYPTION_KEY: 'ee'.repeat(32) } });
    expect((await three.req('/status')).status).toBe(503);
    expect((await three.req('/setup')).body.problem).toContain("isn't the key");
  });

  it('refuses an account that cannot open the channel', async () => {
    const { tg, signIn } = await boot();
    await signIn();
    tg.channels.clear();
    expect((await signIn()).body.error).toContain('cannot open the storage channel');
  });

  it('replaces the proxy without a new sign-in, and keeps the old one when the new one fails', async () => {
    const { tg, db, req, signIn } = await boot();
    await signIn();
    const proxy = { type: 'mtproto', host: 'mt.example', port: 443, secret: 'dd'.repeat(17) };
    expect((await req('/setup/proxy', { proxy })).body).toEqual({ done: true });
    expect(unseal(db.saved.sealed, KEY)).toMatchObject({ proxy, session: 'session-secret-1' });
    expect([tg.open, tg.maxOpen]).toEqual([1, 1]);

    tg.badProxies.add('dead.example');
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const pending = req('/setup/proxy', { proxy: { type: 'socks5', host: 'dead.example', port: 1 } });
    for (let i = 0; i < 100 && vi.getTimerCount() === 0; i += 1) await new Promise((r) => setImmediate(r));
    let settled = false;
    pending.finally(() => { settled = true; });
    for (let i = 0; i < 400 && !settled; i += 1) {
      vi.advanceTimersByTime(1000);
      await new Promise((r) => setImmediate(r));
    }
    const res = await pending;
    vi.useRealTimers();
    expect([res.status, res.body.error]).toEqual([400, expect.stringContaining('old proxy setting was kept')]);
    expect(unseal(db.saved.sealed, KEY).proxy).toEqual(proxy);
    expect((await req('/status')).body.connected).toBe(true);
    expect((await req('/setup/proxy', { proxy: null })).body).toEqual({ done: true });
    expect((await req('/setup')).body.proxy).toBeNull();
  });

  it('explains what is wrong', async () => {
    const { req, db } = await boot();
    const error = async (over) => (await req('/setup/code', { ...FORM, ...over })).body.error;
    expect(await error({ phone: 'abc' })).toContain('country code');
    expect(await error({ apiId: 'x' })).toContain('API ID');
    expect(await error({ apiHash: 'short' })).toContain('API hash');
    expect(await error({ apiId: 999 })).toContain('do not belong together');
    expect(await error({ proxy: { type: 'socks5', host: '', port: 1 } })).toContain('proxy server');
    db.down = 'Could not find the function public.drive_server_is_admin(_user_id) in the schema cache';
    const res = await req('/setup');
    expect([res.status, res.body.error]).toEqual([503, expect.stringContaining('20261201235900')]);
  });

  it('limits attempts', async () => {
    const { req } = await boot();
    let last;
    for (let i = 0; i < 31; i += 1) last = (await req('/setup/code', { ...FORM, phone: 'x' })).status;
    expect(last).toBe(429);
  });

  it('warns about a legacy Supabase key, which others may hold', async () => {
    const { req } = await boot({ env: { ...ENV, SUPABASE_SERVICE_ROLE_KEY: 'eyJhbGciOi.x.y' } });
    expect((await req('/setup')).body.sharedKey).toBe(true);
  });

  it('starts by itself once the database answers', async () => {
    const one = await boot();
    await one.signIn();
    one.tg.open = 0;
    one.db.down = 'fetch failed';
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const two = await boot({ tg: one.tg, db: one.db });
    expect((await two.req('/status')).status).toBe(503);
    one.db.down = null;
    vi.advanceTimersByTime(31_000);
    for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
    vi.useRealTimers();
    expect((await two.req('/status')).body).toMatchObject({ connected: true });
  });

  it('leaves a server configured with environment variables alone', async () => {
    const tg = fakeTelegram();
    tg.sessions.set('env-session', tg.me);
    const { req, db } = await boot({
      tg, env: {
        ...ENV, TELEGRAM_SESSION: 'env-session', TELEGRAM_API_ID: '1', TELEGRAM_API_HASH: 'h', TELEGRAM_CHANNEL_ID: '5', TELEGRAM_CHANNEL_ACCESS_HASH: '-7',
        DRIVE_SIGNING_SECRET: 'x'.repeat(32), DRIVE_ENCRYPTION_KEY: 'ab'.repeat(32),
      },
    });
    expect((await req('/status')).body.connected).toBe(true);
    expect((await req('/setup')).body).toEqual({ mode: 'env', connected: true, problem: null });
    expect((await req('/setup', undefined, 'employee')).status).toBe(403);
    expect((await req('/setup/code', FORM)).status).toBe(404);
    expect(db.calls).not.toContain('drive_server_get_settings');
  });

  it('answers a website hosted elsewhere, including the form', async () => {
    const { req } = await boot({ env: { ...ENV, SOCKET_ALLOWED_ORIGINS: 'https://site.example' } });
    expect((await req('/setup', undefined, 'admin')).status).toBe(200);
    expect((await req('/nothing')).status).toBe(503);
  });
});

describe('sign-in steps', () => {
  const details = readSignIn(FORM);
  it('gives up on a proxy that never answers', async () => {
    const destroy = vi.fn(async () => {});
    const logins = createLogins({ createClient: () => ({ connect: () => new Promise(() => {}), destroy }), finish: async () => {}, timeoutMs: 20 });
    await expect(logins.start('u', { ...details, proxy: { type: 'socks5', host: 'h', port: 1 } })).rejects.toThrow('through this proxy');
    await expect(logins.start('u', details)).rejects.toThrow('use a proxy');
    expect(destroy).toHaveBeenCalledTimes(2);
  });
  it('closes abandoned sign-ins, and saves nothing once it gave up', async () => {
    const destroy = vi.fn(async () => {});
    let saved = 0;
    let finishing;
    const client = { connect: async () => {}, sendCode: async () => ({ phoneCodeHash: 'h', type: 'sms' }), signIn: async () => {}, getMe: async () => ({ id: 1 }), call: async () => {}, destroy };
    const logins = createLogins({
      createClient: () => client, timeoutMs: 20, keepMs: 60,
      finish: async (c, d, me, u, stillWanted) => {
        finishing = (async () => {
          await new Promise((r) => setTimeout(r, 40));
          stillWanted();
          saved += 1;
        })();
        await finishing;
      },
    });
    const { loginId, sentTo } = await logins.start('u', details);
    expect(sentTo).toBe('sms');
    await expect(logins.code('u', { loginId, code: '1' })).rejects.toThrow('did not answer');
    await finishing.catch(() => {});
    expect(saved).toBe(0);
    const second = await logins.start('u', details);
    await new Promise((r) => setTimeout(r, 90));
    await expect(logins.code('u', { loginId: second.loginId, code: '1' })).rejects.toThrow('expired');
    expect(destroy).toHaveBeenCalledTimes(2);
  });
  it('checks proxies', () => {
    expect(readProxy(null)).toBeNull();
    expect(readProxy({ type: 'socks5', host: ' p.example ', port: '1080' })).toEqual({ type: 'socks5', host: 'p.example', port: 1080 });
    expect(readProxy({ type: 'socks5', host: '10.0.0.1', port: 1, user: 'u', password: ' p ' })).toMatchObject({ user: 'u', password: ' p ' });
    for (const bad of [
      { type: 'socks5', host: 'a b', port: 1 }, { type: 'socks5', host: 'http://x/', port: 1 }, { type: 'socks5', host: 'h', port: 0 },
      { type: 'socks5', host: 'h', port: 70000 }, { type: 'socks5', host: 'h', port: 1, user: 'u' }, { type: 'http', host: 'h', port: 1 },
      { type: 'mtproto', host: 'h', port: 1, secret: '' }, { type: 'mtproto', host: 'h', port: 1, secret: 'zz' },
    ]) expect(() => readProxy(bad), JSON.stringify(bad)).toThrow();
    for (const secret of ['ab'.repeat(16), `dd${'ab'.repeat(16)}`, `ee${'ab'.repeat(16)}${Buffer.from('example.com').toString('hex')}`]) {
      expect(readProxy({ type: 'mtproto', host: 'h', port: 443, secret }).secret).toBe(secret);
    }
  });
  it('reads proxy passwords from a URL as they were typed', () => {
    const spy = newTelegramClient({ apiId: 1, apiHash: HASH, proxyUrl: 'socks5://us%40er:p%3Aw@p.example:99' });
    const found = JSON.stringify(spy, (() => {
      const seen = new Set();
      return (k, v) => (typeof v === 'object' && v !== null ? (seen.has(v) ? undefined : (seen.add(v), v)) : typeof v === 'bigint' ? String(v) : v);
    })());
    expect(found).not.toContain('us%40er');
    void spy.destroy();
  });
  it('seals so that only the same Supabase key opens it', () => {
    const sealed = seal({ a: 1 }, 'k1');
    expect([unseal(sealed, 'k1'), unseal(sealed, 'k2'), unseal('x', 'k1'), unseal(`${sealed.slice(0, -3)}AAA`, 'k1')]).toEqual([{ a: 1 }, null, null, null]);
    expect(seal({ a: 1 }, 'k1')).not.toBe(sealed);
  });
  it('treats an empty answer as nothing saved', async () => {
    expect(await loadSettings({ rpc: async () => null })).toEqual({ saved: null, has_files: false });
  });
});

describe('telegram connection', () => {
  const config = { session: 's', channelId: 1, channelAccessHash: '1' };
  it('does not wait forever', async () => {
    const destroy = vi.fn(async () => {});
    const t = createTelegram(config, { connectTimeoutMs: 10, createClient: () => ({ importSession: async () => {}, connect: () => new Promise(() => {}), destroy }) });
    await expect(t.ready()).rejects.toThrow('did not answer');
    expect([destroy.mock.calls.length, t.status().lastError]).toEqual([1, expect.stringContaining('proxy')]);
  });
  it('never reconnects once closed, even when closed while connecting', async () => {
    let release;
    const destroy = vi.fn(async () => {});
    const createClient = vi.fn(() => ({ importSession: async () => {}, connect: () => new Promise((r) => { release = r; }), getMe: async () => ({ id: 1 }), destroy }));
    const t = createTelegram(config, { createClient });
    const ready = t.ready();
    ready.catch(() => {});
    await new Promise((r) => setImmediate(r));
    const closing = t.close();
    release();
    await closing;
    await expect(ready).rejects.toThrow('replaced');
    await expect(t.ready()).rejects.toThrow('replaced');
    expect([createClient.mock.calls.length, destroy.mock.calls.length]).toEqual([1, 1]);
  });
});
