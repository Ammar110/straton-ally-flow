// The only place that talks to Telegram. Files are documents in a private
// channel ("channel"), or in Saved Messages when the account may not create
// one; files imported from the old TelegramDrive are messages
// in the account's Saved Messages ("self").
import { Long, MemoryStorage, MtProxyTcpTransport, SocksProxyTcpTransport, TelegramClient, proxyTransportFromUrl, tl } from '@mtcute/node';
import { MAX_PARTS, MAX_PARTS_PREMIUM, SAVED_MESSAGES, TELEGRAM_PART_BYTES } from './config.js';
import { PartsLostError } from './errors.js';

/** Files above this size must use the "big file" upload methods. */
const BIG_FILE_BYTES = 10 * 1024 * 1024;
const READ_AHEAD = 4;
const CALL = { floodSleepThreshold: 60_000, maxRetryCount: 5, timeout: 120_000 };

/** Longer than any healthy connection takes, proxies included. The library itself would retry forever. */
const CONNECT_TIMEOUT_MS = 60_000;

/** The connection through a proxy entered in the form. Throws when an MTProto secret is malformed. */
export function proxyTransport(proxy) {
  const { host, port, user, password, secret } = proxy;
  return proxy.type === 'mtproto' ? new MtProxyTcpTransport({ host, port, secret }) : new SocksProxyTcpTransport({ version: 5, host, port, user, password });
}

/** TELEGRAM_PROXY_URL. Names and passwords in it are percent-encoded, which the library doesn't undo. */
function transportFromUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'socks5:') return proxyTransportFromUrl(value);
  const user = decodeURIComponent(url.username) || undefined;
  return proxyTransport({ type: 'socks5', host: url.hostname, port: Number(url.port) || 1080, user, password: user && decodeURIComponent(url.password) });
}

export function newTelegramClient({ apiId, apiHash, proxyUrl, proxy }) {
  return new TelegramClient({
    apiId,
    apiHash,
    // Nothing on disk: the session comes from TELEGRAM_SESSION or the saved settings.
    storage: new MemoryStorage(),
    disableUpdates: true,
    logLevel: 1,
    ...(proxy ? { transport: proxyTransport(proxy) } : proxyUrl ? { transport: transportFromUrl(proxyUrl) } : {}),
  });
}

/** Where the bytes of a message are, or null when it has no file. */
export function locationOfMessage(message) {
  const media = message?.media;
  if (media?._ === 'messageMediaDocument' && media.document?._ === 'document') {
    const d = media.document;
    return {
      size: Number(d.size),
      dcId: d.dcId,
      compressedPhoto: false,
      input: { _: 'inputDocumentFileLocation', id: d.id, accessHash: d.accessHash, fileReference: d.fileReference, thumbSize: '' },
    };
  }
  // The old app let Telegram turn images into compressed photos.
  if (media?._ === 'messageMediaPhoto' && media.photo?._ === 'photo') {
    const p = media.photo;
    const sizes = p.sizes
      .map((s) => ({ type: s.type, bytes: s._ === 'photoSizeProgressive' ? Math.max(...s.sizes) : s._ === 'photoSize' ? s.size : 0 }))
      .sort((a, b) => b.bytes - a.bytes);
    if (!sizes[0]?.bytes) return null;
    return {
      size: sizes[0].bytes,
      dcId: p.dcId,
      compressedPhoto: true,
      input: { _: 'inputPhotoFileLocation', id: p.id, accessHash: p.accessHash, fileReference: p.fileReference, thumbSize: sizes[0].type },
    };
  }
  return null;
}

/** The id of the message a sendMedia call created. */
export function sentMessageId(updates, randomId) {
  const list = updates?.updates ?? (updates?.update ? [updates.update] : []);
  const match = list.find((u) => u._ === 'updateMessageID' && u.randomId.eq(randomId));
  if (match) return match.id;
  const created = list.find((u) => u._ === 'updateNewChannelMessage' || u._ === 'updateNewMessage');
  if (created?.message?.id) return created.message.id;
  throw new Error('Telegram did not return the new message id');
}

