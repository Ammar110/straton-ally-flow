// Drive settings from environment variables. See .env.example and docs/SHARED_DRIVE_SETUP.md.

/** Telegram accepts parts of up to 512 KB; a chunk from the browser is 16 of them. */
export const TELEGRAM_PART_BYTES = 512 * 1024;
export const CHUNK_BYTES = 16 * TELEGRAM_PART_BYTES;
/** Telegram's limits in 512 KB parts: normal and Premium accounts. */
export const MAX_PARTS = 4000;
export const MAX_PARTS_PREMIUM = 8000;

/** The channel id that means the account's Saved Messages, for accounts Telegram doesn't let create a channel. */
export const SAVED_MESSAGES = '0';

/** Without a Telegram session, the rest comes from the form at Drive, Storage connection. */
const ALWAYS_REQUIRED = ['VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'];
const REQUIRED = [
  'TELEGRAM_API_ID',
  'TELEGRAM_API_HASH',
  'TELEGRAM_SESSION',
  'TELEGRAM_CHANNEL_ID',
  'TELEGRAM_CHANNEL_ACCESS_HASH',
  'DRIVE_SIGNING_SECRET',
  'DRIVE_ENCRYPTION_KEY',
  'VITE_SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
];

/** 32 random bytes written as 64 hex characters or as base64. */
export function parseKey(value, name) {
  const text = String(value ?? '').trim();
  const key = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, 'hex') : Buffer.from(text, 'base64');
  if (key.length !== 32) throw new Error(`${name} must be 32 random bytes, as 64 hex characters or base64`);
  return key;
}

function positiveInt(value, fallback, name) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a positive whole number`);
  return n;
}

/** The Telegram half of the settings, also used by the scripts. Never log the result. */
export function readTelegramConfig(env = process.env) {
  const apiId = Number(env.TELEGRAM_API_ID);
  if (!Number.isInteger(apiId) || apiId < 1) throw new Error('TELEGRAM_API_ID must be a number');
  if (!env.TELEGRAM_API_HASH) throw new Error('TELEGRAM_API_HASH is missing');
  return {
    apiId,
    apiHash: env.TELEGRAM_API_HASH,
    session: env.TELEGRAM_SESSION || null,
    channelId: env.TELEGRAM_CHANNEL_ID ? Number(env.TELEGRAM_CHANNEL_ID) : null,
    channelAccessHash: env.TELEGRAM_CHANNEL_ACCESS_HASH || null,
    proxyUrl: env.TELEGRAM_PROXY_URL || null,
  };
}

/** Websites on another address that may call this server: the same list chat uses. */
export function readAllowedOrigins(env = process.env) {
  return String(env.SOCKET_ALLOWED_ORIGINS ?? '').split(',').map((v) => v.trim()).filter(Boolean).flatMap((v) => {
    try {
      return [new URL(v).origin];
    } catch {
      return [];
    }
  });
}

/** Returns { enabled: false, reason } instead of throwing, so the rest of Flow keeps working. */
export function readDriveConfig(env = process.env) {
  if (String(env.DRIVE_ENABLED ?? '').toLowerCase() !== 'true') return { enabled: false, reason: 'DRIVE_ENABLED is not true', allowedOrigins: readAllowedOrigins(env) };
  const form = !env.TELEGRAM_SESSION;
  const missing = (form ? ALWAYS_REQUIRED : REQUIRED).filter((name) => !env[name]);
  if (missing.length > 0) return { enabled: false, reason: `Missing: ${missing.join(', ')}`, allowedOrigins: readAllowedOrigins(env) };
  try {
    const common = {
      allowedOrigins: readAllowedOrigins(env),
      supabaseUrl: env.VITE_SUPABASE_URL,
      serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
      maxFileBytes: positiveInt(env.DRIVE_MAX_FILE_MB, 2000, 'DRIVE_MAX_FILE_MB') * 1024 * 1024,
      trashDays: positiveInt(env.DRIVE_TRASH_DAYS, 30, 'DRIVE_TRASH_DAYS'),
    };
    if (form) return { ...common, enabled: false, form: true, reason: 'Not connected to Telegram yet' };
    const telegram = readTelegramConfig(env);
    if (!Number.isSafeInteger(telegram.channelId) || telegram.channelId < 0) {
      throw new Error('TELEGRAM_CHANNEL_ID must be the number printed by npm run drive:login');
    }
    if (!/^-?\d+$/.test(telegram.channelAccessHash)) {
      throw new Error('TELEGRAM_CHANNEL_ACCESS_HASH must be the number printed by npm run drive:login');
    }
    if (env.DRIVE_SIGNING_SECRET.length < 32) throw new Error('DRIVE_SIGNING_SECRET must be at least 32 characters');
    return {
      ...common,
      enabled: true,
      telegram,
      signingSecret: env.DRIVE_SIGNING_SECRET,
      encryptionKey: parseKey(env.DRIVE_ENCRYPTION_KEY, 'DRIVE_ENCRYPTION_KEY'),
    };
  } catch (error) {
    return { enabled: false, reason: error.message, allowedOrigins: readAllowedOrigins(env) };
  }
}
