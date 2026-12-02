import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isPublicIp } from '../link-preview.js';

// Anyone can type a server name under "Other", so the Node server must not be
// usable to reach its own network: localhost, the cloud metadata address, the
// LAN, the database. The name is resolved here, every address is checked, and
// the connection is then made to that checked address (with the name kept for
// the TLS certificate check), so a name that changes its answer between the
// check and the connection gets nowhere.

export class BlockedHostError extends Error {
  constructor(host) {
    super(`${host} is a private or local address. Use your provider's public server name.`);
    this.code = 'MAIL_BLOCKED_HOST';
  }
}

/** Public, and not an IPv6 form that carries an IPv4 address (6to4, Teredo). */
export function isPublicMailAddress(address) {
  if (!isPublicIp(address)) return false;
  if (isIP(address) === 6) {
    const lower = address.toLowerCase();
    if (lower.startsWith('2002:') || /^2001:0*:/.test(lower)) return false;
  }
  return true;
}

/**
 * The address to connect to for a mail server name. With allowPrivate (local
 * development only) any address is accepted.
 */
export async function resolveMailHost(host, { allowPrivate = false, lookup = dnsLookup } = {}) {
  const name = String(host).trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (isIP(name)) {
    if (!allowPrivate && !isPublicMailAddress(name)) throw new BlockedHostError(name);
    return { address: name, servername: undefined };
  }
  if (!allowPrivate && (name === 'localhost' || /\.(localhost|local|internal|lan|home|corp|test|invalid)$/.test(name))) {
    throw new BlockedHostError(name);
  }
  let addresses;
  try {
    addresses = await lookup(name, { all: true, verbatim: true });
  } catch (error) {
    const unknown = new Error(`${name} was not found. Check the server name.`);
    unknown.code = error.code === 'ENOTFOUND' || error.code === 'ENODATA' ? 'ENOTFOUND' : error.code;
    throw unknown;
  }
  if (addresses.length === 0) {
    const unknown = new Error(`${name} was not found. Check the server name.`);
    unknown.code = 'ENOTFOUND';
    throw unknown;
  }
  if (!allowPrivate && addresses.some((entry) => !isPublicMailAddress(entry.address))) throw new BlockedHostError(name);
  return { address: addresses[0].address, servername: name };
}
