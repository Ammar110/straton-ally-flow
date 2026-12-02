import { randomUUID } from 'node:crypto';
import express from 'express';
import { createRateLimiter } from '../drive/http.js';
import { contentDisposition } from '../drive/http.js';
import { readDraft } from './compose.js';
import { explainMailError, logLine, MailError } from './errors.js';
import * as box from './mailbox.js';
import { createPrefsRouter } from './prefs-routes.js';
import { PROVIDERS, publicProviders, resolveServers } from './providers.js';
import { deliverMessage } from './send.js';
import { MAX_ACCOUNTS } from './store.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MESSAGE_ID = /^<[^<>\s]{1,250}>$/;
const OVERVIEW_TIMEOUT_MS = 20_000;
const UNIFIED_MAX = 300;

const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function text(value, max, label, { required = false } = {}) {
  const clean = String(value ?? '').replace(/[\r\n\0]+/g, ' ').trim();
  if (required && !clean) throw new MailError(400, 'missing', `${label} is missing.`);
  if (clean.length > max) throw new MailError(400, 'too_long', `${label} is too long.`);
  return clean;
}

function folderParam(value) {
  if (typeof value !== 'string' || !value || value.length > 500 || /[\r\n\0]/.test(value)) throw new MailError(400, 'bad_folder', 'Choose a folder.');
  return value;
}

function uidParam(value) {
  const uid = Number(value);
  if (!Number.isInteger(uid) || uid < 1) throw new MailError(400, 'bad_message', 'Choose a message.');
  return uid;
}

function uidsParam(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500) throw new MailError(400, 'bad_message', 'Choose up to 500 messages.');
  return [...new Set(value.map(uidParam))];
}

function emailParam(value) {
  const email = text(value, 254, 'Email address', { required: true }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new MailError(400, 'bad_email', 'Enter a full email address, like you@yourcompany.com.');
  return email;
}

/** Cross-origin access for a website hosted apart from the Node server. Bearer tokens only, never cookies. */
function headers(allowedOrigins) {
  return (req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const { origin } = req.headers;
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Max-Age', '600');
        return res.sendStatus(204);
      }
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    return next();
  };
}

/** A router that only says Mail isn't set up. */
export function createUnavailableRouter(reason, allowedOrigins = []) {
  const router = express.Router();
  router.use(headers(allowedOrigins));
  router.use((req, res) => res.status(503).json({ error: 'Mail is not set up on this server yet. An admin needs to finish the setup.', reason }));
  return router;
}

/**
 * The /api/mail router.
 * store: see store.js. sealer: see secrets.js.
 * connector: { testConnection, createImapClient, createSmtpTransport } from connect.js.
 * pool: an IMAP pool from connect.js.
 */
