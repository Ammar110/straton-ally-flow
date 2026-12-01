// Signing in to Telegram with the storage connection form: phone number, code
// and, if the account has one, the two-step verification password. Nothing here
// is logged, and nothing is kept once the sign-in is finished or abandoned.
import { randomUUID } from 'node:crypto';
import { Long, tl } from '@mtcute/node';
import { SAVED_MESSAGES } from './config.js';
import { proxyTransport } from './telegram.js';

const KEEP_MS = 15 * 60_000;
export const STEP_TIMEOUT_MS = 60_000;
const CHANNEL_TITLE = 'Flow Drive storage';

/** A problem to show the admin. */
export class SetupError extends Error {}

const MESSAGES = {
  API_ID_INVALID: 'The API ID and API hash do not belong together. Copy both from my.telegram.org.',
  API_ID_PUBLISHED_FLOOD: 'Telegram has blocked this API ID. Create a new one at my.telegram.org.',
  PHONE_NUMBER_INVALID: 'Telegram does not know this phone number. Include the country code.',
  PHONE_NUMBER_BANNED: 'Telegram has banned this phone number.',
  PHONE_NUMBER_FLOOD: 'Too many sign-ins with this number today. Try again tomorrow.',
  PHONE_NUMBER_UNOCCUPIED: 'There is no Telegram account with this number.',
  PHONE_PASSWORD_FLOOD: 'Too many attempts. Try again later.',
  PHONE_CODE_INVALID: 'That code is not correct.',
  PHONE_CODE_EMPTY: 'Enter the code.',
  PHONE_CODE_EXPIRED: 'That code has expired. Start again.',
  PASSWORD_HASH_INVALID: 'That password is not correct.',
  CHANNELS_TOO_MUCH: 'This account is in too many channels to create another one.',
  USER_RESTRICTED: 'Telegram has limited this account. Open the @SpamBot chat in Telegram to see why and for how long.',
  AUTH_KEY_DUPLICATED: 'Telegram closed the connection because it was used in two places. Sign in again.',
};

export function explain(error) {
  if (error instanceof SetupError) return error.message;
  if (tl.RpcError.is(error)) {
    if (tl.RpcError.is(error, 'FLOOD_WAIT_%d')) return `Telegram asks to wait ${Math.ceil(error.seconds / 60)} minutes before trying again.`;
    return MESSAGES[error.text] ?? `Telegram refused: ${error.text}`;
  }
  return 'Telegram could not be reached. Check the proxy, then try again.';
}

