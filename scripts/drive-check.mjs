// Connection test: uploads a random file to the storage channel, reads it back
// in full and in ranges, then deletes it. Run it where Flow will run:
//   npm run drive:check -- --mb 50
//   npm run drive:check -- --mb 2000 --pause-minutes 60   (are unfinished parts kept?)
import 'dotenv/config';
import { createHash, randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { TELEGRAM_PART_BYTES, readTelegramConfig } from '../server/drive/config.js';
import { randomInt64 } from '../server/drive/crypto.js';
import { createTelegram } from '../server/drive/telegram.js';

const { values } = parseArgs({ options: { mb: { type: 'string', default: '20' }, 'pause-minutes': { type: 'string', default: '0' } } });
const mb = Number(values.mb);
const pauseMinutes = Number(values['pause-minutes']);
if (!(mb >= 1) || !(pauseMinutes >= 0)) {
  console.error('Use --mb 20 and optionally --pause-minutes 60.');
  process.exit(1);
}

if (!process.env.TELEGRAM_API_ID || !process.env.TELEGRAM_API_HASH) {
  console.error('Set the variables from .env.drive first (copy them into .env).');
  process.exit(1);
}
const config = readTelegramConfig();
if (!config.session || !config.channelId || !config.channelAccessHash) {
  console.error('Set the variables from .env.drive first (copy them into .env).');
  process.exit(1);
}
const telegram = createTelegram(config);
const size = Math.round(mb * 1024 * 1024);
const totalParts = Math.ceil(size / TELEGRAM_PART_BYTES);
const speed = (bytes, since) => `${(bytes / 1024 / 1024 / ((Date.now() - since) / 1000)).toFixed(2)} MB/s`;
const sha = (b) => createHash('sha256').update(b).digest('hex');
let messageId = null;

try {
  let t = Date.now();
  const { isPremium } = await telegram.ready();
  console.log(`Connected in ${Date.now() - t} ms. Proxy: ${config.proxyUrl ? 'yes' : 'no'}. Premium: ${isPremium ? 'yes' : 'no'}.`);
  if (size > (await telegram.maxBytes())) throw new Error('That is larger than this account can store.');

  const fileId = randomInt64();
  const hashes = [];
  const total = createHash('sha256');
  t = Date.now();
  let next = 0;
  let pausedMs = 0;
  // Every part is random, so nothing is compressed or deduplicated. Order is kept for the hash.
  while (next < totalParts) {
    const batch = [];
    for (let i = 0; i < 4 && next < totalParts; i += 1, next += 1) {
      const bytes = randomBytes(Math.min(TELEGRAM_PART_BYTES, size - next * TELEGRAM_PART_BYTES));
      hashes.push(sha(bytes));
      total.update(bytes);
      batch.push(telegram.sendPart({ fileId, part: next, totalParts, totalBytes: size, bytes }));
    }
    await Promise.all(batch);
    if (pauseMinutes > 0 && pausedMs === 0 && next >= totalParts / 2) {
      console.log(`Pausing for ${pauseMinutes} minutes with the upload half done...`);
      await new Promise((r) => setTimeout(r, pauseMinutes * 60_000));
      pausedMs = pauseMinutes * 60_000;
    }
  }
  messageId = await telegram.sendDocument({ fileId, randomId: randomInt64(), totalParts, totalBytes: size, caption: `flow-drive-check-${Date.now()}` });
  console.log(`Upload   OK  ${mb} MB at ${speed(size, t + pausedMs)}`);

  const location = await telegram.locate('channel', messageId);
  if (location?.size !== size) throw new Error(`Telegram reports ${location?.size} bytes, expected ${size}.`);

  t = Date.now();
  const back = createHash('sha256');
  for await (const bytes of telegram.read({ peer: 'channel', messageId, location, start: 0, end: size - 1 })) back.update(bytes);
  if (back.digest('hex') !== total.digest('hex')) throw new Error('The downloaded file is different.');
  console.log(`Download OK  ${mb} MB at ${speed(size, t)}`);

  for (const part of new Set([0, Math.floor(totalParts / 2), totalParts - 1])) {
    const start = part * TELEGRAM_PART_BYTES;
    const out = [];
    for await (const b of telegram.read({ peer: 'channel', messageId, location, start, end: Math.min(start + TELEGRAM_PART_BYTES, size) - 1 })) out.push(b);
    if (sha(Buffer.concat(out)) !== hashes[part]) throw new Error(`Range ${part} is different.`);
  }
  console.log('Ranges   OK');
} catch (error) {
  console.error('FAILED:', error.message);
  process.exitCode = 1;
} finally {
  if (messageId) {
    await telegram.deleteMessage('channel', messageId).then(
      () => console.log('Cleanup  OK'),
      (e) => console.error(`Delete message ${messageId} in the channel yourself: ${e.message}`),
    );
  }
  await telegram.close();
}
process.exit();
