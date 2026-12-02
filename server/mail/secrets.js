import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

// Mailbox passwords are kept sealed with AES-256-GCM under MAIL_ENCRYPTION_KEY,
// a key only the Node server has. The account id is bound in as additional
// data, so a sealed password copied onto another account does not open.
// MAIL_ENCRYPTION_KEY_PREVIOUS lets the server read passwords sealed with an
// older key while it moves to a new one.

const VERSION = 'v1';

function parseKey(value, name) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const key = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, 'hex') : Buffer.from(text, 'base64');
  if (key.length !== 32) throw new Error(`${name} must be 32 random bytes, in base64 or hex`);
  return key;
}

const keyId = (key) => createHash('sha256').update(key).digest('hex').slice(0, 8);

export function createSealer(env = process.env) {
  const current = parseKey(env.MAIL_ENCRYPTION_KEY, 'MAIL_ENCRYPTION_KEY');
  if (!current) return null;
  const keys = new Map([[keyId(current), current]]);
  const previous = parseKey(env.MAIL_ENCRYPTION_KEY_PREVIOUS, 'MAIL_ENCRYPTION_KEY_PREVIOUS');
  if (previous) keys.set(keyId(previous), previous);
  const currentId = keyId(current);

  return {
    seal(accountId, secret) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', current, nonce);
      cipher.setAAD(Buffer.from(`flow-mail:${accountId}`));
      const body = Buffer.concat([cipher.update(JSON.stringify(secret), 'utf8'), cipher.final()]);
      return `${VERSION}:${currentId}:${Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64')}`;
    },
    unseal(accountId, sealed) {
      const [version, id, data] = String(sealed).split(':');
      const key = keys.get(id);
      if (version !== VERSION || !key || !data) throw new Error('The saved mail password cannot be read with this server key');
      const raw = Buffer.from(data, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
      decipher.setAAD(Buffer.from(`flow-mail:${accountId}`));
      decipher.setAuthTag(raw.subarray(12, 28));
      return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
    },
    /** True when the password was sealed with the previous key and should be sealed again. */
    isStale: (sealed) => String(sealed).split(':')[1] !== currentId,
  };
}
