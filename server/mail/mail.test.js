import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { describe, it, before, after } from 'node:test';
import express from 'express';
import { buildMessage, parseRecipients, readDraft, textToHtml } from './compose.js';
import { createImapClient, createImapPool, createSmtpTransport, testConnection } from './connect.js';
import { explainMailError } from './errors.js';
import { createMail } from './index.js';
import { decodeText, decodeTransfer, describeParts, searchCriteria, shapeFolders } from './mailbox.js';
import { isPublicMailAddress, resolveMailHost } from './net-guard.js';
import { PROVIDERS, publicProviders, resolveServers } from './providers.js';
import { createMailRouter } from './routes.js';
import { createSealer } from './secrets.js';

const KEY = randomBytes(32).toString('base64');
const quiet = { log() {}, warn() {}, error() {} };

describe('provider presets', () => {
  it('fills the official servers for each known provider', () => {
    assert.deepEqual(resolveServers('hostinger'), {
      imap: { host: 'imap.hostinger.com', port: 993, security: 'tls' },
      smtp: { host: 'smtp.hostinger.com', port: 465, security: 'tls' },
    });
    assert.deepEqual(resolveServers('godaddy'), {
      imap: { host: 'imap.secureserver.net', port: 993, security: 'tls' },
      smtp: { host: 'smtpout.secureserver.net', port: 465, security: 'tls' },
    });
    assert.deepEqual(resolveServers('gmail'), {
      imap: { host: 'imap.gmail.com', port: 993, security: 'tls' },
      smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls' },
    });
  });

  it('ignores servers typed for a preset provider', () => {
    const servers = resolveServers('gmail', { imap: { host: '127.0.0.1', port: 143, security: 'none' } });
    assert.equal(servers.imap.host, 'imap.gmail.com');
  });

  it('checks what is typed for Other', () => {
    const servers = resolveServers('other', {
      imap: { host: 'Mail.Example.com.', port: 993, security: 'tls' },
      smtp: { host: 'mail.example.com', port: 587, security: 'starttls' },
    });
    assert.equal(servers.imap.host, 'mail.example.com');
    assert.throws(() => resolveServers('other', { imap: { host: 'mail.example.com', port: 22, security: 'tls' }, smtp: { host: 'mail.example.com', port: 587, security: 'starttls' } }), /port should be 993, 143/);
    assert.throws(() => resolveServers('other', { imap: { host: 'mail.example.com', port: 143, security: 'none' }, smtp: { host: 'mail.example.com', port: 587, security: 'starttls' } }), /security/);
    assert.throws(() => resolveServers('other', { imap: { host: 'http://x', port: 993, security: 'tls' }, smtp: {} }), /should be a name/);
    assert.throws(() => resolveServers('nope'), /Choose a mail provider/);
  });

  it('Gmail does not copy sent mail twice; the others save it', () => {
    assert.equal(PROVIDERS.gmail.saveSent, false);
    assert.equal(PROVIDERS.hostinger.saveSent, true);
    assert.equal(PROVIDERS.godaddy.saveSent, true);
  });

  it('lists four providers for the browser, in order', () => {
    assert.deepEqual(publicProviders().map((p) => p.id), ['hostinger', 'godaddy', 'gmail', 'other']);
    assert.equal(publicProviders().find((p) => p.id === 'gmail').passwordLabel, 'App password');
  });
});

describe('sealed passwords', () => {
  it('opens what it sealed, for the same account only', () => {
    const sealer = createSealer({ MAIL_ENCRYPTION_KEY: KEY });
    const sealed = sealer.seal('account-1', { password: 'hunter2' });
    assert.ok(!sealed.includes('hunter2'));
    assert.match(sealed, /^v1:[0-9a-f]{8}:/);
    assert.deepEqual(sealer.unseal('account-1', sealed), { password: 'hunter2' });
    assert.throws(() => sealer.unseal('account-2', sealed));
  });

  it('needs the right key, and reads the previous key while rotating', () => {
    const oldKey = randomBytes(32).toString('hex');
    const sealed = createSealer({ MAIL_ENCRYPTION_KEY: oldKey }).seal('a', { password: 'x' });
    assert.throws(() => createSealer({ MAIL_ENCRYPTION_KEY: KEY }).unseal('a', sealed), /cannot be read/);
    const rotating = createSealer({ MAIL_ENCRYPTION_KEY: KEY, MAIL_ENCRYPTION_KEY_PREVIOUS: oldKey });
    assert.deepEqual(rotating.unseal('a', sealed), { password: 'x' });
    assert.equal(rotating.isStale(sealed), true);
  });

  it('refuses a short key and is off without one', () => {
    assert.throws(() => createSealer({ MAIL_ENCRYPTION_KEY: 'short' }), /32 random bytes/);
    assert.equal(createSealer({}), null);
  });
});

