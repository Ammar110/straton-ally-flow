import { createHash } from 'node:crypto';
import { TELEGRAM_PART_BYTES } from './config.js';
import { cipherAt, newFileKey, randomInt64, unwrapFileKey, wrapFileKey } from './crypto.js';

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Encrypts and stores a whole file from memory (used by the scripts, not by the website). */
export async function storeBytes({ telegram, encryptionKey, bytes, caption }) {
  const fileKey = newFileKey();
  const data = cipherAt(fileKey, 0).update(bytes);
  const fileId = randomInt64();
  const totalParts = Math.ceil(data.length / TELEGRAM_PART_BYTES);
  for (let part = 0; part < totalParts; part += 1) {
    await telegram.sendPart({
      fileId, part, totalParts, totalBytes: data.length,
      bytes: data.subarray(part * TELEGRAM_PART_BYTES, (part + 1) * TELEGRAM_PART_BYTES),
    });
  }
  const messageId = await telegram.sendDocument({ fileId, randomId: randomInt64(), totalParts, totalBytes: data.length, caption });
  return { messageId, wrappedKey: wrapFileKey(fileKey, encryptionKey) };
}

/** Reads a stored file back and decrypts it. */
export async function readBytes({ telegram, encryptionKey, messageId, wrappedKey }) {
  const location = await telegram.locate('channel', Number(messageId));
  if (!location) return null;
  const cipher = cipherAt(unwrapFileKey(wrappedKey, encryptionKey), 0);
  const chunks = [];
  for await (const b of telegram.read({ peer: 'channel', messageId: Number(messageId), location, start: 0, end: location.size - 1 })) {
    chunks.push(cipher.update(b));
  }
  return Buffer.concat(chunks);
}
