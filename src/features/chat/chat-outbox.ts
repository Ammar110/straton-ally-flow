import { useSyncExternalStore } from 'react';
import { uploadChatFile } from './uploadChatFile';

/**
 * Files start uploading the moment they are attached. A message with files
 * waits here, shown as "sending", until they are stored; messages written
 * after it are not held up. All of this lives outside the pages, so moving
 * around Flow does not stop an upload.
 */

export interface ChatUpload {
  id: string;
  channelId: string;
  file: File;
  /** 0 to 1. */
  progress: number;
  status: 'uploading' | 'done' | 'failed' | 'cancelled';
  path?: string;
  error?: string;
}

export interface OutgoingMessage {
  id: string;
  channelId: string;
  parentId: string | null;
  userId: string;
  body: string;
  mentions: string[];
  metadata?: Record<string, unknown>;
  uploads: ChatUpload[];
  createdAt: string;
  status: 'uploading' | 'sending' | 'failed';
  error?: string;
}

/** Stores the message and its files. Returns once it is in the conversation. */
export type Deliver = (message: OutgoingMessage, files: { upload: ChatUpload; path: string }[]) => Promise<unknown>;

interface Running {
  controller: AbortController;
  done: Promise<string>;
}

let version = 0;
const listeners = new Set<() => void>();
const running = new Map<string, Running>();
let outbox: OutgoingMessage[] = [];
const deliverers = new Map<string, Deliver>();

let notifyQueued = false;
function changed(now = false) {
  // Progress arrives many times a second: redraw at most once a frame.
  if (!now) {
    if (notifyQueued) return;
    notifyQueued = true;
    const flush = () => {
      notifyQueued = false;
      version += 1;
      listeners.forEach((l) => l());
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flush);
    else setTimeout(flush, 16);
    return;
  }
  version += 1;
  listeners.forEach((l) => l());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const message = (reason: unknown) =>
  reason instanceof Error && reason.message ? reason.message : 'The file could not be uploaded';

function run(upload: ChatUpload): Running {
  const controller = new AbortController();
  upload.status = 'uploading';
  upload.progress = 0;
  upload.error = undefined;
  const done = uploadChatFile(upload.channelId, upload.file, (percent) => {
    upload.progress = Math.min(1, percent / 100);
    changed();
  }, controller.signal).then(
    (path) => {
      upload.path = path;
      upload.status = 'done';
      upload.progress = 1;
      changed(true);
      return path;
    },
    (reason) => {
      if (upload.status !== 'cancelled') {
        upload.status = 'failed';
        upload.error = message(reason);
      }
      changed(true);
      throw reason;
    },
  );
  // Nobody may be waiting yet: a failure is shown, not thrown at the page.
  done.catch(() => {});
  const entry = { controller, done };
  running.set(upload.id, entry);
  return entry;
}

/** Starts uploading a file for a conversation. */
export function startUpload(channelId: string, file: File): ChatUpload {
  const upload: ChatUpload = { id: crypto.randomUUID(), channelId, file, progress: 0, status: 'uploading' };
  run(upload);
  changed(true);
  return upload;
}

export function cancelUpload(upload: ChatUpload) {
  if (upload.status === 'done' || upload.status === 'cancelled') return;
  upload.status = 'cancelled';
  running.get(upload.id)?.controller.abort();
  running.delete(upload.id);
  changed(true);
}

export function retryUpload(upload: ChatUpload) {
  if (upload.status !== 'failed') return;
  run(upload);
  changed(true);
}

function waitFor(upload: ChatUpload): Promise<string> {
  if (upload.status === 'done' && upload.path) return Promise.resolve(upload.path);
  if (upload.status === 'cancelled') return Promise.reject(new Error(`${upload.file.name} was removed`));
  return (running.get(upload.id) ?? run(upload)).done;
}

async function process(item: OutgoingMessage) {
  try {
    item.status = 'uploading';
    item.error = undefined;
    changed(true);
    const paths = await Promise.all(item.uploads.map(waitFor));
    if (!outbox.includes(item)) return; // removed meanwhile
    item.status = 'sending';
    changed(true);
    const deliver = deliverers.get(item.id);
    if (!deliver) throw new Error('Message not sent');
    await deliver(item, item.uploads.map((upload, index) => ({ upload, path: paths[index] })));
    outbox = outbox.filter((m) => m !== item);
    deliverers.delete(item.id);
    item.uploads.forEach((upload) => running.delete(upload.id));
    changed(true);
  } catch (reason) {
    if (!outbox.includes(item)) return;
    item.status = 'failed';
    item.error = item.uploads.find((u) => u.status === 'failed')?.error ?? message(reason);
    changed(true);
  }
}

/** Sends a message once its files are stored. */
export function queueMessage(input: Omit<OutgoingMessage, 'id' | 'createdAt' | 'status'>, deliver: Deliver): OutgoingMessage {
  const item: OutgoingMessage = { ...input, id: `outgoing-${crypto.randomUUID()}`, createdAt: new Date().toISOString(), status: 'uploading' };
  outbox = [...outbox, item];
  deliverers.set(item.id, deliver);
  void process(item);
  return item;
}

/** Tries a failed message again: failed files upload again, finished ones are kept. */
export function retryMessage(id: string) {
  const item = outbox.find((m) => m.id === id);
  if (!item || item.status !== 'failed') return;
  item.uploads.forEach((upload) => upload.status === 'failed' && retryUpload(upload));
  void process(item);
}

export function discardMessage(id: string) {
  const item = outbox.find((m) => m.id === id);
  if (!item) return;
  item.uploads.forEach(cancelUpload);
  outbox = outbox.filter((m) => m !== item);
  deliverers.delete(id);
  changed(true);
}

export const pendingCount = () => outbox.length;

/** The messages still on their way in one conversation (or thread). */
export function useOutbox(channelId: string, parentId: string | null): OutgoingMessage[] {
  useSyncExternalStore(subscribe, () => version, () => version);
  return outbox.filter((m) => m.channelId === channelId && m.parentId === parentId);
}

/** Redraws while an upload moves on. */
export function useUploads(uploads: ChatUpload[]) {
  useSyncExternalStore(subscribe, () => version, () => version);
  return uploads;
}

if (typeof window !== 'undefined') {
  // Closing the tab would lose what is still on its way.
  window.addEventListener('beforeunload', (event) => {
    if (outbox.length === 0) return;
    event.preventDefault();
    event.returnValue = '';
  });
}

/** For tests. */
export function resetOutbox() {
  outbox.forEach((m) => m.uploads.forEach(cancelUpload));
  outbox = [];
  running.clear();
  deliverers.clear();
  changed(true);
}