/** Telegram clients retry forever, so an unreachable proxy would never give an answer. */
export async function withTimeout(promise, ms, message) {
  let timer;
  promise.catch(() => {});
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new SetupError(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const text = (value, max = 255) => (typeof value === 'string' && value.trim().length <= max ? value.trim() : '');

/** Checks the proxy fields of the form. Null means no proxy. */
export function readProxy(input) {
  if (input === null || input === undefined) return null;
  const host = text(input.host);
  const port = Number(input.port);
  if (!/^[a-z0-9._:-]+$/i.test(host)) throw new SetupError('Enter the proxy server, for example proxy.example.com.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new SetupError('The proxy port must be between 1 and 65535.');
  let proxy;
  if (input.type === 'socks5') {
    const user = text(input.user);
    const password = typeof input.password === 'string' ? input.password.slice(0, 255) : '';
    if (Boolean(user) !== Boolean(password)) throw new SetupError('Enter both the proxy username and password, or neither.');
    proxy = { type: 'socks5', host, port, ...(user ? { user, password } : {}) };
  } else if (input.type === 'mtproto') {
    proxy = { type: 'mtproto', host, port, secret: text(input.secret, 600) };
  } else throw new SetupError('Choose SOCKS5 or MTProto.');
  try {
    proxyTransport(proxy);
  } catch {
    throw new SetupError('The MTProto proxy secret is not valid.');
  }
  return proxy;
}

export function readSignIn(input) {
  const apiId = Number(input?.apiId);
  const apiHash = text(input?.apiHash).toLowerCase();
  const phone = text(input?.phone, 30).replace(/[\s()-]/g, '');
  if (!/^\+?\d{6,15}$/.test(phone)) throw new SetupError('Enter the phone number with its country code, for example +1234567890.');
  if (!Number.isInteger(apiId) || apiId < 1 || apiId > 2 ** 31 - 1) throw new SetupError('The API ID is the number from my.telegram.org.');
  if (!/^[0-9a-f]{32}$/.test(apiHash)) throw new SetupError('The API hash is the 32-character code from my.telegram.org.');
  return { apiId, apiHash, phone: phone.startsWith('+') ? phone : `+${phone}`, proxy: readProxy(input?.proxy) };
}

/** +92•••••••67: enough to recognise, not enough to misuse. */
export const maskPhone = (phone) => `${phone.slice(0, 3)}${'•'.repeat(Math.max(phone.length - 5, 0))}${phone.slice(-2)}`;

/** Refused for good, e.g. USER_RESTRICTED. Not a flood wait, a dead login or a problem on Telegram's side. */
const isRefusal = (error) => tl.RpcError.is(error) && (error.code === 400 || error.code === 403);

/**
 * Where the files are kept: the known place, checked, or a new private
 * channel. An account that Telegram doesn't allow to create channels (limited
 * after spam reports, or in too many already) keeps them in Saved Messages.
 */
export async function storageChannel(client, known) {
  if (known?.id === SAVED_MESSAGES) return known;
  if (known) {
    const found = await client
      .call({ _: 'channels.getChannels', id: [{ _: 'inputChannel', channelId: Number(known.id), accessHash: Long.fromString(known.accessHash) }] })
      .catch((error) => {
        if (isRefusal(error)) return null;
        throw error;
      });
    const channel = found?.chats?.[0];
    if (channel?._ !== 'channel' || channel.left) {
      throw new SetupError('This Telegram account cannot open the storage channel. Sign in with the account that created it.');
    }
    return known;
  }
  let updates;
  try {
    updates = await client.call({
      _: 'channels.createChannel', broadcast: true, title: CHANNEL_TITLE,
      about: 'File storage for Flow. Do not delete messages here: they are the files.',
    });
  } catch (error) {
    if (!isRefusal(error)) throw error;
    return { id: SAVED_MESSAGES, accessHash: '0' };
  }
  const channel = updates.chats?.find((c) => c._ === 'channel');
  if (!channel?.accessHash) throw new SetupError('Telegram did not create the storage channel. Try again.');
  return { id: String(channel.id), accessHash: channel.accessHash.toString() };
}

/**
 * Sign-ins in progress, one per admin, in memory only. `finish` is called once
 * signed in; if it fails or takes too long, the new login is ended again.
 */
export function createLogins({ createClient, finish, timeoutMs = STEP_TIMEOUT_MS, keepMs = KEEP_MS }) {
  const pending = new Map();

  function forget(userId) {
    const login = pending.get(userId);
    if (!login) return;
    pending.delete(userId);
    clearTimeout(login.timer);
    login.client.destroy().catch(() => {});
  }

  function find(userId, id) {
    const login = pending.get(userId);
    if (!login || login.id !== id) throw new SetupError('This sign-in has expired. Start again.');
    if (login.busy) throw new SetupError('Still working on the last step.');
    return login;
  }

  const step = (login, promise) => withTimeout(promise, login.details.proxy ? timeoutMs : Math.min(timeoutMs, 45_000),
    login.details.proxy ? 'Telegram did not answer through this proxy. Check the proxy and try again.' : 'Telegram did not answer. If it is blocked on this server, use a proxy.');

  async function complete(login, userId) {
    let givenUp = false;
    const stillWanted = () => {
      if (givenUp) throw new SetupError('This sign-in has expired. Start again.');
    };
    try {
      await step(login, (async () => {
        const me = await login.client.getMe();
        await finish(login.client, login.details, me, userId, stillWanted);
      })());
      forget(userId);
      return { done: true };
    } catch (error) {
      givenUp = true;
      // Don't leave a login behind that nothing uses.
      await withTimeout(login.client.call({ _: 'auth.logOut' }), 10_000, '').catch(() => {});
      forget(userId);
      throw error;
    }
  }

  async function exclusive(login, work) {
    login.busy = true;
    try {
      return await work();
    } finally {
      login.busy = false;
    }
  }

  return {
    /** Connects and asks Telegram to send a code. */
    async start(userId, details) {
      if (pending.get(userId)?.busy) throw new SetupError('Still working on the last step.');
      forget(userId);
      const login = { id: randomUUID(), details, client: createClient({ apiId: details.apiId, apiHash: details.apiHash, proxy: details.proxy }), busy: false };
      login.timer = setTimeout(() => forget(userId), keepMs);
      login.timer.unref?.();
      pending.set(userId, login);
      try {
        const sent = await exclusive(login, () => step(login, (async () => {
          await login.client.connect();
          return login.client.sendCode({ phone: details.phone });
        })()));
        if (!sent?.phoneCodeHash) throw new SetupError('Telegram did not send a code. Try again.');
        if (sent.type === 'email_required') throw new SetupError('Telegram wants a sign-in email for this account first. Open the Telegram app and set it up.');
        login.codeHash = sent.phoneCodeHash;
        return { loginId: login.id, sentTo: sent.type === 'app' ? 'app' : sent.type?.startsWith('sms') ? 'sms' : (sent.type ?? 'app') };
      } catch (error) {
        if (pending.get(userId) === login) forget(userId);
        throw error;
      }
    },

    async code(userId, { loginId, code }) {
      const login = find(userId, loginId);
      const phoneCode = text(code, 30).replace(/[\s-]/g, '');
      if (!phoneCode) throw new SetupError('Enter the code.');
      return exclusive(login, async () => {
        try {
          await step(login, login.client.signIn({ phone: login.details.phone, phoneCodeHash: login.codeHash, phoneCode }));
        } catch (error) {
          if (tl.RpcError.is(error, 'SESSION_PASSWORD_NEEDED')) {
            login.needsPassword = true;
            return { needsPassword: true };
          }
          if (tl.RpcError.is(error, 'PHONE_CODE_EXPIRED')) forget(userId);
          throw error;
        }
        return complete(login, userId);
      });
    },

    async password(userId, { loginId, password }) {
      const login = find(userId, loginId);
      if (!login.needsPassword) throw new SetupError('Enter the code first.');
      if (typeof password !== 'string' || !password || password.length > 500) throw new SetupError('Enter the two-step verification password.');
      return exclusive(login, async () => {
        await step(login, login.client.checkPassword(password));
        return complete(login, userId);
      });
    },

    cancel: forget,
  };
}
