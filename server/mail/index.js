import { createImapClient, createImapPool, createSmtpTransport, testConnection } from './connect.js';
import { createMailRouter, createUnavailableRouter } from './routes.js';
import { createPrefsStore } from './prefs.js';
import { startMailScheduler } from './scheduler.js';
import { createSealer } from './secrets.js';
import { createMailStore } from './store.js';

const readOrigins = (env) => String(env.SOCKET_ALLOWED_ORIGINS ?? '').split(',').map((v) => v.trim()).filter(Boolean);

/**
 * The /api/mail router. Needs VITE_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and
 * MAIL_ENCRYPTION_KEY; without them every call answers 503.
 *
 * MAIL_ALLOW_PRIVATE_HOSTS=true lets "Other" accounts use local and private
 * addresses and unencrypted connections, for a test mail server on a
 * developer's PC. It is ignored when NODE_ENV is production.
 */
export function createMail(env = process.env, log = console) {
  const allowedOrigins = readOrigins(env);
  const missing = ['VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'MAIL_ENCRYPTION_KEY'].filter((name) => !env[name]);
  if (missing.length > 0) {
    log.log(`Mail: off (missing ${missing.join(', ')})`);
    return createUnavailableRouter(`Missing: ${missing.join(', ')}`, allowedOrigins);
  }
  let sealer;
  try {
    sealer = createSealer(env);
  } catch (error) {
    log.error(`Mail: off (${error.message})`);
    return createUnavailableRouter(error.message, allowedOrigins);
  }
  const allowPrivate = String(env.MAIL_ALLOW_PRIVATE_HOSTS ?? '').toLowerCase() === 'true' && env.NODE_ENV !== 'production';
  if (allowPrivate) log.warn('Mail: MAIL_ALLOW_PRIVATE_HOSTS is on. Accounts may reach local addresses. Never use this on a public server.');
  const store = createMailStore({ supabaseUrl: env.VITE_SUPABASE_URL, serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY });
  const prefs = createPrefsStore({ supabaseUrl: env.VITE_SUPABASE_URL, serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY });
  const pool = createImapPool();
  const connector = { createImapClient, createSmtpTransport, testConnection };
  startMailScheduler({ env, prefs, store, sealer, connector, pool, allowPrivate, log });
  return createMailRouter({
    store,
    prefs,
    sealer,
    pool,
    connector,
    allowPrivate,
    allowedOrigins,
    log,
  });
}
