// /api/drive/setup: the storage connection form. Admins only.
import { randomBytes } from 'node:crypto';
import express from 'express';
import { tl } from '@mtcute/node';
import { createRateLimiter } from './http.js';
import { readBytes, storeBytes } from './ingest.js';
import { SetupError, createLogins, explain, maskPhone, readProxy, readSignIn, storageChannel, withTimeout } from './login.js';
import { channelFor, fileKeyFor, isLegacyKey, loadSettings, seal } from './settings.js';
import { StoreError } from './store.js';

const ATTEMPTS = { limit: 30, windowMs: 10 * 60_000 };
const MIGRATION_MISSING = 'Apply the database migration 20261201235900_drive_settings.sql first.';

/**
 * `base` is the configuration from environment variables. `current()` gives the
 * running drive ({ config, telegram }), `reload()` restarts it from the saved
 * settings and `stop()` disconnects it.
 */
export function createSetupRouter({ base, env, store, createClient, current, reload, stop, log }) {
  const router = express.Router();
  const json = express.json({ limit: '16kb' });
  const attempts = createRateLimiter(ATTEMPTS);
  const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

  router.use(wrap(async (req, res, next) => {
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    const userId = token && store ? await store.userId(token) : null;
    if (!userId) return res.status(401).json({ error: 'Please sign in again.' });
    // has_role alone would still answer yes for an admin who was deactivated.
    const admin = base.form
      ? await store.rpc('drive_server_is_admin', { _user_id: userId })
      : await store.rpc('has_role', { _user_id: userId, _role: 'admin' });
    if (admin !== true) return res.status(403).json({ error: 'Only admins can change the storage connection.' });
    req.userId = userId;
    next();
  }));

  router.get('/', wrap(async (req, res) => {
    const { config, telegram } = current();
    if (!base.form) {
      const status = telegram?.status();
      return res.json({ mode: 'env', connected: status?.connected ?? false, problem: status?.lastError ?? (config.enabled ? null : config.reason) });
    }
    const settings = await loadSettings(store);
    if (telegram) await telegram.ready().catch(() => {});
    const status = telegram?.status();
    const login = config.login ?? null;
    res.json({
      mode: 'form',
      connected: status?.connected ?? false,
      premium: status?.isPremium ?? false,
      savedMessages: telegram?.inSaved ?? false,
      problem: telegram ? (status.lastError ?? null) : settings.saved ? config.reason : null,
      account: settings.saved?.account_name ?? null,
      hasFiles: settings.has_files,
      // Enough to fill in the form again. Never the hash, session, or proxy password or secret.
      phone: login ? maskPhone(login.phone) : null,
      apiId: login?.apiId ?? null,
      proxy: login?.proxy ? { type: login.proxy.type, host: login.proxy.host, port: login.proxy.port, user: login.proxy.user ?? '' } : null,
      sharedKey: isLegacyKey(base.serviceRoleKey),
    });
  }));

  if (base.form) {
    const save = (userId, login, saved) => store.rpc('drive_server_save_settings', {
      _user_id: userId, _sealed: seal(login, base.serviceRoleKey), _account_id: saved.account_id, _account_name: saved.account_name,
      _channel_id: saved.channel_id, _channel_access_hash: saved.channel_access_hash, _file_key: saved.file_key,
    });

    const logins = createLogins({
      createClient,
      async finish(client, details, me, userId, stillWanted) {
        const settings = await loadSettings(store);
        const { saved } = settings;
        const sameAccount = !saved || saved.account_id === String(me.id);
        if (!sameAccount && settings.has_files) {
          throw new SetupError(`Files are already stored in the Telegram account "${saved.account_name}". Sign in with that account.`);
        }
        const fileKey = fileKeyFor(settings, env);
        // With no files yet, another account simply gets a channel of its own.
        const channel = await storageChannel(client, sameAccount ? channelFor(settings, env) : null);
        const session = await client.exportSession();
        stillWanted();
        await save(userId, { ...details, session }, {
          account_id: String(me.id), account_name: me.displayName, channel_id: channel.id, channel_access_hash: channel.accessHash, file_key: fileKey,
        });
        log.log('Drive: the Telegram connection was changed by an admin');
      },
    });

    // Problems the admin can fix are answered, not logged.
    const answer = (work) => wrap(async (req, res) => {
      if (!attempts(req.userId)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
      try {
        res.json(await work(req));
      } catch (error) {
        if (error instanceof StoreError) throw error;
        if (/drive_server_\w+ failed/.test(error?.message)) throw error;
        // fileKeyFor and channelFor explain themselves.
        const message = error?.message?.includes('DRIVE_ENCRYPTION_KEY') ? error.message : explain(error);
        // Not a refusal by Telegram or a mistake in the form, for example a proxy that hangs up.
        if (!(error instanceof SetupError) && !tl.RpcError.is(error) && message !== error?.message) log.error('Drive: Telegram sign-in failed:', error?.message ?? error);
        res.status(400).json({ error: message });
      }
    });

    /** Stores, reads back and removes a small file, so a problem shows now and not at somebody's first upload. */
    const storageProblem = async () => {
      const { telegram, config } = current();
      if (!telegram) return config.reason;
      const { encryptionKey } = config;
      const bytes = randomBytes(2048);
      const test = async () => {
        const stored = await storeBytes({ telegram, encryptionKey, bytes, caption: `flow-drive-check-${Date.now()}` });
        const back = await readBytes({ telegram, encryptionKey, ...stored });
        await telegram.deleteMessage('channel', stored.messageId);
        if (!back?.equals(bytes)) throw new SetupError('The test file came back different.');
      };
      try {
        await withTimeout(test(), 90_000, 'Telegram did not answer in time.');
        return null;
      } catch (error) {
        log.error('Drive: the storage test failed:', error?.message ?? error);
        return `Signed in, but storing a test file failed. ${explain(error)}`;
      }
    };

    /** Only after the sign-in's own connection is closed: one session, one connection. */
    const thenReload = async (result) => {
      if (result.done) {
        await reload();
        return { ...result, warning: await storageProblem() };
      }
      return result;
    };

    router.post('/code', json, answer((req) => logins.start(req.userId, readSignIn(req.body))));
    router.post('/sign-in', json, answer(async (req) => thenReload(await logins.code(req.userId, req.body ?? {}))));
    router.post('/password', json, answer(async (req) => thenReload(await logins.password(req.userId, req.body ?? {}))));
    router.post('/cancel', json, answer((req) => {
      logins.cancel(req.userId);
      return {};
    }));

    // A proxy that stopped working can be replaced without signing in again.
    let changing = false;
    router.post('/proxy', json, answer(async (req) => {
      const proxy = readProxy(req.body?.proxy ?? null);
      if (changing) throw new SetupError('Still working on the last change.');
      changing = true;
      try {
        const settings = await loadSettings(store);
        const old = current().config.login;
        if (!settings.saved || !old) throw new SetupError('Sign in to Telegram first.');
        // The same login must never be connected from two addresses, so the old connection goes first.
        await stop();
        await save(req.userId, { ...old, proxy }, settings.saved);
        await reload();
        try {
          await current().telegram.ready();
        } catch {
          await stop();
          await save(req.userId, old, settings.saved);
          await reload();
          throw new SetupError('Telegram could not be reached that way. The old proxy setting was kept.');
        }
        return { done: true };
      } finally {
        changing = false;
      }
    }));
  }

  router.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  // eslint-disable-next-line no-unused-vars
  router.use((error, req, res, next) => {
    if (res.headersSent) return res.destroy();
    if (error instanceof StoreError) return res.status(error.status).json({ error: error.message });
    if (error?.type?.startsWith('entity.')) return res.status(400).json({ error: 'Invalid request.' });
    const message = String(error?.message ?? error);
    log.error('Drive: setup failed:', message);
    if (/drive_server_(is_admin|get_settings|save_settings) failed:.*(Could not find|does not exist)/i.test(message)) {
      return res.status(503).json({ error: MIGRATION_MISSING });
    }
    return res.status(502).json({ error: 'Something went wrong. Please try again.' });
  });
  return router;
}
