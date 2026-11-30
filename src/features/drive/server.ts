import { supabase } from '@/integrations/supabase/client';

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
  const response = await fetch(`/api/drive${path}`, init);
  const text = await response.text();
  if (!response.ok) throw toDriveError(response.status, text);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw toDriveError(502, text);
  }
}

/** JSON call to the Express drive API as the signed-in user. */
export async function driveFetch<T>(path: string, init: { method?: string; json?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  return request<T>(path, {
    method: init.method ?? 'GET',
    signal: init.signal,
    headers: { ...(await authHeader()), ...(init.json === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
  });
}

/** For the public share page: no login. */
export const publicFetch = <T>(path: string) => request<T>(path, {});

export interface Ticket {
  url: string;
  /** The type it will be shown as, or null when it can only be downloaded. */
  type: string | null;
}

export const getTicket = (fileId: string, kind: 'inline' | 'attachment') =>
  driveFetch<Ticket>(`/files/${fileId}/ticket`, { method: 'POST', json: { kind } });

export async function downloadFile(fileId: string) {
  const { url } = await getTicket(fileId, 'attachment');
  const link = document.createElement('a');
  link.href = url;
  link.download = '';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
