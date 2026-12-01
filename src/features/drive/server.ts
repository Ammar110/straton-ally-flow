import { supabase } from '@/integrations/supabase/client';

/**
 * Where the Node server is. Empty when it also serves the website; otherwise
 * VITE_SOCKET_URL, the same setting chat uses for a separately hosted website.
 */
export const driveBase = () => (import.meta.env.VITE_SOCKET_URL as string | undefined)?.trim().replace(/\/+$/, '') ?? '';

/** An error answer from /api/drive. Status 0 means no answer at all. */
export class DriveError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export async function authHeader(): Promise<{ Authorization: string }> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new DriveError('Please sign in again.', 401);
  return { Authorization: `Bearer ${data.session.access_token}` };
}

export function toDriveError(status: number, text: string): DriveError {
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // A proxy's HTML error page, or the app shell when the API isn't running.
  }
  const message = typeof body?.error === 'string' ? body.error : "The drive server isn't available. Try again in a moment.";
  return new DriveError(message, status, body ?? {});
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const response = await fetch(`${driveBase()}/api/drive${path}`, init);
  const text = await response.text();
  if (!response.ok) throw toDriveError(response.status, text);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw toDriveError(502, text);
  }
}

/** JSON call to the Express drive API as the signed-in user. */
export async function driveFetch<T>(path: string, init: { method?: string; json?: unknown; body?: Blob; signal?: AbortSignal } = {}): Promise<T> {
  return request<T>(path, {
    method: init.method ?? 'GET',
    signal: init.signal,
    headers: { ...(await authHeader()), ...(init.body ? { 'Content-Type': 'application/octet-stream' } : init.json === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: init.body ?? (init.json === undefined ? undefined : JSON.stringify(init.json)),
  });
}

/** For the public share page: no login. */
export const publicFetch = <T>(path: string) => request<T>(path, {});

export interface Ticket {
  url: string;
  /** The type it will be shown as, or null when it can only be downloaded. */
  type: string | null;
}

export async function getTicket(fileId: string, kind: 'inline' | 'attachment'): Promise<Ticket> {
  const ticket = await driveFetch<Ticket>(`/files/${fileId}/ticket`, { method: 'POST', json: { kind } });
  return { ...ticket, url: `${driveBase()}${ticket.url}` };
}

export async function downloadFile(fileId: string) {
  const { url } = await getTicket(fileId, 'attachment');
  const link = document.createElement('a');
  link.href = url;
  link.download = '';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
