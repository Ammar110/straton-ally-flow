// The Telegram connection an admin made with the form (Drive, Storage connection).
// Kept in private.drive_settings, so it survives redeploys without extra environment variables.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { parseKey, readDriveConfig } from './config.js';

const derive = (serviceRoleKey, purpose) => Buffer.from(hkdfSync('sha256', serviceRoleKey, 'flow-drive', purpose, 32));

/** Encrypts the Telegram login with a key made from the server's Supabase key. */
export function seal(value, serviceRoleKey) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive(serviceRoleKey, 'settings'), nonce);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return `v1.${Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64url')}`;
}

/** The sealed value, or null when it was sealed with another Supabase key. */
export function unseal(sealed, serviceRoleKey) {
  try {
    const [version, data] = String(sealed).split('.');
    if (version !== 'v1') return null;
    const raw = Buffer.from(data, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', derive(serviceRoleKey, 'settings'), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
  } catch {
    return null;
  }
}

/** Legacy keys are long-lived JWTs that many places share. Secret keys (sb_secret_...) can be replaced one by one. */
export const isLegacyKey = (key) => String(key).startsWith('eyJ');

const DEPENDS_ON_ENV =
  'Files are already stored with a key from environment variables. Set DRIVE_ENCRYPTION_KEY, TELEGRAM_CHANNEL_ID and TELEGRAM_CHANNEL_ACCESS_HASH again before signing in.';

/**
 * The file key to use. Never invents one while files exist that were
 * encrypted with a key we don't have.
 */
export function fileKeyFor({ saved, has_files: hasFiles }, env) {
  const fromEnv = env.DRIVE_ENCRYPTION_KEY ? parseKey(env.DRIVE_ENCRYPTION_KEY, 'DRIVE_ENCRYPTION_KEY').toString('hex') : null;
  if (saved) {
    if (fromEnv && fromEnv !== saved.file_key) throw new Error("DRIVE_ENCRYPTION_KEY isn't the key the stored files use. Remove it.");
    return saved.file_key;
  }
  if (!fromEnv && hasFiles) throw new Error(DEPENDS_ON_ENV);
  return fromEnv ?? randomBytes(32).toString('hex');
}

/** The channel files are kept in, or null when one has to be made. */
export function channelFor({ saved, has_files: hasFiles }, env) {
  if (saved) return { id: saved.channel_id, accessHash: saved.channel_access_hash };
  const { TELEGRAM_CHANNEL_ID: id, TELEGRAM_CHANNEL_ACCESS_HASH: accessHash } = env;
  if (/^[1-9]\d*$/.test(id ?? '') && /^-?\d+$/.test(accessHash ?? '')) return { id, accessHash };
  if (hasFiles) throw new Error(DEPENDS_ON_ENV);
  return null;
}

/** The full drive configuration from saved settings, or the reason there is none. */
export function configFromSettings(base, settings, env) {
  const { saved } = settings;
  if (!saved) return { ...base, reason: 'Not connected to Telegram yet' };
  const login = unseal(saved.sealed, base.serviceRoleKey);
  if (!login) return { ...base, reason: 'The Supabase key was replaced. An admin has to sign in to Telegram again' };
  try {
    return {
      ...base,
      enabled: true,
      reason: null,
      login,
      signingSecret: env.DRIVE_SIGNING_SECRET || derive(base.serviceRoleKey, 'tickets').toString('hex'),
      encryptionKey: Buffer.from(fileKeyFor(settings, env), 'hex'),
      telegram: {
        apiId: login.apiId,
        apiHash: login.apiHash,
        session: login.session,
        proxy: login.proxy ?? null,
        channelId: Number(saved.channel_id),
        channelAccessHash: saved.channel_access_hash,
      },
    };
  } catch (error) {
    return { ...base, reason: error.message };
  }
}

export async function loadSettings(store) {
  return (await store.rpc('drive_server_get_settings', {})) ?? { saved: null, has_files: false };
}

/** For the command line scripts: the configuration from environment variables or from the form. */
export async function loadDriveConfig(env = process.env) {
  const base = readDriveConfig({ ...env, DRIVE_ENABLED: 'true' });
  if (!base.form) return base;
  const { createStore } = await import('./store.js');
  return configFromSettings(base, await loadSettings(createStore(base)), env);
}
