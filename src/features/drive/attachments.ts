import { useQuery } from '@tanstack/react-query';
import { DriveError, driveBase, driveFetch } from './server';
import { httpTransport, transferFile, type StartedUpload } from './uploads';

/**
 * Files uploaded anywhere in Flow outside the Drive pages. They are stored like
 * drive files but never listed in a drive: access follows the channel, project
 * or record they were added to.
 *
 * A saved path that ends in "/drive/<id>" is such a file. Any other path is an
 * older file that is still in Supabase Storage.
 */
export type AttachmentKind = 'chat' | 'task' | 'work_chat' | 'work_task' | 'avatar' | 'logo';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PATH = new RegExp(`/drive/(${UUID})$`);

export const attachmentPath = (scopeId: string, fileId: string) => `${scopeId}/drive/${fileId}`;
export const attachmentId = (path: string | null | undefined) => PATH.exec(path ?? '')?.[1] ?? null;
export const publicFileUrl = (fileId: string) => `${driveBase()}/api/drive/public/${fileId}`;

/** One chunk covers most attachments; a few quick retries cover a dropped connection. */
export async function uploadAttachment(
  file: File,
  place: { kind: AttachmentKind; scopeId: string },
  options: { onProgress?: (sent: number) => void; signal?: AbortSignal } = {},
): Promise<string> {
  if (file.size === 0) throw new DriveError(`${file.name} is empty.`, 400);
  const signal = options.signal ?? new AbortController().signal;
  return transferFile({
    file,
    signal,
    transport: httpTransport,
    start: () =>
      driveFetch<StartedUpload>('/uploads', {
        method: 'POST',
        signal,
        json: { ...place, name: cleanFileName(file.name), size: file.size, mimeType: file.type || null },
      }),
    onChange: (c) => c.sent !== undefined && options.onProgress?.(c.sent),
  });
}

/** Uploads several files in order and reports combined progress from 0 to 1. */
export async function uploadAttachments(
  files: File[],
  place: { kind: AttachmentKind; scopeId: string },
  onProgress?: (fraction: number) => void,
): Promise<{ file: File; id: string; path: string }[]> {
  const total = files.reduce((n, f) => n + f.size, 0);
  const done: { file: File; id: string; path: string }[] = [];
  let before = 0;
  for (const file of files) {
    const id = await uploadAttachment(file, place, { onProgress: (sent) => onProgress?.((before + sent) / total) });
    before += file.size;
    done.push({ file, id, path: attachmentPath(place.scopeId, id) });
  }
  return done;
}

/** Names the storage accepts: no slashes or control characters, at most 255 characters. */
export function cleanFileName(name: string) {
  // eslint-disable-next-line no-control-regex
  const n = name.replace(/[/\\\u0000-\u001f\u007f-\u009f]/g, '_').trim();
  if (!n || n === '.' || n === '..') return 'file';
  const chars = [...n];
  if (chars.length <= 255) return n;
  const dot = n.lastIndexOf('.');
  const ext = dot > 0 && n.length - dot <= 12 ? [...n.slice(dot)] : [];
  return [...chars.slice(0, 255 - ext.length), ...ext].join('');
}

export interface AttachmentLink {
  /** Opens in the browser when `type` is set, otherwise downloads. */
  url: string;
  download: string;
  /** What it is shown as; null when it can only be downloaded. */
  type: string | null;
}

// ------------------------------------------------------------------ links
// A page of messages asks for its links one by one; send them as one request.

type Waiting = { resolve: (link: AttachmentLink | null) => void; reject: (error: unknown) => void };
let queue = new Map<string, Waiting[]>();

async function flush() {
  const batch = queue;
  queue = new Map();
  const ids = [...batch.keys()];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    try {
      const { files } = await driveFetch<{ files: Record<string, AttachmentLink> }>('/attachments/tickets', { method: 'POST', json: { ids: part } });
      const base = driveBase();
      for (const id of part) {
        const f = files[id];
        const link = f ? { ...f, url: `${base}${f.url}`, download: `${base}${f.download}` } : null;
        batch.get(id)!.forEach((w) => w.resolve(link));
      }
    } catch (error) {
      for (const id of part) batch.get(id)!.forEach((w) => w.reject(error));
    }
  }
}

/** A link to one stored file, or null when it is gone or not yours to see. */
export function getAttachmentLink(fileId: string): Promise<AttachmentLink | null> {
  return new Promise((resolve, reject) => {
    if (queue.size === 0) setTimeout(() => void flush(), 10);
    queue.set(fileId, [...(queue.get(fileId) ?? []), { resolve, reject }]);
  });
}

export const attachmentLinkOptions = (path: string, legacy: (path: string) => Promise<AttachmentLink>) => ({
  queryKey: ['drive', 'attachment', path] as const,
  // Ask again soon when there was no link: the file may just have been posted.
  staleTime: (query: { state: { data?: AttachmentLink | null } }) => (query.state.data ? 50 * 60_000 : 10_000),
  queryFn: () => {
    const id = attachmentId(path);
    return id ? getAttachmentLink(id) : legacy(path);
  },
});

/** Link for a saved path, wherever the file is. `legacy` makes one for files still in Supabase Storage. */
export function useAttachmentLink(path: string, legacy: (path: string) => Promise<AttachmentLink>) {
  return useQuery(attachmentLinkOptions(path, legacy));
}
