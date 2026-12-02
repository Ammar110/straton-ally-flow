// Small HTTP helpers for streaming stored files.

// Types a browser may show inside Flow's own origin. Everything else is forced
// to download: an uploaded HTML or SVG file shown here could steal a login.
const INLINE_TYPES = new Set([
  'application/pdf',
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp',
  'video/mp4', 'video/webm', 'video/ogg', 'video/quicktime',
  'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/flac', 'audio/aac', 'audio/x-m4a', 'audio/x-wav',
]);
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'csv', 'json', 'xml', 'log', 'yaml', 'yml', 'ini', 'sql']);

/** The safe Content-Type for showing a file inline, or null if it must be downloaded. */
export function inlineType(name, mimeType) {
  const mime = String(mimeType ?? '').split(';')[0].trim().toLowerCase();
  if (INLINE_TYPES.has(mime)) return mime;
  const ext = String(name).split('.').pop()?.toLowerCase() ?? '';
  // Text of any kind (HTML included) is only ever shown as plain text.
  if (mime.startsWith('text/') || TEXT_EXTENSIONS.has(ext)) return 'text/plain; charset=utf-8';
  if (mime === '' || mime === 'application/octet-stream') {
    const byExt = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', mp4: 'video/mp4', mp3: 'audio/mpeg' };
    return byExt[ext] ?? null;
  }
  return null;
}

export function contentDisposition(kind, name) {
  const ascii = String(name).replace(/[^\x20-\x7e]/g, '_').replace(/["\\%]/g, '_');
  const utf8 = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/**
 * Parses a single-range header. Returns null when there is no usable range
 * (send everything), 'invalid' for an unsatisfiable one, or inclusive bounds.
 */
export function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? '').trim());
  if (!match || (match[1] === '' && match[2] === '')) return null;
  let start;
  let end;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (suffix === 0) return 'invalid';
    start = Math.max(size - suffix, 0);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
    if (start >= size) return 'invalid';
    if (match[2] !== '' && Number(match[2]) < start) return null;
  }
  return { start, end };
}

/** Fixed-window request counter per key. Enough for one server instance. */
export function createRateLimiter({ limit, windowMs }) {
  const hits = new Map();
  return (key, now = Date.now()) => {
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= limit;
  };
}

/**
 * Counting semaphore with a short queue. A page full of images asks for all of
 * them at once; those wait their turn instead of failing.
 */
export function createQueue({ perKey, total, maxWaiting, waitMs }) {
  const used = new Map();
  const waiting = [];
  let running = 0;
  const free = (key) => running < total && (used.get(key) ?? 0) < perKey;
  const take = (key) => {
    running += 1;
    used.set(key, (used.get(key) ?? 0) + 1);
  };
  const next = () => {
    for (let i = 0; i < waiting.length && running < total; ) {
      const w = waiting[i];
      if (free(w.key)) {
        waiting.splice(i, 1);
        clearTimeout(w.timer);
        take(w.key);
        w.resolve(true);
      } else i += 1;
    }
  };
  return {
    /** Resolves true once there is room, false when it took too long or the queue is full. */
    acquire(key) {
      if (free(key)) {
        take(key);
        return Promise.resolve(true);
      }
      if (waiting.length >= maxWaiting) return Promise.resolve(false);
      return new Promise((resolve) => {
        const w = { key, resolve };
        w.timer = setTimeout(() => {
          waiting.splice(waiting.indexOf(w), 1);
          resolve(false);
        }, waitMs);
        waiting.push(w);
      });
    },
    release(key) {
      running -= 1;
      const n = (used.get(key) ?? 1) - 1;
      if (n <= 0) used.delete(key);
      else used.set(key, n);
      next();
    },
  };
}

/** Small least-recently-used cache for decrypted images, bounded in bytes. Memory only, never disk. */
export function createByteCache(maxBytes) {
  const items = new Map();
  let bytes = 0;
  return {
    get(key) {
      const value = items.get(key);
      if (!value) return null;
      items.delete(key);
      items.set(key, value);
      return value;
    },
    set(key, value) {
      if (value.length > maxBytes) return;
      if (items.has(key)) bytes -= items.get(key).length;
      items.delete(key);
      items.set(key, value);
      bytes += value.length;
      for (const [k, v] of items) {
        if (bytes <= maxBytes) break;
        items.delete(k);
        bytes -= v.length;
      }
    },
    get size() {
      return bytes;
    },
  };
}

/** Counting semaphore without a queue: refuse instead of piling up work. */
export function createSlots(limit) {
  const used = new Map();
  return {
    take(key) {
      const n = used.get(key) ?? 0;
      if (n >= limit) return false;
      used.set(key, n + 1);
      return true;
    },
    release(key) {
      const n = (used.get(key) ?? 1) - 1;
      if (n <= 0) used.delete(key);
      else used.set(key, n);
    },
  };
}
