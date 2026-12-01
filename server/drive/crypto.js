import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const BLOCK = 16;
const SCRYPT = promisify(scrypt);
const PASSWORD_COST = { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };

/** A fresh file key and starting counter. Each file gets its own, so a keystream is never reused across files. */
export function newFileKey() {
  return { key: randomBytes(32), iv: randomBytes(BLOCK) };
}

/** Encrypts a file key with the master key (AES-256-GCM) for storage in the database. */
export function wrapFileKey({ key, iv }, masterKey) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', masterKey, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([key, iv])), cipher.final()]);
  return `v1.${Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64url')}`;
}

export function unwrapFileKey(wrapped, masterKey) {
  const [version, data] = String(wrapped).split('.');
  if (version !== 'v1' || !data) throw new Error('Unknown file key format');
  const raw = Buffer.from(data, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', masterKey, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
  return { key: plain.subarray(0, 32), iv: plain.subarray(32, 48) };
}

/** The CTR counter for the 16-byte block that contains `offset`. */
function counterAt(iv, offset) {
  const sum = (BigInt(`0x${iv.toString('hex')}`) + BigInt(Math.floor(offset / BLOCK))) & ((1n << 128n) - 1n);
  return Buffer.from(sum.toString(16).padStart(32, '0'), 'hex');
}

/**
 * AES-256-CTR cipher positioned at any byte offset. Encrypting and decrypting
 * are the same operation; call update() with consecutive data.
 */
export function cipherAt({ key, iv }, offset) {
  const cipher = createCipheriv('aes-256-ctr', key, counterAt(iv, offset));
  const skip = offset % BLOCK;
  if (skip > 0) cipher.update(Buffer.alloc(skip));
  return cipher;
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Password hashes are deliberately independent of Supabase login passwords. */
export async function hashDrivePassword(password) {
  const salt = randomBytes(16);
  const hash = await SCRYPT(password, salt, 32, PASSWORD_COST);
  return `scrypt-v1$${PASSWORD_COST.N}$${PASSWORD_COST.r}$${PASSWORD_COST.p}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyDrivePassword(password, stored) {
  const [version, n, r, p, salt, expected, extra] = String(stored).split('$');
  if (version !== 'scrypt-v1' || extra !== undefined || !salt || !expected) return false;
  const cost = { N: Number(n), r: Number(r), p: Number(p), maxmem: 32 * 1024 * 1024 };
  if (cost.N !== PASSWORD_COST.N || cost.r !== PASSWORD_COST.r || cost.p !== PASSWORD_COST.p) return false;
  try {
    const wanted = Buffer.from(expected, 'base64url');
    const actual = await SCRYPT(password, Buffer.from(salt, 'base64url'), wanted.length, cost);
    return wanted.length > 0 && wanted.length === actual.length && timingSafeEqual(wanted, actual);
  } catch {
    return false;
  }
}

function signature(body, secret) {
  return createHmac('sha256', secret).update(body).digest();
}

/** Signed, expiring permission to stream one file, safe to put in a URL. */
export function signTicket(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${signature(body, secret).toString('base64url')}`;
}

/** Returns the payload, or null if the ticket is malformed, forged or expired. */
export function verifyTicket(ticket, secret, now = Date.now()) {
  const [body, mac, extra] = String(ticket).split('.');
  if (!body || !mac || extra !== undefined) return null;
  const given = Buffer.from(mac, 'base64url');
  const expected = signature(body, secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return typeof payload?.exp === 'number' && payload.exp > now ? payload : null;
  } catch {
    return null;
  }
}

/** A random signed 64-bit id, as Telegram uses for uploads and messages. */
export function randomInt64() {
  return randomBytes(8).readBigInt64LE().toString();
}
