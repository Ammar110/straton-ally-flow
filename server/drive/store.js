import { createClient } from '@supabase/supabase-js';
import { sha256Hex } from './crypto.js';

/** A database refusal the caller should see, e.g. "You can't upload to this drive". */
export class StoreError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const STATUS_BY_CODE = { '42501': 403, P0002: 404, '22023': 400, '23514': 400, '22P02': 400 };
const TOKEN_CACHE_MS = 30_000;

/**
 * Database access with the service role. Every drive_server_* function takes
 * the authenticated user id and decides access itself, so a role change or a
 * deactivated account takes effect on the very next request.
 */
export function createStore({ supabaseUrl, serviceRoleKey }) {
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(supabaseUrl, serviceRoleKey, options);
  const tokens = new Map();

  return {
    /** The signed-in user's id for an access token, or null. */
    async userId(token) {
      const key = sha256Hex(token);
      const now = Date.now();
      const cached = tokens.get(key);
      if (cached && cached.until > now) return cached.id;
      const { data, error } = await admin.auth.getUser(token);
      if (error || !data.user) return null;
      if (tokens.size > 1000) for (const [k, v] of tokens) if (v.until <= now) tokens.delete(k);
      tokens.set(key, { id: data.user.id, until: now + TOKEN_CACHE_MS });
      return data.user.id;
    },
    async rpc(name, args) {
      const { data, error } = await admin.rpc(name, args);
      if (error) {
        const status = STATUS_BY_CODE[error.code];
        if (status) throw new StoreError(error.message, status);
        throw new Error(`${name} failed: ${error.message}`);
      }
      return data;
    },
  };
}
