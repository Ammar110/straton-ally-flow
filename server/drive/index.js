import { readDriveConfig } from './config.js';
import { purgeOnce } from './purge.js';
import { createDriveRouter } from './routes.js';
import { createStore } from './store.js';

const PURGE_EVERY_MS = 60 * 60 * 1000;

/** Express router for /api/drive. Answers 503 when the drive isn't configured. */
export async function createDrive(env = process.env, log = console) {
  const config = readDriveConfig(env);
  if (!config.enabled) {
    log.log(`Drive: off (${config.reason})`);
    return createDriveRouter({ config, log });
  }
  // Loaded only when needed, so a server without the drive never touches the Telegram library.
  const { createTelegram } = await import('./telegram.js');
  const telegram = createTelegram(config.telegram);
  const store = createStore(config);

  telegram.ready().then(
    () => log.log('Drive: connected to Telegram'),
    (error) => log.error('Drive: could not connect to Telegram, will retry on use:', error.message),
  );
  const purge = () => purgeOnce({ config, telegram, store, log }).catch((e) => log.error('Drive: trash cleanup failed:', e.message));
  setTimeout(purge, 60_000).unref();
  setInterval(purge, PURGE_EVERY_MS).unref();

  return createDriveRouter({ config, telegram, store, log });
}
