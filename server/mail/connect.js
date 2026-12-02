import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { resolveMailHost } from './net-guard.js';

const CONNECT_MS = 15_000;
const MB = 1024 * 1024;

/** TLS settings shared by IMAP and SMTP. Certificates are always checked. */
function tlsFor(servername) {
  return { servername, minVersion: 'TLSv1.2', rejectUnauthorized: true };
}

/**
 * An ImapFlow client for an account, not yet connected. `server` is
 * { host, port, security }, `login` is { user, pass }.
 */
export async function createImapClient(server, login, { allowPrivate = false, lookup } = {}) {
  const { address, servername } = await resolveMailHost(server.host, { allowPrivate, lookup });
  return new ImapFlow({
    host: address,
    port: server.port,
    servername,
    secure: server.security === 'tls',
    doSTARTTLS: server.security === 'starttls' ? true : server.security === 'none' ? false : undefined,
    tls: tlsFor(servername),
    auth: { user: login.user, pass: login.pass },
    logger: false,
    emitLogs: false,
    disableAutoIdle: true,
    connectionTimeout: CONNECT_MS,
    greetingTimeout: CONNECT_MS,
    socketTimeout: 5 * 60_000,
    // A hostile server could announce huge responses; keep memory bounded.
    maxLiteralSize: 60 * MB,
    maxResponseSize: 80 * MB,
    clientInfo: { name: 'Flow' },
  });
}

/** A nodemailer transport for an account's SMTP server. */
export async function createSmtpTransport(server, login, { allowPrivate = false, lookup } = {}) {
  const { address, servername } = await resolveMailHost(server.host, { allowPrivate, lookup });
  return nodemailer.createTransport({
    host: address,
    port: server.port,
    secure: server.security === 'tls',
    requireTLS: server.security === 'starttls',
    ignoreTLS: server.security === 'none',
    tls: tlsFor(servername),
    auth: { user: login.user, pass: login.pass },
    connectionTimeout: CONNECT_MS,
    greetingTimeout: CONNECT_MS,
    socketTimeout: 60_000,
    logger: false,
    debug: false,
  });
}

/** Signs in to both servers and signs out again. Throws with side 'imap' or 'smtp'. */
export async function testConnection(servers, login, options = {}) {
  let client;
  try {
    client = await createImapClient(servers.imap, login, options);
    await client.connect();
    await client.logout();
  } catch (error) {
    client?.close();
    error.side = 'imap';
    throw error;
  }
  let transport;
  try {
    transport = await createSmtpTransport(servers.smtp, login, options);
    await transport.verify();
  } catch (error) {
    error.side = 'smtp';
    throw error;
  } finally {
    transport?.close();
  }
}

/**
 * Keeps one signed-in IMAP connection per account for a short while, so
 * opening one message after another does not sign in every time.
 */
export function createImapPool({ open, idleMs = 3 * 60_000, max = 300 } = {}) {
  const entries = new Map();

  function drop(key) {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    entry.client.then((client) => client.close(), () => {});
  }

  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of entries) if (entry.busy === 0 && now - entry.lastUsed > idleMs) drop(key);
  }, 30_000);
  sweeper.unref?.();

  async function connect(account) {
    const client = await (open ? open(account) : account.open());
    client.on('error', () => {}); // reported through the failing command
    await client.connect();
    return client;
  }

  return {
    /** Runs fn(client) on the account's connection. `version` changes when the login does. */
    async use(account, fn) {
      const key = account.id;
      let entry = entries.get(key);
      if (entry && entry.version !== account.version) {
        drop(key);
        entry = undefined;
      }
      if (entry) {
        const client = await entry.client.catch(() => null);
        if (!client || !client.usable) {
          drop(key);
          entry = undefined;
        }
      }
      if (!entry) {
        if (entries.size >= max) {
          const oldest = [...entries].filter(([, e]) => e.busy === 0).sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
          if (oldest) drop(oldest[0]);
        }
        entry = { client: connect(account), version: account.version, lastUsed: Date.now(), busy: 0 };
        entries.set(key, entry);
        entry.client.catch(() => { if (entries.get(key) === entry) entries.delete(key); });
      }
      entry.busy += 1;
      try {
        const client = await entry.client;
        return await fn(client);
      } catch (error) {
        // A broken connection is dropped; a refused command leaves it usable.
        const client = await entry.client.catch(() => null);
        if (!client?.usable) drop(key);
        throw error;
      } finally {
        entry.busy -= 1;
        entry.lastUsed = Date.now();
      }
    },
    drop,
    size: () => entries.size,
    close() {
      clearInterval(sweeper);
      for (const key of [...entries.keys()]) drop(key);
    },
  };
}
