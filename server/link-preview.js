import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';

const MAX_HTML_BYTES = 512 * 1024;
const MAX_URL_LENGTH = 2048;
const MAX_REDIRECTS = 3;
const REQUEST_TIMEOUT_MS = 7000;
const CACHE_TTL_MS = 30 * 60_000;
const cache = new Map();

export function isPublicIp(address) {
  const family = isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    );
  }
  if (family === 6) {
    const first = Number.parseInt(address.split(':')[0], 16);
    return first >= 0x2000 && first <= 0x3fff && !address.toLowerCase().startsWith('2001:db8:');
  }
  return false;
}

export function normalizePreviewUrl(input) {
  if (typeof input !== 'string' || input.length > MAX_URL_LENGTH) throw new Error('Invalid URL');
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Unsupported URL');
  if (url.port && !['80', '443'].includes(url.port)) throw new Error('Unsupported URL port');
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (hostname === 'localhost' || /\.(localhost|local|internal|lan|test|invalid)$/.test(hostname)) throw new Error('Private host');
  if (isIP(hostname) && !isPublicIp(hostname)) throw new Error('Private address');
  url.hash = '';
  return url;
}

async function safeLookup(hostname, options, callback) {
  try {
    const addresses = await lookup(hostname, { all: true, verbatim: true });
    if (addresses.length === 0 || addresses.some((entry) => !isPublicIp(entry.address))) throw new Error('Private address');
    const selected = addresses[0];
    if (options?.all) callback(null, [selected]);
    else callback(null, selected.address, selected.family);
  } catch (error) {
    callback(error);
  }
}

function readHtml(url) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = transport(url, {
      method: 'GET',
      lookup: safeLookup,
      agent: false,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': 'StratonAllyLinkPreview/1.0',
      },
    }, (res) => {
      const status = res.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        resolve({ redirect: res.headers.location });
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        reject(new Error(`Website returned ${status}`));
        return;
      }
      const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
      if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
        res.resume();
        reject(new Error('Website did not return HTML'));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_HTML_BYTES) {
          req.destroy(new Error('Website response is too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ html: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    const timer = setTimeout(() => req.destroy(new Error('Website took too long')), REQUEST_TIMEOUT_MS);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end();
  });
}

function decodeEntities(value) {
  return value.replace(/&(#(?:x[0-9a-f]+|[0-9]+)|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity) => {
    const key = entity.toLowerCase();
    if (key.startsWith('#')) {
      const code = key[1] === 'x' ? Number.parseInt(key.slice(2), 16) : Number.parseInt(key.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[key] ?? whole;
  });
}

function cleanText(value, maxLength) {
  return decodeEntities(value.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

export function parseLinkMetadata(html, pageUrl) {
  const metadata = new Map();
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = new Map();
    for (const match of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      attributes.set(match[1].toLowerCase(), match[2] ?? match[3] ?? match[4]);
    }
    const key = (attributes.get('property') ?? attributes.get('name') ?? '').toLowerCase();
    if (key && !metadata.has(key)) metadata.set(key, attributes.get('content') ?? '');
  }
  const page = normalizePreviewUrl(String(pageUrl));
  const rawTitle = metadata.get('og:title') || metadata.get('twitter:title') || /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || page.hostname;
  const rawDescription = metadata.get('og:description') || metadata.get('twitter:description') || metadata.get('description') || '';
  const rawImage = metadata.get('og:image') || metadata.get('twitter:image') || '';
  let image = null;
  if (rawImage) {
    try { image = normalizePreviewUrl(new URL(rawImage, page).toString()).toString(); } catch { /* skip unsafe image */ }
  }
  return {
    url: page.toString(),
    hostname: page.hostname,
    siteName: cleanText(metadata.get('og:site_name') || page.hostname, 80),
    title: cleanText(rawTitle, 160) || page.hostname,
    description: cleanText(rawDescription, 280),
    image,
  };
}

export async function fetchLinkPreview(input) {
  let url = normalizePreviewUrl(input);
  const key = url.toString();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const response = await readHtml(url);
    if (response.redirect) {
      url = normalizePreviewUrl(new URL(response.redirect, url).toString());
      continue;
    }
    const value = parseLinkMetadata(response.html, url);
    cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return value;
  }
  throw new Error('Too many redirects');
}
