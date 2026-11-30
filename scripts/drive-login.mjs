// One-time Telegram login for the shared drive. Run it yourself, in a terminal:
//   npm run drive:login
// Writes the drive's variables to .env.drive (ignored by git). Nothing secret
// is printed. The phone number, code and 2FA password are not stored.
import 'dotenv/config';
import { existsSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { tl } from '@mtcute/node';
import { newTelegramClient } from '../server/drive/telegram.js';

const OUT = '.env.drive';
const CHANNEL_TITLE = 'Flow Drive storage';

if (existsSync(OUT)) {
  console.error(`${OUT} already exists. It may hold your only copy of DRIVE_ENCRYPTION_KEY, so it is never overwritten.`);
  console.error('Move it somewhere safe first, then run this again.');
  process.exit(1);
}

let muted = false;
const output = new Writable({
  write(chunk, encoding, done) {
    if (!muted) process.stdout.write(chunk, encoding);
    done();
  },
});
const rl = createInterface({ input: process.stdin, output, terminal: true });
const ask = async (question) => (await rl.question(question)).trim();
const askHidden = async (question) => {
  process.stdout.write(question);
  muted = true;
  try {
    return await rl.question('');
  } finally {
    muted = false;
    process.stdout.write('\n');
  }
};

let client;
try {
  const apiId = Number(process.env.TELEGRAM_API_ID || (await ask('API ID (from my.telegram.org): ')));
  const apiHash = process.env.TELEGRAM_API_HASH || (await askHidden('API hash (hidden): ')).trim();
  if (!Number.isInteger(apiId) || apiId < 1 || !apiHash) throw new Error('The API ID and hash are required.');
  const proxyUrl = process.env.TELEGRAM_PROXY_URL || (await ask('Proxy URL (Enter for none): ')) || null;

  client = newTelegramClient({ apiId, apiHash, proxyUrl });
  console.log('Connecting to Telegram...');
  const me = await client.start({
    phone: () => ask('Phone number, with country code: '),
    code: () => ask('Code from Telegram: '),
    password: () => askHidden('Two-step verification password (hidden): '),
    invalidCodeCallback: (type) => console.log(`That ${type} was not correct. Try again.`),
  });
  console.log(`Signed in as ${me.displayName}.`);

  let channelId = process.env.TELEGRAM_CHANNEL_ID;
  let accessHash = process.env.TELEGRAM_CHANNEL_ACCESS_HASH;
  if (channelId && accessHash) {
    console.log('Keeping the storage channel from your environment variables.');
  } else {
    const updates = await client.call({
      _: 'channels.createChannel', broadcast: true, title: CHANNEL_TITLE,
      about: 'File storage for Flow. Do not delete messages here: they are the files.',
    });
    const channel = updates.chats?.find((c) => c._ === 'channel');
    if (!channel?.accessHash) throw new Error('Telegram did not return the new channel.');
    channelId = String(channel.id);
    accessHash = channel.accessHash.toString();
    console.log(`Created the private channel "${CHANNEL_TITLE}".`);
  }

  const lines = [
    'DRIVE_ENABLED=true',
    `TELEGRAM_API_ID=${apiId}`,
    `TELEGRAM_API_HASH=${apiHash}`,
    `TELEGRAM_SESSION=${await client.exportSession()}`,
    `TELEGRAM_CHANNEL_ID=${channelId}`,
    `TELEGRAM_CHANNEL_ACCESS_HASH=${accessHash}`,
    ...(proxyUrl ? [`TELEGRAM_PROXY_URL=${proxyUrl}`] : []),
    `DRIVE_SIGNING_SECRET=${process.env.DRIVE_SIGNING_SECRET || randomBytes(32).toString('hex')}`,
    `DRIVE_ENCRYPTION_KEY=${process.env.DRIVE_ENCRYPTION_KEY || randomBytes(32).toString('hex')}`,
  ];
  writeFileSync(OUT, `${lines.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
  console.log(`\nSaved to ${OUT}. Next:`);
  console.log('  1. Copy these variables into Coolify.');
  console.log('  2. Keep an offline copy of DRIVE_ENCRYPTION_KEY. Without it, uploaded files cannot be read.');
  console.log('  3. In Telegram, add a second company account as an admin of the channel.');
  console.log('  4. Use a separate login for local development; never run one session in two places.');
} catch (error) {
  const flood = tl.RpcError.is(error, 'FLOOD_WAIT_%d') ? ` Wait ${error.seconds} seconds first.` : '';
  console.error(`\nLogin failed: ${error.message}.${flood}`);
  process.exitCode = 1;
} finally {
  rl.close();
  await client?.destroy().catch(() => {});
}
process.exit();
