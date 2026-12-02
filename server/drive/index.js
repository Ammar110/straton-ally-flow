import express from 'express';
import { readDriveConfig } from './config.js';
import { purgeOnce } from './purge.js';
import { commonHeaders, createDriveRouter } from './routes.js';
import { configFromSettings, loadSettings } from './settings.js';
import { createStore } from './store.js';

const PURGE_EVERY_MS = 60 * 60 * 1000;
const RETRY_MS = 30_000;

/**
 * Express router for /api/drive. Answers 503 while the drive isn't connected.
 * The connection comes from environment variables or, without a
 * TELEGRAM_SESSION, from what an admin entered in the form; then it can change
 * while the server runs. `parts` is for tests.
 */
export async function createDrive(env = process.env, log = console, parts = {}) {
  const base = readDriveConfig(env);
  let config = base;
  let telegram = null;
  let router = createDriveRouter({ config, log });
  if (!base.enabled && !base.form) {
    log.log(`Drive: off (${base.reason})`);
    return router;
  }

  // Loaded only when needed, so a server without the drive never touches the Telegram library.
  const { createTelegram, newTelegramClient } = await import('./telegram.js');
  const { createSetupRouter } = await import('./setup.js');
  const { createClient = newTelegramClient, store = createStore(base) } = parts;

  function use(next) {
    config = next;
    telegram = config.enabled ? createTelegram(config.telegram, { createClient }) : null;
    router = createDriveRouter({ config, telegram, store, log });
    if (!telegram) return log.log(`Drive: waiting (${config.reason})`);
    telegram.ready().then(
      () => log.log('Drive: connected to Telegram'),
      (error) => log.error('Drive: could not connect to Telegram, will retry on use:', error.message),
    );
  }

  async function stop() {
    const old = telegram;
    telegram = null;
    if (old) router = createDriveRouter({ config: { ...base, reason: 'The connection is being changed' }, log });
    await old?.close();
  }

  let retry = null;
  async function reload() {
    clearTimeout(retry);
    const settings = await loadSettings(store);
    await stop();
    use(configFromSettings(base, settings, env));
  }
  /** The database may be unreachable for a moment when the server starts. */
  async function start() {
    try {
      await reload();
    } catch (error) {
      log.error('Drive: could not read the saved Telegram connection, will try again:', error.message);
      retry = setTimeout(start, RETRY_MS);
      retry.unref();
    }
  }

  if (base.form) await start();
  else use(base);

  const purge = () => {
    if (!telegram) return undefined;
    return purgeOnce({ config, telegram, store, log }).catch((e) => log.error('Drive: trash cleanup failed:', e.message));
  };
  setTimeout(purge, 60_000).unref();
  setInterval(purge, PURGE_EVERY_MS).unref();

  const outer = express.Router();
  outer.use(commonHeaders(base.allowedOrigins));
  outer.use('/setup', createSetupRouter({ base, env, store, createClient, current: () => ({ config, telegram }), reload, stop, log }));
  outer.use((req, res, next) => router(req, res, next));
  return outer;
}