describe('server address guard', () => {
  const fakeDns = (answers) => async (name) => answers[name] ?? Promise.reject(Object.assign(new Error('nx'), { code: 'ENOTFOUND' }));

  it('blocks local, private and metadata addresses', async () => {
    for (const host of ['127.0.0.1', '10.0.0.5', '192.168.1.1', '172.16.0.1', '169.254.169.254', '::1', '::ffff:127.0.0.1', 'fd00::1', '0.0.0.0', 'localhost', 'db.internal', 'printer.local']) {
      await assert.rejects(resolveMailHost(host), /private or local/, host);
    }
    assert.equal(isPublicMailAddress('2002:7f00:1::'), false);
  });

  it('blocks a public-looking name that resolves to a private address', async () => {
    const lookup = fakeDns({ 'mail.evil.example': [{ address: '93.184.216.34', family: 4 }, { address: '10.1.2.3', family: 4 }] });
    await assert.rejects(resolveMailHost('mail.evil.example', { lookup }), /private or local/);
  });

  it('connects to the checked address and keeps the name for the certificate', async () => {
    const lookup = fakeDns({ 'imap.example.com': [{ address: '93.184.216.34', family: 4 }] });
    assert.deepEqual(await resolveMailHost('imap.example.com', { lookup }), { address: '93.184.216.34', servername: 'imap.example.com' });
    await assert.rejects(resolveMailHost('missing.example.com', { lookup }), /was not found/);
  });

  it('allows local servers only when asked (development)', async () => {
    const lookup = fakeDns({ localhost: [{ address: '127.0.0.1', family: 4 }] });
    assert.equal((await resolveMailHost('localhost', { allowPrivate: true, lookup })).address, '127.0.0.1');
  });

  it('builds IMAP and SMTP clients against the checked address', async () => {
    const lookup = fakeDns({ 'imap.example.com': [{ address: '93.184.216.34', family: 4 }], 'smtp.example.com': [{ address: '93.184.216.35', family: 4 }] });
    const login = { user: 'u', pass: 'p' };
    const imap = await createImapClient({ host: 'imap.example.com', port: 993, security: 'tls' }, login, { lookup });
    assert.equal(imap.host, '93.184.216.34');
    assert.equal(imap.servername, 'imap.example.com');
    const smtp = await createSmtpTransport({ host: 'smtp.example.com', port: 587, security: 'starttls' }, login, { lookup });
    assert.equal(smtp.options.host, '93.184.216.35');
    assert.equal(smtp.options.requireTLS, true);
    assert.equal(smtp.options.tls.servername, 'smtp.example.com');
    assert.equal(smtp.options.tls.rejectUnauthorized, true);
    smtp.close();
    await assert.rejects(createImapClient({ host: '169.254.169.254', port: 993, security: 'tls' }, login), /private or local/);
  });
});