export function createMailRouter({ store, prefs = null, sealer, connector, pool, allowPrivate = false, allowedOrigins = [], log = console }) {
  const router = express.Router();
  const netOptions = { allowPrivate };
  const setupLimit = createRateLimiter({ limit: 10, windowMs: 10 * 60_000 });
  const sendLimit = createRateLimiter({ limit: 60, windowMs: 10 * 60_000 });
  const anyLimit = createRateLimiter({ limit: 900, windowMs: 60_000 });

  router.use(headers(allowedOrigins));
  router.use(express.json({ limit: '36mb' }));

  router.get('/providers', (req, res) => res.json({ providers: publicProviders() }));

  // Everything below needs a signed-in, active Flow user.
  router.use(wrap(async (req, res, next) => {
    const token = /^Bearer (.+)$/i.exec(req.get('authorization') ?? '')?.[1];
    const userId = token ? await store.userId(token) : null;
    if (!userId) throw new MailError(401, 'signed_out', 'Please sign in again.');
    if (!anyLimit(userId)) throw new MailError(429, 'slow_down', 'Too many requests. Wait a moment and try again.');
    req.userId = userId;
    next();
  }));

  if (prefs) router.use(createPrefsRouter({ prefs }));

  /** Settings need the store; without it the server says Mail is not set up. */
  function needPrefs() {
    if (!prefs) throw new MailError(503, 'unavailable', 'Mail settings are not set up on this server yet.');
    return prefs;
  }

  /** The user's account, opened with its password. 404 for anyone else's. */
  async function loadAccount(req) {
    const accountId = req.params.accountId;
    if (!UUID.test(accountId ?? '')) throw new MailError(404, 'not_found', 'This mail account was not found.');
    const { account, sealed } = await store.get(req.userId, accountId);
    if (!sealed) throw new MailError(409, 'needs_login', 'Sign in to this mailbox again.');
    let secret;
    try {
      secret = sealer.unseal(account.id, sealed);
    } catch {
      throw new MailError(409, 'needs_login', 'Sign in to this mailbox again: its saved password cannot be read.');
    }
    return { ...account, version: account.updated_at, login: { user: account.username, pass: secret.password } };
  }

  const serversOf = (account) => ({
    imap: { host: account.imap_host, port: account.imap_port, security: account.imap_security },
    smtp: { host: account.smtp_host, port: account.smtp_port, security: account.smtp_security },
  });

  /** Runs IMAP work for an account through the pool, explaining failures. */
  async function withImap(account, fn) {
    try {
      return await pool.use({ ...account, open: () => connector.createImapClient(serversOf(account).imap, account.login, netOptions) }, fn);
    } catch (error) {
      if (!(error instanceof MailError)) log.warn(`Mail: IMAP failed for an account (${logLine(error)})`);
      throw explainMailError(error, { side: 'imap', provider: account.provider });
    }
  }

  function isoDate(value, label) {
    const date = new Date(String(value));
    if (Number.isNaN(date.getTime())) throw new MailError(400, 'bad_date', `${label} is not a valid date.`);
    return date.toISOString();
  }

  /** Adds pins, categories and follow-up dates, and hides snoozed messages. */
  async function decorate(userId, accountId, folder, page) {
    if (!prefs || page.messages.length === 0) return page;
    const uids = page.messages.map((m) => m.uid);
    const [details, snoozed] = await Promise.all([
      prefs.meta.list(userId, accountId, folder, uids),
      prefs.snoozes.list(userId, accountId, folder),
    ]);
    const marked = new Map(details.map((row) => [row.uid, row]));
    const hidden = new Set(snoozed.filter((row) => new Date(row.until) > new Date()).map((row) => row.uid));
    return {
      ...page,
      messages: page.messages.filter((m) => !hidden.has(m.uid)).map((m) => ({
        ...m,
        pinned: marked.get(m.uid)?.pinned ?? false,
        categories: marked.get(m.uid)?.categories ?? [],
        followUpAt: marked.get(m.uid)?.follow_up_at ?? null,
      })),
    };
  }

  async function decorateMessage(userId, accountId, folder, message) {
    const page = await decorate(userId, accountId, folder, { messages: [message], total: 1, page: 0, pageSize: 1, hasMore: false });
    return page.messages[0] ?? message;
  }

  async function testLogin(provider, servers, login) {
    try {
      await connector.testConnection(servers, login, netOptions);
    } catch (error) {
      throw explainMailError(error, { side: error.side ?? 'imap', provider });
    }
  }

  function readSetup(body) {
    const provider = String(body?.provider ?? '');
    if (!PROVIDERS[provider]) throw new MailError(400, 'bad_provider', 'Choose a mail provider.');
    const email = emailParam(body?.email);
    const password = String(body?.password ?? '');
    if (!password || password.length > 1000) throw new MailError(400, 'missing', 'Enter the password.');
    const username = text(body?.username || email, 254, 'User name', { required: true });
    let servers;
    try {
      servers = resolveServers(provider, body, { allowPlain: allowPrivate });
    } catch (error) {
      throw new MailError(400, 'bad_server', error.message);
    }
    return { provider, email, username, servers, password: provider === 'gmail' ? password.replace(/\s+/g, '') : password };
  }

  // ---- Accounts ----

  router.get('/accounts', wrap(async (req, res) => {
    res.json({ accounts: await store.list(req.userId) });
  }));

  router.post('/accounts/test', wrap(async (req, res) => {
    if (!setupLimit(req.userId)) throw new MailError(429, 'slow_down', 'Too many attempts. Wait ten minutes and try again.');
    const setup = readSetup(req.body);
    await testLogin(setup.provider, setup.servers, { user: setup.username, pass: setup.password });
    res.json({ ok: true });
  }));

  router.post('/accounts', wrap(async (req, res) => {
    if (!setupLimit(req.userId)) throw new MailError(429, 'slow_down', 'Too many attempts. Wait ten minutes and try again.');
    const setup = readSetup(req.body);
    if ((await store.count(req.userId)) >= MAX_ACCOUNTS) throw new MailError(400, 'too_many', `You can connect up to ${MAX_ACCOUNTS} mailboxes.`);
    await testLogin(setup.provider, setup.servers, { user: setup.username, pass: setup.password });
    const id = randomUUID();
    const row = {
      id,
      user_id: req.userId,
      provider: setup.provider,
      label: text(req.body?.label || setup.email, 60, 'Name', { required: true }),
      email: setup.email,
      display_name: text(req.body?.display_name, 120, 'Your name'),
      username: setup.username,
      imap_host: setup.servers.imap.host,
      imap_port: setup.servers.imap.port,
      imap_security: setup.servers.imap.security,
      smtp_host: setup.servers.smtp.host,
      smtp_port: setup.servers.smtp.port,
      smtp_security: setup.servers.smtp.security,
      save_sent: PROVIDERS[setup.provider].saveSent,
      position: await store.count(req.userId),
    };
    const account = await store.insert(row, sealer.seal(id, { password: setup.password }));
    res.status(201).json({ account });
  }));

  router.patch('/accounts/:accountId', wrap(async (req, res) => {
    if (!UUID.test(req.params.accountId)) throw new MailError(404, 'not_found', 'This mail account was not found.');
    const patch = {};
    if (req.body?.label !== undefined) patch.label = text(req.body.label, 60, 'Name', { required: true });
    if (req.body?.display_name !== undefined) patch.display_name = text(req.body.display_name, 120, 'Your name');
    if (req.body?.position !== undefined) {
      const position = Number(req.body.position);
      if (!Number.isInteger(position) || position < 0 || position > 1000) throw new MailError(400, 'bad_position', 'Position is not valid.');
      patch.position = position;
    }
    if (req.body?.save_sent !== undefined) patch.save_sent = req.body.save_sent === true;
    if (Object.keys(patch).length === 0) throw new MailError(400, 'nothing', 'Nothing to change.');
    res.json({ account: await store.update(req.userId, req.params.accountId, patch) });
  }));

  // A new password (or, for Other, new servers) for an existing account.
  router.put('/accounts/:accountId/login', wrap(async (req, res) => {
    if (!setupLimit(req.userId)) throw new MailError(429, 'slow_down', 'Too many attempts. Wait ten minutes and try again.');
    if (!UUID.test(req.params.accountId)) throw new MailError(404, 'not_found', 'This mail account was not found.');
    const { account } = await store.get(req.userId, req.params.accountId);
    const setup = readSetup({ ...req.body, provider: account.provider, email: account.email });
    await testLogin(setup.provider, setup.servers, { user: setup.username, pass: setup.password });
    await store.setSecret(req.userId, account.id, sealer.seal(account.id, { password: setup.password }));
    const updated = await store.update(req.userId, account.id, {
      username: setup.username,
      imap_host: setup.servers.imap.host,
      imap_port: setup.servers.imap.port,
      imap_security: setup.servers.imap.security,
      smtp_host: setup.servers.smtp.host,
      smtp_port: setup.servers.smtp.port,
      smtp_security: setup.servers.smtp.security,
    });
    pool.drop(account.id);
    res.json({ account: updated });
  }));

  router.delete('/accounts/:accountId', wrap(async (req, res) => {
    if (!UUID.test(req.params.accountId)) throw new MailError(404, 'not_found', 'This mail account was not found.');
    await store.remove(req.userId, req.params.accountId);
    pool.drop(req.params.accountId);
    res.json({ ok: true });
  }));

  // ---- Folders ----

  /** Every account with its folders and counts; one failing account doesn't stop the rest. */
  router.get('/overview', wrap(async (req, res) => {
    const accounts = await store.list(req.userId);
    const results = await Promise.all(accounts.map(async ({ id }) => {
      try {
        const account = await loadAccount({ userId: req.userId, params: { accountId: id } });
        const folders = await Promise.race([
          withImap(account, (client) => box.listFolders(client)),
          new Promise((_, reject) => setTimeout(() => reject(new MailError(504, 'timeout', 'The mail server did not answer in time.')), OVERVIEW_TIMEOUT_MS).unref?.()),
        ]);
        return { id, folders, error: null };
      } catch (error) {
        const explained = explainMailError(error);
        return { id, folders: null, error: { code: explained.code, message: explained.message } };
      }
    }));
    res.json({ accounts: results });
  }));

  router.get('/accounts/:accountId/folders', wrap(async (req, res) => {
    const account = await loadAccount(req);
    res.json({ folders: await withImap(account, (client) => box.listFolders(client)) });
  }));

  router.post('/accounts/:accountId/folders', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const parent = req.body?.parent ? folderParam(req.body.parent) : undefined;
    res.status(201).json(await withImap(account, (client) => box.createFolder(client, req.body?.name, parent)));
  }));

  router.patch('/accounts/:accountId/folders', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const path = folderParam(req.body?.path);
    res.json(await withImap(account, (client) => box.renameFolder(client, path, req.body?.name)));
  }));

  router.delete('/accounts/:accountId/folders', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const path = folderParam(req.query.path);
    await withImap(account, (client) => box.deleteFolder(client, path));
    res.json({ ok: true });
  }));

  // ---- Messages ----

  const searchText = (value, max = 200) => (typeof value === 'string' ? value.replace(/[\r\n"\\]+/g, ' ').trim().slice(0, max) : '');
  const searchDate = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? undefined : date;
  };
  const listOptions = (query) => ({
    page: Math.min(Math.max(Number.parseInt(query.page, 10) || 0, 0), 10_000),
    query: searchText(query.q),
    filter: ['unread', 'starred'].includes(query.filter) ? query.filter : undefined,
    from: searchText(query.from, 254),
    to: searchText(query.to, 254),
    subject: searchText(query.subject),
    since: searchDate(query.since),
    before: searchDate(query.before),
  });

  router.get('/accounts/:accountId/messages', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const folder = folderParam(req.query.folder);
    const page = await withImap(account, (client) => box.listMessages(client, folder, listOptions(req.query)));
    res.json(await decorate(req.userId, account.id, folder, page));
  }));

  // Every inbox together, newest first. More is loaded by asking for a higher limit.
  router.get('/unified', wrap(async (req, res) => {
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || box.PAGE_SIZE, 1), UNIFIED_MAX);
    const options = listOptions(req.query);
    const accounts = await store.list(req.userId);
    const failed = [];
    let total = 0;
    const lists = await Promise.all(accounts.map(async ({ id }) => {
      try {
        const account = await loadAccount({ userId: req.userId, params: { accountId: id } });
        const page = await withImap(account, (client) => box.listMessages(client, 'INBOX', { ...options, page: 0, pageSize: limit }));
        total += page.total;
        return page.messages.map((m) => ({ ...m, accountId: id, folder: 'INBOX' }));
      } catch (error) {
        failed.push({ id, message: explainMailError(error).message });
        return [];
      }
    }));
    const newest = lists.flat().sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, limit);
    const byAccount = new Map();
    for (const message of newest) byAccount.set(message.accountId, [...(byAccount.get(message.accountId) ?? []), message]);
    const messages = [];
    for (const [accountId, group] of byAccount) {
      const page = await decorate(req.userId, accountId, 'INBOX', { messages: group, total: group.length, page: 0, pageSize: limit, hasMore: false });
      messages.push(...page.messages);
    }
    messages.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    res.json({ messages, total, hasMore: total > limit && limit < UNIFIED_MAX, limit, failed });
  }));

  router.get('/accounts/:accountId/message', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const folder = folderParam(req.query.folder);
    const uid = uidParam(req.query.uid);
    const markSeen = req.query.peek !== '1';
    const message = await withImap(account, (client) => box.getMessage(client, folder, uid, { markSeen }));
    res.json({ message: await decorateMessage(req.userId, account.id, folder, message) });
  }));

  router.post('/accounts/:accountId/thread', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const folder = folderParam(req.body?.folder);
    const ids = (value) => (Array.isArray(value) ? value : [value]).filter((id) => typeof id === 'string' && MESSAGE_ID.test(id)).slice(-30);
    const message = {
      folder,
      uid: uidParam(req.body?.uid),
      messageId: ids(req.body?.messageId)[0] ?? null,
      inReplyTo: ids(req.body?.inReplyTo)[0] ?? null,
      references: ids(req.body?.references),
      threadId: typeof req.body?.threadId === 'string' && /^\d{1,30}$/.test(req.body.threadId) ? req.body.threadId : null,
    };
    const thread = await withImap(account, async (client) => {
      const sent = await box.roleFolder(client, 'sent', { create: false });
      const folders = [...new Set([folder, sent].filter(Boolean))];
      return box.findThread(client, folders, message);
    });
    res.json({ messages: thread });
  }));

  router.post('/accounts/:accountId/messages/flags', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const folder = folderParam(req.body?.folder);
    const uids = uidsParam(req.body?.uids);
    const flags = {
      seen: typeof req.body?.seen === 'boolean' ? req.body.seen : undefined,
      flagged: typeof req.body?.flagged === 'boolean' ? req.body.flagged : undefined,
    };
    await withImap(account, (client) => box.setFlags(client, folder, uids, flags));
    res.json({ ok: true });
  }));

  router.post('/accounts/:accountId/messages/move', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const folder = folderParam(req.body?.folder);
    const uids = uidsParam(req.body?.uids);
    const role = ['inbox', 'archive', 'spam', 'trash'].includes(req.body?.role) ? req.body.role : null;
    const to = role ? null : folderParam(req.body?.to);
    const destination = await withImap(account, async (client) => {
      const target = role === 'inbox' ? 'INBOX' : role ? await box.roleFolder(client, role) : to;
      await box.moveMessages(client, folder, uids, target);
      return target;
    });
    res.json({ ok: true, to: destination });
  }));

  router.post('/accounts/:accountId/messages/delete', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const folder = folderParam(req.body?.folder);
    const uids = uidsParam(req.body?.uids);
    res.json(await withImap(account, (client) => box.deleteMessages(client, folder, uids)));
  }));

  // Always a download, never shown inside Flow: an attached HTML file opened here could act as the user.
  router.get('/accounts/:accountId/attachment', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const folder = folderParam(req.query.folder);
    const uid = uidParam(req.query.uid);
    const part = String(req.query.part ?? '');
    if (!/^[\d.]{1,40}$/.test(part)) throw new MailError(400, 'bad_part', 'Choose an attachment.');
    const file = await withImap(account, (client) => box.readAttachment(client, folder, uid, part, 40 * 1024 * 1024));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition('attachment', file.filename));
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Content-Length', String(file.content.length));
    res.end(file.content);
  }));

  // ---- Sending and drafts ----

  const draftRef = (value) => (value && typeof value === 'object' ? { folder: folderParam(value.folder), uid: uidParam(value.uid) } : null);

  router.post('/accounts/:accountId/send', wrap(async (req, res) => {
    if (!sendLimit(req.userId)) throw new MailError(429, 'slow_down', 'You are sending a lot of mail. Wait a few minutes and try again.');
    const account = await loadAccount(req);
    const draft = readDraft(req.body);
    const result = await deliverMessage({
      account,
      draft,
      replacing: draftRef(req.body?.draft),
      answering: draftRef(req.body?.answering),
      connector,
      netOptions,
      withImap,
      log,
    });
    if (prefs) await prefs.recent.touch(req.userId, [...draft.to, ...draft.cc, ...draft.bcc]).catch(() => {});
    res.json({ ok: true, messageId: result.messageId, warnings: result.warnings });
  }));

  router.post('/accounts/:accountId/drafts', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const draft = readDraft(req.body, { requireRecipients: false });
    const replacing = draftRef(req.body?.draft);
    const built = await buildMessage(account, draft, await attachmentsFor({ account, draft, withImap }));
    const saved = await withImap(account, async (client) => {
      const folder = await box.roleFolder(client, 'drafts');
      const appended = await box.appendMessage(client, folder, built.copy, ['\\Draft', '\\Seen']);
      if (replacing && !(replacing.folder === appended.path && replacing.uid === appended.uid)) {
        await box.expungeMessage(client, replacing.folder, replacing.uid).catch(() => {});
      }
      // The saved copy now holds the files; the composer points at them instead of sending them again.
      const attachments = appended.uid ? await box.attachmentsOf(client, folder, appended.uid) : [];
      return { ...appended, attachments };
    });
    res.json({ draft: { folder: saved.path, uid: saved.uid }, attachments: saved.attachments });
  }));

  // ---- What a person marked on a message, snoozing, blocking, sweeping, copying ----

  router.post('/accounts/:accountId/messages/meta', wrap(async (req, res) => {
    const settings = needPrefs();
    const account = await loadAccount(req);
    const folder = folderParam(req.body?.folder);
    const uids = uidsParam(req.body?.uids);
    const patch = {};
    if (req.body?.pinned !== undefined) patch.pinned = req.body.pinned === true;
    if (req.body?.categories !== undefined) {
      const list = Array.isArray(req.body.categories) ? req.body.categories : [];
      patch.categories = [...new Set(list.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim().slice(0, 40)))].slice(0, 10);
    }
    if (req.body?.follow_up_at !== undefined) {
      patch.follow_up_at = req.body.follow_up_at === null ? null : isoDate(req.body.follow_up_at, 'Follow-up date');
    }
    await settings.meta.set(req.userId, account.id, folder, uids, patch);
    res.json({ ok: true });
  }));

  // Snoozing hides a message from the lists until it is due; the mailbox is untouched.
  router.post('/accounts/:accountId/messages/snooze', wrap(async (req, res) => {
    const settings = needPrefs();
    const account = await loadAccount(req);
    const folder = folderParam(req.body?.folder);
    const uids = uidsParam(req.body?.uids);
    const until = req.body?.until === null || req.body?.until === undefined ? null : isoDate(req.body.until, 'Snooze time');
    if (until && new Date(until).getTime() < Date.now() + 60_000) throw new MailError(400, 'bad_date', 'Choose a time in the future.');
    await settings.snoozes.set(req.userId, account.id, folder, uids, until);
    res.json({ ok: true, until });
  }));

  // Blocking keeps the address out of MailTips, and moves that sender's mail to Junk.
  router.post('/accounts/:accountId/messages/block', wrap(async (req, res) => {
    const settings = needPrefs();
    const account = await loadAccount(req);
    const folder = folderParam(req.body?.folder);
    const address = emailParam(req.body?.address);
    await settings.blocks.add(req.userId, address);
    const moved = await withImap(account, async (client) => {
      const junk = await box.roleFolder(client, 'spam');
      const page = await box.listMessages(client, folder, { pageSize: 100, query: address });
      const uids = page.messages.filter((m) => m.from && m.from.address.toLowerCase() === address).map((m) => m.uid);
      if (uids.length > 0 && junk !== folder) await box.moveMessages(client, folder, uids, junk);
      return uids.length;
    });
    res.json({ ok: true, blocked: address, moved, reported: req.body?.phishing === true });
  }));

  // Sweeping deals with everything from one sender at once.
  router.post('/accounts/:accountId/messages/sweep', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const folder = folderParam(req.body?.folder);
    const address = emailParam(req.body?.address);
    const action = req.body?.action === 'delete' ? 'delete' : 'archive';
    const moved = await withImap(account, async (client) => {
      const page = await box.listMessages(client, folder, { pageSize: 100, query: address });
      const uids = page.messages.filter((m) => m.from && m.from.address.toLowerCase() === address).map((m) => m.uid).slice(0, 200);
      if (uids.length === 0) return 0;
      if (action === 'delete') await box.deleteMessages(client, folder, uids);
      else await box.moveMessages(client, folder, uids, await box.roleFolder(client, 'archive'));
      return uids.length;
    });
    res.json({ ok: true, moved, action });
  }));

  router.post('/accounts/:accountId/messages/copy', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const folder = folderParam(req.body?.folder);
    const uids = uidsParam(req.body?.uids);
    const to = folderParam(req.body?.to);
    await withImap(account, (client) => box.copyMessages(client, folder, uids, to));
    res.json({ ok: true, to });
  }));

  // Putting a message back from Trash or Junk.
  router.post('/accounts/:accountId/messages/restore', wrap(async (req, res) => {
    const account = await loadAccount(req);
    const folder = folderParam(req.body?.folder);
    const uids = uidsParam(req.body?.uids);
    await withImap(account, (client) => box.moveMessages(client, folder, uids, 'INBOX'));
    res.json({ ok: true });
  }));

  // ---- Rules ----

  router.post('/accounts/:accountId/rules/run', wrap(async (req, res) => {
    const settings = needPrefs();
    const account = await loadAccount(req);
    const folder = folderParam(req.body?.folder);
    const rules = (await settings.rules.list(req.userId)).filter((rule) => rule.enabled && (!rule.account_id || rule.account_id === account.id));
    if (rules.length === 0) return res.json({ scanned: 0, changed: 0 });
    const page = await withImap(account, (client) => box.listMessages(client, folder, { pageSize: 100 }));
    let changed = 0;
    await withImap(account, async (client) => {
      for (const message of page.messages) {
        for (const rule of rules) {
          const from = `${message.from?.name ?? ''} ${message.from?.address ?? ''}`.toLowerCase();
          const to = message.to.map((a) => `${a.name} ${a.address}`).join(' ').toLowerCase();
          if (rule.match_from && !from.includes(rule.match_from.toLowerCase())) continue;
          if (rule.match_to && !to.includes(rule.match_to.toLowerCase())) continue;
          if (rule.match_subject && !message.subject.toLowerCase().includes(rule.match_subject.toLowerCase())) continue;
          if (rule.has_attachment && !message.attachments) continue;
          changed += 1;
          if (rule.action_mark_read) await box.setFlags(client, folder, [message.uid], { seen: true }).catch(() => {});
          if (rule.action_star) await box.setFlags(client, folder, [message.uid], { flagged: true }).catch(() => {});
          if (rule.action_category) await settings.meta.addCategory(req.userId, account.id, folder, message.uid, rule.action_category).catch(() => {});
          if (rule.action_delete) {
            await box.deleteMessages(client, folder, [message.uid]).catch(() => {});
            continue;
          }
          if (rule.action_move_role || rule.action_move_path) {
            const target = rule.action_move_path || await box.roleFolder(client, rule.action_move_role);
            await box.moveMessages(client, folder, [message.uid], target).catch(() => {});
          }
        }
      }
    });
    res.json({ scanned: page.messages.length, changed });
  }));

  // ---- Sending later ----

  router.post('/accounts/:accountId/schedule', wrap(async (req, res) => {
    if (!sendLimit(req.userId)) throw new MailError(429, 'slow_down', 'You are sending a lot of mail. Wait a few minutes and try again.');
    const settings = needPrefs();
    const account = await loadAccount(req);
    const sendAt = isoDate(req.body?.send_at, 'Send time');
    const when = new Date(sendAt).getTime();
    if (when < Date.now() + 60_000) throw new MailError(400, 'bad_date', 'Choose a time at least a minute from now.');
    if (when > Date.now() + 365 * 24 * 60 * 60 * 1000) throw new MailError(400, 'bad_date', 'Choose a time within a year.');
    readDraft(req.body?.mail);
    const scheduled = await settings.scheduled.insert(req.userId, { account_id: account.id, send_at: sendAt, mail: req.body.mail });
    res.status(201).json({ scheduled });
  }));

  // Errors: a sentence for the person, never a stack or a server's raw reply.
  router.use((error, req, res, _next) => {
    if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'The attachments are too large to send. The limit is 25 MB.' });
    if (error?.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request could not be read.' });
    // Mail server failures were explained where they happened; anything else is ours.
    const explained = error instanceof MailError ? error : new MailError(500, 'server_error', 'Something went wrong in Flow. Try again in a moment.');
    if (!(error instanceof MailError)) log.error(`Mail: ${req.method} ${req.route?.path ?? req.path} failed: ${error?.message ?? logLine(error)}`);
    if (res.headersSent) return res.end();
    return res.status(explained.status).json({ error: explained.message, code: explained.code });
  });

  return router;
}