export function createTelegram(config, { createClient = newTelegramClient, connectTimeoutMs = CONNECT_TIMEOUT_MS } = {}) {
  let connecting = null;
  let closed = false;
  let state = null;
  let lastError = null;

  async function connect() {
    if (closed) throw new Error('The Telegram connection was replaced');
    const client = createClient(config);
    let timer;
    try {
      const open = (async () => {
        await client.importSession(config.session);
        await client.connect();
        return client.getMe();
      })();
      open.catch(() => {});
      const me = await Promise.race([
        open,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Telegram did not answer. Check the proxy')), connectTimeoutMs);
        }),
      ]);
      if (closed) throw new Error('The Telegram connection was replaced');
      return { client, selfId: me.id, isPremium: Boolean(me.isPremium) };
    } catch (error) {
      await client.destroy?.().catch(() => {});
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function ready() {
    if (state) return state;
    connecting ??= connect()
      .then((s) => {
        state = s;
        lastError = null;
        return s;
      })
      .catch((error) => {
        lastError = error instanceof Error ? error.message : String(error);
        throw error;
      })
      .finally(() => {
        connecting = null;
      });
    return connecting;
  }

  async function call(request, options = {}) {
    const { client } = await ready();
    return client.call(request, { ...CALL, ...options });
  }

  const channelHash = config.channelAccessHash ? Long.fromString(config.channelAccessHash) : Long.ZERO;
  /** Where new files go. Rows say "channel" either way. */
  const inSaved = String(config.channelId) === SAVED_MESSAGES;
  const inputPeer = inSaved ? { _: 'inputPeerSelf' } : { _: 'inputPeerChannel', channelId: config.channelId, accessHash: channelHash };
  const inputChannel = { _: 'inputChannel', channelId: config.channelId, accessHash: channelHash };

  async function fetchMessage(peer, messageId) {
    const { selfId } = await ready();
    const id = [{ _: 'inputMessageID', id: messageId }];
    const result =
      peer === 'channel' && !inSaved
        ? await call({ _: 'channels.getMessages', channel: inputChannel, id })
        : await call({ _: 'messages.getMessages', id });
    const message = result.messages?.find((m) => m._ === 'message' && m.id === messageId);
    if (!message) return null;
    // messages.getMessages reads any private chat by id: only ever accept Saved Messages.
    if ((peer === 'self' || inSaved) && !(message.peerId?._ === 'peerUser' && message.peerId.userId === selfId)) return null;
    return message;
  }

  async function locate(peer, messageId) {
    return locationOfMessage(await fetchMessage(peer, messageId));
  }

  async function sendPart({ fileId, part, totalParts, totalBytes, bytes }) {
    const id = Long.fromString(fileId);
    const request =
      totalBytes > BIG_FILE_BYTES
        ? { _: 'upload.saveBigFilePart', fileId: id, filePart: part, fileTotalParts: totalParts, bytes }
        : { _: 'upload.saveFilePart', fileId: id, filePart: part, bytes };
    const ok = await call(request, { kind: totalBytes > BIG_FILE_BYTES ? 'upload' : 'main' });
    if (!ok) throw new Error(`Telegram refused part ${part}`);
  }

  /** Sends the uploaded parts as a document. Calling it twice with the same randomId sends one message. */
  async function sendDocument({ fileId, randomId, totalParts, totalBytes, caption }) {
    const id = Long.fromString(fileId);
    const random = Long.fromString(randomId);
    const name = `${caption}.bin`;
    const file =
      totalBytes > BIG_FILE_BYTES
        ? { _: 'inputFileBig', id, parts: totalParts, name }
        : { _: 'inputFile', id, parts: totalParts, name, md5Checksum: '' };
    try {
      const updates = await call({
        _: 'messages.sendMedia',
        peer: inputPeer,
        silent: true,
        message: caption,
        randomId: random,
        media: {
          _: 'inputMediaUploadedDocument',
          forceFile: true,
          file,
          mimeType: 'application/octet-stream',
          attributes: [{ _: 'documentAttributeFilename', fileName: name }],
        },
      });
      return sentMessageId(updates, random);
    } catch (error) {
      if (tl.RpcError.is(error, 'RANDOM_ID_DUPLICATE')) {
        // An earlier attempt got through but its answer was lost.
        const found = await call({
          _: 'messages.search', peer: inputPeer, q: caption, filter: { _: 'inputMessagesFilterEmpty' },
          minDate: 0, maxDate: 0, offsetId: 0, addOffset: 0, limit: 5, maxId: 0, minId: 0, hash: Long.ZERO,
        });
        const message = found.messages?.find((m) => m._ === 'message' && m.message === caption);
        if (message) return message.id;
      }
      if (tl.RpcError.is(error) && /^FILE_PART(S|_\d+|_%d)?_?(MISSING|INVALID|EMPTY)/.test(error.text)) {
        throw new PartsLostError(error.text);
      }
      throw error;
    }
  }

  async function deleteMessage(peer, messageId) {
    // Already gone (or not ours to delete) counts as done.
    if (!(await fetchMessage(peer, messageId))) return;
    if (peer === 'channel' && !inSaved) await call({ _: 'channels.deleteMessages', channel: inputChannel, id: [messageId] });
    else await call({ _: 'messages.deleteMessages', revoke: true, id: [messageId] });
  }

  /**
   * Document metadata from Saved Messages, newest first. The importer applies
   * the old app's filename signature before storing anything.
   */
  async function legacyDocuments(maxMessages = 20_000) {
    const { selfId } = await ready();
    const messages = [];
    let offsetId = 0;
    let scanned = 0;
    while (scanned < maxMessages) {
      const result = await call({
        _: 'messages.search', peer: { _: 'inputPeerSelf' }, q: '', filter: { _: 'inputMessagesFilterDocument' },
        minDate: 0, maxDate: 0, offsetId, addOffset: 0, limit: Math.min(100, maxMessages - scanned), maxId: 0, minId: 0, hash: Long.ZERO,
      });
      const page = result.messages ?? [];
      const regular = page.filter((m) => m._ === 'message' && m.peerId?._ === 'peerUser' && m.peerId.userId === selfId);
      scanned += page.length;
      for (const message of regular) {
        const document = message.media?._ === 'messageMediaDocument' && message.media.document?._ === 'document' ? message.media.document : null;
        const storedName = document?.attributes?.find((a) => a._ === 'documentAttributeFilename')?.fileName;
        if (!document || !storedName) continue;
        messages.push({
          messageId: message.id,
          caption: message.message,
          storedName,
          size: Number(document.size),
          mimeType: document.mimeType || null,
          createdAt: new Date(Number(message.date) * 1000).toISOString(),
        });
      }
      const next = Math.min(...page.map((m) => m.id).filter(Number.isSafeInteger));
      if (page.length < 100 || !Number.isSafeInteger(next) || next < 1 || next === offsetId) break;
      offsetId = next;
    }
    return { messages, scanned, truncated: scanned >= maxMessages };
  }

  /**
   * Bytes start..end (inclusive) of a file, in order. Requests a few parts
   * ahead and stops when the consumer stops reading.
   */
  async function* read({ peer, messageId, location, start, end, signal }) {
    let current = location;
    let dcId = location.dcId;

    const fetchPart = async (offset) => {
      for (let attempt = 0; ; attempt += 1) {
        signal?.throwIfAborted();
        try {
          const result = await call(
            { _: 'upload.getFile', location: current.input, offset, limit: TELEGRAM_PART_BYTES },
            { kind: 'download', dcId, abortSignal: signal },
          );
          if (result._ !== 'upload.file') throw new Error(`Unexpected answer from Telegram: ${result._}`);
          return result.bytes;
        } catch (error) {
          if (attempt >= 3 || !tl.RpcError.is(error)) throw error;
          if (tl.RpcError.is(error, 'FILE_MIGRATE_%d')) dcId = error.newDc;
          else if (/^FILE_REFERENCE_/.test(error.text)) {
            const fresh = await locate(peer, messageId);
            if (!fresh) throw new Error('The file is no longer in Telegram');
            current = fresh;
          } else throw error;
        }
      }
    };

    const first = Math.floor(start / TELEGRAM_PART_BYTES);
    const last = Math.floor(end / TELEGRAM_PART_BYTES);
    const pending = [];
    let next = first;
    const fill = () => {
      while (pending.length < READ_AHEAD && next <= last) {
        const promise = fetchPart(next * TELEGRAM_PART_BYTES);
        promise.catch(() => {}); // reported when awaited below
        pending.push(promise);
        next += 1;
      }
    };
    for (let part = first; part <= last; part += 1) {
      fill();
      const bytes = await pending.shift();
      const base = part * TELEGRAM_PART_BYTES;
      const from = Math.max(start - base, 0);
      const to = Math.min(end - base + 1, TELEGRAM_PART_BYTES);
      if (bytes.length < to) throw new Error('Telegram returned less data than expected');
      yield bytes.subarray(from, to);
    }
  }

  return {
    ready,
    call,
    /** True when new files are kept in Saved Messages. */
    inSaved,
    locate,
    sendPart,
    sendDocument,
    deleteMessage,
    legacyDocuments,
    read,
    /** The largest file the account can store. */
    async maxBytes() {
      const { isPremium } = await ready();
      return (isPremium ? MAX_PARTS_PREMIUM : MAX_PARTS) * TELEGRAM_PART_BYTES;
    },
    status: () => ({ connected: Boolean(state), isPremium: state?.isPremium ?? false, proxy: Boolean(config.proxy || config.proxyUrl), lastError }),
    /** For good: it never reconnects, so a session is not used twice. */
    async close() {
      closed = true;
      await connecting?.catch(() => {});
      await state?.client.destroy().catch(() => {});
      state = null;
    },
  };
}