describe('error messages', () => {
  it('says what to fix', () => {
    assert.equal(explainMailError({ authenticationFailed: true }).code, 'auth_failed');
    assert.equal(explainMailError({ code: 'EAUTH', response: '535 5.7.8 Username and Password not accepted' }, { side: 'smtp' }).code, 'auth_failed');
    assert.equal(explainMailError({ authenticationFailed: true }, { provider: 'gmail' }).code, 'app_password_required');
    assert.equal(explainMailError({ code: 'EAUTH', response: '534-5.7.9 Application-specific password required' }).code, 'app_password_required');
    assert.equal(explainMailError({ code: 'ENOTFOUND' }).code, 'host_not_found');
    assert.equal(explainMailError({ code: 'ECONNREFUSED' }).code, 'unreachable');
    assert.equal(explainMailError({ code: 'CONNECT_TIMEOUT' }).code, 'timeout');
    assert.equal(explainMailError({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT', message: 'self-signed certificate' }).code, 'tls_failed');
    assert.equal(explainMailError({ code: 'MAIL_BLOCKED_HOST', message: 'x is a private or local address.' }).code, 'blocked_host');
  });

  it('never repeats the server reply, which can contain the user name', () => {
    const explained = explainMailError({ code: 'EAUTH', response: '535 auth failed for ana@example.com with password hunter2' });
    assert.ok(!explained.message.includes('ana@example.com'));
    assert.ok(!explained.message.includes('hunter2'));
  });
});

describe('message parts and search', () => {
  it('finds the text, the inline pictures and the attachments', () => {
    const structure = {
      type: 'multipart/mixed', childNodes: [
        { part: '1', type: 'multipart/alternative', childNodes: [
          { part: '1.1', type: 'text/plain' },
          { part: '1.2', type: 'multipart/related', childNodes: [
            { part: '1.2.1', type: 'text/html' },
            { part: '1.2.2', type: 'image/png', id: '<logo1>', disposition: 'inline', dispositionParameters: { filename: 'logo.png' }, encoding: 'base64', size: 400 },
          ] },
        ] },
        { part: '2', type: 'application/pdf', disposition: 'attachment', dispositionParameters: { filename: 'invoice.pdf' }, encoding: 'base64', size: 4000 },
        { part: '3', type: 'message/rfc822' },
      ],
    };
    const parts = describeParts(structure);
    assert.equal(parts.html.part, '1.2.1');
    assert.equal(parts.text.part, '1.1');
    assert.deepEqual(parts.inline.map((p) => p.contentId), ['logo1']);
    assert.deepEqual(parts.attachments.map((a) => [a.part, a.filename, a.size]), [['2', 'invoice.pdf', 3000], ['3', 'message.eml', 0]]);
  });

  it('decodes quoted-printable and old charsets', () => {
    assert.equal(decodeText(decodeTransfer(Buffer.from('caf=C3=A9 =\nok'), 'quoted-printable'), 'utf-8'), 'café ok');
    assert.equal(decodeText(decodeTransfer(Buffer.from('Y2Fm6Q=='), 'base64'), 'iso-8859-1'), 'café');
    assert.equal(decodeText(Buffer.from('plain'), 'x-unknown-charset'), 'plain');
  });

  it('reads a single-part message as part 1', () => {
    assert.equal(describeParts({ type: 'text/plain' }).text.part, '1');
  });

  it('builds IMAP search criteria', () => {
    assert.equal(searchCriteria({}), null);
    assert.deepEqual(searchCriteria({ filter: 'unread' }), { seen: false });
    assert.deepEqual(searchCriteria({ query: 'invoice', filter: 'starred', gmail: true }), { flagged: true, gmraw: 'invoice' });
    const fields = searchCriteria({ from: 'ana@x.com', subject: 'quote', since: new Date('2026-01-01T00:00:00Z'), before: new Date('2026-02-01T00:00:00Z') });
    assert.equal(fields.from, 'ana@x.com');
    assert.equal(fields.subject, 'quote');
    assert.equal(fields.since.toISOString(), '2026-01-01T00:00:00.000Z');
    assert.equal(fields.before.toISOString(), '2026-02-01T00:00:00.000Z');
    assert.equal(searchCriteria({ query: 'a"b\r\nc' }).or[0].subject, 'a b c');
  });

  it('orders folders and finds their roles', () => {
    const folders = shapeFolders([
      { path: 'Work', name: 'Work', flags: new Set() },
      { path: '[Gmail]', name: '[Gmail]', flags: new Set(['\\Noselect']) },
      { path: '[Gmail]/Trash', name: 'Trash', specialUse: '\\Trash', flags: new Set() },
      { path: '[Gmail]/All Mail', name: 'All Mail', specialUse: '\\All', flags: new Set() },
      { path: '[Gmail]/Starred', name: 'Starred', specialUse: '\\Flagged', flags: new Set() },
      { path: 'INBOX', name: 'INBOX', specialUse: '\\Inbox', flags: new Set(), status: { unseen: 3, messages: 10 } },
      { path: '[Gmail]/Sent Mail', name: 'Sent Mail', specialUse: '\\Sent', flags: new Set() },
    ]);
    assert.deepEqual(folders.map((f) => [f.path, f.role]), [
      ['INBOX', 'inbox'], ['[Gmail]/Sent Mail', 'sent'], ['[Gmail]/All Mail', 'archive'], ['[Gmail]/Trash', 'trash'], ['Work', null],
    ]);
    assert.equal(folders[0].unread, 3);
  });
});

describe('composing', () => {
  it('checks recipients', () => {
    assert.deepEqual(parseRecipients('Ana <ana@example.com>, bo@example.org', 'To'), [
      { name: 'Ana', address: 'ana@example.com' }, { name: '', address: 'bo@example.org' },
    ]);
    assert.throws(() => parseRecipients('not-an-address', 'To'), /To: "not-an-address" is not an email address/);
    assert.throws(() => readDraft({ to: '' }), /Add at least one recipient/);
    assert.equal(readDraft({ to: '' }, { requireRecipients: false }).to.length, 0);
  });

  it('caps attachments at 25 MB', () => {
    const big = Buffer.alloc(26 * 1024 * 1024).toString('base64');
    assert.throws(() => readDraft({ to: 'a@b.co', attachments: [{ name: 'x.bin', data: big }] }), /limit is 25 MB/);
  });

  it('cleans attachment names and header injection', () => {
    const draft = readDraft({ to: 'a@b.co', subject: 'Hi\r\nBcc: evil@x.com', attachments: [{ name: '..\\..\\etc/passwd', data: 'aGk=', type: 'text/plain' }] });
    assert.equal(draft.subject, 'Hi Bcc: evil@x.com');
    assert.equal(draft.uploads[0].filename, 'passwd');
  });

  it('escapes text when making HTML', () => {
    const html = textToHtml('<script>x</script>\n> quoted https://example.com');
    assert.ok(!html.includes('<script>'));
    assert.match(html, /<blockquote/);
    assert.match(html, /<a href="https:\/\/example.com">/);
  });

  it('sends the formatted body with importance and receipts', async () => {
    const draft = readDraft({
      to: 'ana@example.com', subject: 'Quote', text: 'Plain', html: '<p>Quote</p>',
      importance: 'high', sensitivity: 'private', readReceipt: true, deliveryReceipt: true,
    });
    assert.equal(draft.html, '<p>Quote</p>');
    assert.equal(draft.importance, 'high');
    assert.equal(draft.sensitivity, 'private');
    const built = await buildMessage({ email: 'me@example.com', display_name: 'Me' }, draft);
    const raw = built.raw.toString();
    assert.match(raw, /Importance: High/);
    assert.match(raw, /X-Priority: 1/);
    assert.match(raw, /Sensitivity: Private/);
    assert.match(raw, /Disposition-Notification-To: me@example.com/);
    assert.match(raw, /Return-Receipt-To: me@example.com/);
  });

  it('refuses an oversized body and takes a whole message by reference', () => {
    assert.throws(() => readDraft({ to: 'a@b.co', html: 'x'.repeat(500_001) }), /too long/);
    assert.equal(readDraft({ to: 'a@b.co', importance: 'nonsense' }).importance, 'normal');
    const draft = readDraft({ to: 'a@b.co', attachments: [{ ref: { folder: 'INBOX', uid: 3, part: 'raw', raw: true, filename: 'note.eml' } }] });
    assert.deepEqual(draft.refs, [{ folder: 'INBOX', uid: 3, raw: true, filename: 'note.eml' }]);
  });

  it('keeps Bcc out of what is sent but in the saved copy', async () => {
    const draft = readDraft({ to: 'a@example.com', bcc: 'secret@example.com', subject: 'Hello', text: 'Body' });
    const built = await buildMessage({ email: 'me@example.com', display_name: 'Me' }, draft);
    assert.ok(!built.raw.toString().includes('secret@example.com'));
    assert.match(built.copy.toString(), /Bcc: secret@example.com/);
    assert.deepEqual(built.envelope.to, ['a@example.com', 'secret@example.com']);
  });
});

// ---- The router, with an in-memory database ----

function memoryStore() {
  const accounts = new Map();
  const secrets = new Map();
  const users = { 'token-a': 'user-a', 'token-b': 'user-b' };
  const pub = (row) => {
    const { user_id: _u, ...rest } = row;
    return rest;
  };
  return {
    accounts, secrets,
    async userId(token) { return users[token] ?? null; },
    async list(userId) { return [...accounts.values()].filter((a) => a.user_id === userId).map(pub); },
    async get(userId, id) {
      const row = accounts.get(id);
      if (!row || row.user_id !== userId) throw Object.assign(new (await import('./errors.js')).MailError(404, 'not_found', 'This mail account was not found.'));
      return { account: pub(row), sealed: secrets.get(id) ?? null };
    },
    async count(userId) { return (await this.list(userId)).length; },
    async insert(row, sealed) {
      const full = { ...row, auth_type: 'password', created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
      accounts.set(row.id, full);
      secrets.set(row.id, sealed);
      return pub(full);
    },
    async update(userId, id, patch) {
      const { account } = await this.get(userId, id);
      const row = { ...accounts.get(id), ...patch, updated_at: new Date(Date.now() + 1).toISOString() };
      accounts.set(id, row);
      return pub({ ...account, ...row });
    },
    async setSecret(userId, id, sealed) { await this.get(userId, id); secrets.set(id, sealed); },
    async remove(userId, id) { await this.get(userId, id); accounts.delete(id); secrets.delete(id); },
  };
}

async function serve(router) {
  const app = express();
  app.use('/api/mail', router);
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/mail`;
  const call = async (path, { token = 'token-a', method = 'GET', json } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { 'Content-Type': 'application/json' } : {}) },
      body: json ? JSON.stringify(json) : undefined,
    });
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: response.status, body, text, headers: response.headers };
  };
  return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

describe('mail API permissions', () => {
  let api;
  let store;
  const tested = [];
  before(async () => {
    store = memoryStore();
    const connector = {
      async testConnection(servers, login, options) {
        tested.push({ servers, login, options });
        if (login.pass === 'wrong') throw Object.assign(new Error('fail'), { authenticationFailed: true, side: 'imap' });
        if (servers.imap.host === 'internal.example.com') {
          await resolveMailHost('127.0.0.1', options);
        }
      },
      createImapClient: async () => { throw new Error('not used'); },
      createSmtpTransport: async () => { throw new Error('not used'); },
    };
    api = await serve(createMailRouter({ store, sealer: createSealer({ MAIL_ENCRYPTION_KEY: KEY }), connector, pool: createImapPool(), log: quiet }));
  });
  after(() => api.close());

  it('needs a signed-in user', async () => {
    assert.equal((await api.call('/accounts', { token: null })).status, 401);
    assert.equal((await api.call('/accounts', { token: 'forged' })).status, 401);
    assert.equal((await api.call('/providers', { token: null })).status, 200);
  });

  it('tests the login before saving, with a clear error', async () => {
    const bad = await api.call('/accounts', { method: 'POST', json: { provider: 'hostinger', email: 'ana@acme.com', password: 'wrong' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'auth_failed');
    assert.equal(store.accounts.size, 0);
  });

  it('saves with the preset servers and never returns the password', async () => {
    const res = await api.call('/accounts', { method: 'POST', json: { provider: 'hostinger', email: 'Ana@Acme.com', password: 'S3cret-pass', label: 'Work', imap: { host: 'evil.example', port: 1, security: 'none' } } });
    assert.equal(res.status, 201);
    assert.equal(res.body.account.imap_host, 'imap.hostinger.com');
    assert.equal(res.body.account.email, 'ana@acme.com');
    assert.ok(!res.text.includes('S3cret-pass'));
    assert.ok(!res.text.includes('v1:'));
    const sealed = store.secrets.get(res.body.account.id);
    assert.ok(sealed.startsWith('v1:') && !sealed.includes('S3cret-pass'));
    const list = await api.call('/accounts');
    assert.ok(!list.text.includes('S3cret-pass') && !list.text.includes('sealed'));
  });

  it('strips spaces from a Gmail app password', async () => {
    await api.call('/accounts', { token: 'token-b', method: 'POST', json: { provider: 'gmail', email: 'bo@gmail.com', password: 'abcd efgh ijkl mnop' } });
    assert.equal(tested.at(-1).login.pass, 'abcdefghijklmnop');
  });

  it("keeps people out of each other's accounts", async () => {
    const [mine] = (await api.call('/accounts')).body.accounts;
    for (const [method, path, json] of [
      ['GET', `/accounts/${mine.id}/folders`],
      ['GET', `/accounts/${mine.id}/messages?folder=INBOX`],
      ['GET', `/accounts/${mine.id}/message?folder=INBOX&uid=1`],
      ['GET', `/accounts/${mine.id}/attachment?folder=INBOX&uid=1&part=2`],
      ['POST', `/accounts/${mine.id}/send`, { to: 'x@y.co', text: 'hi' }],
      ['POST', `/accounts/${mine.id}/messages/delete`, { folder: 'INBOX', uids: [1] }],
      ['PATCH', `/accounts/${mine.id}`, { label: 'Mine now' }],
      ['PUT', `/accounts/${mine.id}/login`, { password: 'x' }],
      ['DELETE', `/accounts/${mine.id}`],
    ]) {
      const res = await api.call(path, { token: 'token-b', method, json });
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    assert.equal((await api.call('/accounts', { token: 'token-b' })).body.accounts.every((a) => a.id !== mine.id), true);
    assert.equal(store.accounts.get(mine.id).label, 'Work');
  });

  it('refuses internal addresses under Other', async () => {
    const res = await api.call('/accounts/test', { method: 'POST', json: {
      provider: 'other', email: 'x@internal.example.com', password: 'p',
      imap: { host: 'internal.example.com', port: 993, security: 'tls' },
      smtp: { host: 'internal.example.com', port: 465, security: 'tls' },
    } });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'blocked_host');
    const plain = await api.call('/accounts/test', { method: 'POST', json: {
      provider: 'other', email: 'x@example.com', password: 'p',
      imap: { host: 'mail.example.com', port: 143, security: 'none' },
      smtp: { host: 'mail.example.com', port: 25, security: 'none' },
    } });
    assert.equal(plain.status, 400);
    assert.match(plain.body.error, /security/);
  });

  it('limits setup attempts', async () => {
    let last;
    for (let i = 0; i < 12; i += 1) last = await api.call('/accounts/test', { method: 'POST', json: { provider: 'gmail', email: 'z@gmail.com', password: 'wrong' } });
    assert.equal(last.status, 429);
  });

  it('removes an account', async () => {
    const [mine] = (await api.call('/accounts')).body.accounts;
    assert.equal((await api.call(`/accounts/${mine.id}`, { method: 'DELETE' })).status, 200);
    assert.equal(store.secrets.has(mine.id), false);
  });
});

describe('mail API without setup', () => {
  it('answers 503 until the key is set', async () => {
    const api = await serve(createMail({ VITE_SUPABASE_URL: 'http://x', SUPABASE_SERVICE_ROLE_KEY: 'k' }, quiet));
    const res = await api.call('/accounts');
    assert.equal(res.status, 503);
    assert.match(res.body.reason, /MAIL_ENCRYPTION_KEY/);
    await api.close();
  });
});

// ---- End to end against a throwaway mail server ----
// Run GreenMail first (see README, "Mail"), then set MAIL_TEST_SERVER=127.0.0.1.

const greenmail = process.env.MAIL_TEST_SERVER;
describe('mail end to end (GreenMail)', { skip: !greenmail && 'set MAIL_TEST_SERVER to run' }, () => {
  let api;
  let pool;
  let accountId;
  let bobId;
  const imap = { host: greenmail, port: 3143, security: 'none' };
  const smtp = { host: greenmail, port: 3025, security: 'none' };
  const stamp = Date.now();

  before(async () => {
    const store = memoryStore();
    api = await serve(createMailRouter({
      store,
      sealer: createSealer({ MAIL_ENCRYPTION_KEY: KEY }),
      connector: { createImapClient, createSmtpTransport, testConnection },
      pool: (pool = createImapPool()),
      allowPrivate: true,
      log: quiet,
    }));
  });
  after(async () => {
    pool.close();
    await api.close();
  });

  it('reports a wrong password clearly', async () => {
    const res = await api.call('/accounts/test', { method: 'POST', json: { provider: 'other', email: 'alice@flow.test', password: 'nope', imap, smtp } });
    assert.equal(res.body.code, 'auth_failed');
  });

  it('reports an unreachable server clearly', async () => {
    const res = await api.call('/accounts/test', { method: 'POST', json: { provider: 'other', email: 'alice@flow.test', password: 'alice-pass', imap: { ...imap, port: 9 }, smtp } });
    assert.equal(res.body.code, 'unreachable');
  });

  it('connects two mailboxes', async () => {
    const alice = await api.call('/accounts', { method: 'POST', json: { provider: 'other', email: 'alice@flow.test', password: 'alice-pass', display_name: 'Alice', imap, smtp } });
    assert.equal(alice.status, 201, alice.text);
    accountId = alice.body.account.id;
    const bob = await api.call('/accounts', { method: 'POST', json: { provider: 'other', email: 'bob@flow.test', password: 'bob-pass', label: 'Bob', imap, smtp } });
    bobId = bob.body.account.id;
  });

  it('sends with an attachment, files it in Sent, and it arrives', async () => {
    const res = await api.call(`/accounts/${bobId}/send`, { method: 'POST', json: {
      to: 'Alice <alice@flow.test>', bcc: 'bob@flow.test', subject: `Report ${stamp}`, text: 'Hello Alice,\n\nThe report is attached.',
      attachments: [{ name: 'report.txt', type: 'text/plain', data: Buffer.from('numbers').toString('base64') }],
    } });
    assert.equal(res.status, 200, res.text);
    const sent = await api.call(`/accounts/${bobId}/messages?folder=Sent`);
    assert.ok(sent.body.messages.some((m) => m.subject === `Report ${stamp}`));
  });

  it('lists, searches and reads it, and marks it read', async () => {
    const page = await api.call(`/accounts/${accountId}/messages?folder=INBOX`);
    const item = page.body.messages.find((m) => m.subject === `Report ${stamp}`);
    assert.ok(item && !item.seen && item.attachments);
    const found = await api.call(`/accounts/${accountId}/messages?folder=INBOX&q=${encodeURIComponent(`Report ${stamp}`)}`);
    assert.equal(found.body.messages.length, 1);
    const read = await api.call(`/accounts/${accountId}/message?folder=INBOX&uid=${item.uid}`);
    assert.match(read.body.message.text, /The report is attached/);
    assert.match(read.body.message.html, /<blockquote|Hello Alice/);
    assert.equal(read.body.message.attachments[0].filename, 'report.txt');
    const file = await api.call(`/accounts/${accountId}/attachment?folder=INBOX&uid=${item.uid}&part=${read.body.message.attachments[0].part}`);
    assert.equal(file.text, 'numbers');
    assert.match(file.headers.get('content-disposition'), /^attachment; filename="report.txt"/);
    assert.equal(file.headers.get('content-type'), 'application/octet-stream');
    const after = await api.call(`/accounts/${accountId}/messages?folder=INBOX&q=${encodeURIComponent(`Report ${stamp}`)}`);
    assert.equal(after.body.messages[0].seen, true);
  });

  it('replies in the same thread', async () => {
    const page = await api.call(`/accounts/${accountId}/messages?folder=INBOX&q=${encodeURIComponent(`Report ${stamp}`)}`);
    const original = (await api.call(`/accounts/${accountId}/message?folder=INBOX&uid=${page.body.messages[0].uid}`)).body.message;
    const reply = await api.call(`/accounts/${accountId}/send`, { method: 'POST', json: {
      to: 'bob@flow.test', subject: `Re: Report ${stamp}`, text: 'Thanks!\n\n> The report is attached.',
      inReplyTo: original.messageId, references: [...original.references, original.messageId],
      answering: { folder: 'INBOX', uid: original.uid },
    } });
    assert.equal(reply.status, 200, reply.text);
    const bobInbox = await api.call(`/accounts/${bobId}/messages?folder=INBOX&q=${encodeURIComponent(`Re: Report ${stamp}`)}`);
    const got = (await api.call(`/accounts/${bobId}/message?folder=INBOX&uid=${bobInbox.body.messages[0].uid}`)).body.message;
    const thread = await api.call(`/accounts/${bobId}/thread`, { method: 'POST', json: { folder: 'INBOX', uid: got.uid, messageId: got.messageId, inReplyTo: got.inReplyTo, references: got.references } });
    assert.ok(thread.body.messages.some((m) => m.subject === `Report ${stamp}`), thread.text);
    const answered = await api.call(`/accounts/${accountId}/messages?folder=INBOX&q=${encodeURIComponent(`Report ${stamp}`)}`);
    assert.equal(answered.body.messages.find((m) => m.uid === original.uid).answered, true);
  });

  it('forwards an attachment by reference', async () => {
    const page = await api.call(`/accounts/${accountId}/messages?folder=INBOX&q=${encodeURIComponent(`Report ${stamp}`)}`);
    const original = page.body.messages.find((m) => m.subject === `Report ${stamp}`);
    const message = (await api.call(`/accounts/${accountId}/message?folder=INBOX&uid=${original.uid}`)).body.message;
    const res = await api.call(`/accounts/${accountId}/send`, { method: 'POST', json: {
      to: 'bob@flow.test', subject: `Fwd: Report ${stamp}`, text: 'FYI',
      attachments: [{ ref: { folder: 'INBOX', uid: original.uid, part: message.attachments[0].part } }],
    } });
    assert.equal(res.status, 200, res.text);
    const fwd = await api.call(`/accounts/${bobId}/messages?folder=INBOX&q=${encodeURIComponent(`Fwd: Report ${stamp}`)}`);
    assert.equal(fwd.body.messages[0].attachments, true);
  });

  it('saves and replaces a draft', async () => {
    const first = await api.call(`/accounts/${accountId}/drafts`, { method: 'POST', json: {
      to: '', subject: `Draft ${stamp}`, text: 'one',
      attachments: [{ name: 'plan.txt', type: 'text/plain', data: Buffer.from('the plan').toString('base64') }],
    } });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.body.attachments[0].filename, 'plan.txt');
    // The second save points at the file in the first copy instead of uploading it again.
    const second = await api.call(`/accounts/${accountId}/drafts`, { method: 'POST', json: {
      to: 'bob@flow.test', subject: `Draft ${stamp}`, text: 'two', draft: first.body.draft,
      attachments: [{ ref: { folder: first.body.draft.folder, uid: first.body.draft.uid, part: first.body.attachments[0].part } }],
    } });
    assert.equal(second.status, 200, second.text);
    const drafts = await api.call(`/accounts/${accountId}/messages?folder=${encodeURIComponent(second.body.draft.folder)}&q=${encodeURIComponent(`Draft ${stamp}`)}`);
    assert.equal(drafts.body.messages.length, 1);
    assert.equal(drafts.body.messages[0].draft, true);
    const saved = await api.call(`/accounts/${accountId}/message?folder=${encodeURIComponent(second.body.draft.folder)}&uid=${second.body.draft.uid}`);
    assert.equal(saved.body.message.text.trim(), 'two');
    const file = await api.call(`/accounts/${accountId}/attachment?folder=${encodeURIComponent(second.body.draft.folder)}&uid=${second.body.draft.uid}&part=${second.body.attachments[0].part}`);
    assert.equal(file.text, 'the plan');
  });

  it('stars, archives, moves, deletes and empties', async () => {
    const page = await api.call(`/accounts/${accountId}/messages?folder=INBOX&q=${encodeURIComponent(`Report ${stamp}`)}`);
    const uid = page.body.messages[0].uid;
    await api.call(`/accounts/${accountId}/messages/flags`, { method: 'POST', json: { folder: 'INBOX', uids: [uid], flagged: true, seen: false } });
    const starred = await api.call(`/accounts/${accountId}/messages?folder=INBOX&filter=starred`);
    assert.ok(starred.body.messages.some((m) => m.uid === uid && m.flagged && !m.seen));
    const archived = await api.call(`/accounts/${accountId}/messages/move`, { method: 'POST', json: { folder: 'INBOX', uids: [uid], role: 'archive' } });
    assert.equal(archived.body.to, 'Archive');
    const inArchive = await api.call(`/accounts/${accountId}/messages?folder=Archive`);
    const archivedUid = inArchive.body.messages.find((m) => m.subject === `Report ${stamp}`).uid;
    const trashed = await api.call(`/accounts/${accountId}/messages/delete`, { method: 'POST', json: { folder: 'Archive', uids: [archivedUid] } });
    assert.equal(trashed.body.permanent, false);
    const trash = await api.call(`/accounts/${accountId}/messages?folder=Trash`);
    const trashUid = trash.body.messages.find((m) => m.subject === `Report ${stamp}`).uid;
    const gone = await api.call(`/accounts/${accountId}/messages/delete`, { method: 'POST', json: { folder: 'Trash', uids: [trashUid] } });
    assert.equal(gone.body.permanent, true);
  });

  it('manages custom folders but protects the standard ones', async () => {
    const made = await api.call(`/accounts/${accountId}/folders`, { method: 'POST', json: { name: `Clients ${stamp}` } });
    assert.equal(made.status, 201, made.text);
    const renamed = await api.call(`/accounts/${accountId}/folders`, { method: 'PATCH', json: { path: made.body.path, name: `Customers ${stamp}` } });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal((await api.call(`/accounts/${accountId}/folders`, { method: 'PATCH', json: { path: 'Trash', name: 'Bin' } })).body.code, 'protected_folder');
    assert.equal((await api.call(`/accounts/${accountId}/folders?path=${encodeURIComponent(renamed.body.path)}`, { method: 'DELETE' })).status, 200);
    assert.equal((await api.call(`/accounts/${accountId}/messages?folder=${encodeURIComponent('Nope')}`)).status, 404);
  });

  it('shows every inbox together and the counts per account', async () => {
    const unified = await api.call('/unified?limit=300');
    assert.ok(unified.body.messages.some((m) => m.accountId === accountId));
    assert.ok(unified.body.messages.some((m) => m.accountId === bobId));
    const overview = await api.call('/overview');
    const alice = overview.body.accounts.find((a) => a.id === accountId);
    assert.equal(alice.error, null);
    assert.equal(alice.folders[0].role, 'inbox');
    assert.equal(typeof alice.folders[0].unread, 'number');
  });
});
