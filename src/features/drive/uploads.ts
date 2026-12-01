import { useSyncExternalStore } from 'react';
import { DriveError, authHeader, driveBase, driveFetch, toDriveError } from './server';

export type UploadState = 'queued' | 'uploading' | 'retrying' | 'saving' | 'done' | 'error';

export interface UploadTask {
  key: string;
  driveId: string;
  folderId: string | null;
  name: string;
  size: number;
  sent: number;
  speed: number;
  state: UploadState;
  error: string | null;
}

export interface StartedUpload {
  id: string;
  chunkBytes: number;
  nextChunk: number;
  totalChunks: number;
  fileId?: string | null;
}

/** Everything that leaves the browser, so tests can replace it. */
export interface UploadTransport {
  start(task: UploadTask, file: File, signal: AbortSignal): Promise<StartedUpload>;
  status(id: string, signal: AbortSignal): Promise<StartedUpload>;
  put(id: string, n: number, chunk: Blob, onProgress: (bytes: number) => void, signal: AbortSignal): Promise<{ nextChunk: number }>;
  complete(id: string, signal: AbortSignal): Promise<{ fileId: string }>;
  wait(ms: number, signal: AbortSignal): Promise<void>;
}

const PARALLEL_FILES = 2;
export const RETRY_DELAYS = [1000, 2000, 4000, 8000, 15000, 30000];

const aborted = () => new DOMException('Cancelled', 'AbortError');

/** Worth trying again: no connection, busy, rate limited, or a server/Telegram hiccup. */
function isTemporary(error: unknown) {
  if (error instanceof DriveError) {
    if (error.body.enabled === false) return false; // the drive is switched off
    return error.status === 0 || error.status === 409 || error.status === 429 || error.status >= 500;
  }
  return error instanceof TypeError; // fetch() network failure
}

export const httpTransport: UploadTransport = {
  start: (task, file, signal) =>
    driveFetch('/uploads', {
      method: 'POST',
      signal,
      json: { driveId: task.driveId, folderId: task.folderId, name: task.name, size: task.size, mimeType: file.type || null },
    }),
  status: (id, signal) => driveFetch(`/uploads/${id}`, { signal }),
  complete: (id, signal) => driveFetch(`/uploads/${id}/complete`, { method: 'POST', signal }),
  // XMLHttpRequest because fetch() can't report upload progress.
  put: async (id, n, chunk, onProgress, signal) => {
    const headers = await authHeader();
    return new Promise((resolve, reject) => {
      if (signal.aborted) return reject(aborted());
      const xhr = new XMLHttpRequest();
      const onAbort = () => xhr.abort();
      const finish = () => signal.removeEventListener('abort', onAbort);
      xhr.open('PUT', `${driveBase()}/api/drive/uploads/${id}/parts/${n}`);
      xhr.setRequestHeader('Authorization', headers.Authorization);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.timeout = 10 * 60_000;
      xhr.upload.onprogress = (e) => onProgress(e.loaded);
      xhr.onload = () => {
        finish();
        if (xhr.status < 200 || xhr.status >= 300) return reject(toDriveError(xhr.status, xhr.responseText));
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(toDriveError(502, xhr.responseText));
        }
      };
      xhr.onerror = xhr.ontimeout = () => {
        finish();
        reject(new DriveError('The connection was lost.', 0));
      };
      xhr.onabort = () => {
        finish();
        reject(aborted());
      };
      signal.addEventListener('abort', onAbort);
      xhr.send(chunk);
    });
  },
  wait: (ms, signal) =>
    new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(aborted());
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    }),
};

type TransferChange = Partial<Pick<UploadTask, 'state' | 'sent' | 'speed' | 'error'>>;

interface TransferOptions {
  file: File;
  transport: Pick<UploadTransport, 'status' | 'put' | 'complete' | 'wait'>;
  signal: AbortSignal;
  /** Set to continue an earlier attempt. */
  uploadId?: string | null;
  onUploadId?: (id: string | null) => void;
  start: () => Promise<StartedUpload>;
  onChange?: (change: TransferChange) => void;
}

/** Uploads one file in chunks, surviving lost connections. Returns the stored file's id. */
export async function transferFile({ file, transport, signal, uploadId = null, onUploadId, start, onChange = () => {} }: TransferOptions) {
  let restarted = false;
  let attempt = 0;
  const setId = (id: string | null) => {
    uploadId = id;
    onUploadId?.(id);
  };
  for (;;) {
    try {
      const info = uploadId ? await transport.status(uploadId, signal) : await start();
      setId(info.id);
      let n = info.nextChunk;
      while (!info.fileId && n < info.totalChunks) {
        const offset = n * info.chunkBytes;
        const chunk = file.slice(offset, offset + info.chunkBytes);
        const startedAt = Date.now();
        let reported = 0;
        onChange({ state: 'uploading', sent: offset, error: null });
        const result = await transport.put(info.id, n, chunk, (bytes) => {
          const now = Date.now();
          if (now - reported < 200) return;
          reported = now;
          const loaded = Math.min(bytes, chunk.size);
          onChange({ sent: offset + loaded, speed: (loaded / Math.max(now - startedAt, 1)) * 1000 });
        }, signal);
        onChange({ sent: Math.min(offset + chunk.size, file.size) });
        if (result.nextChunk > n) attempt = 0; // real progress: start counting retries afresh
        n = result.nextChunk;
      }
      onChange({ state: 'saving', sent: file.size, speed: 0, error: null });
      return (await transport.complete(info.id, signal)).fileId;
    } catch (error) {
      if (signal.aborted) throw aborted();
      const lost = error instanceof DriveError && (error.status === 410 || (error.status === 404 && uploadId !== null));
      if (lost && !restarted) {
        restarted = true;
        setId(null);
        continue;
      }
      if (!isTemporary(error) || attempt >= RETRY_DELAYS.length) throw error;
      onChange({ state: 'retrying', speed: 0, error: error instanceof Error ? error.message : null });
      await transport.wait(RETRY_DELAYS[attempt], signal);
      attempt += 1;
    }
  }
}

interface Job {
  file: File;
  controller: AbortController;
  /** Kept after a failure so Retry continues instead of starting over. */
  uploadId: string | null;
}

/**
 * Upload queue that lives outside React, so uploads keep running while the
 * user moves between pages.
 */
export function createUploadManager(transport: UploadTransport = httpTransport) {
  let tasks: UploadTask[] = [];
  const jobs = new Map<string, Job>();
  const listeners = new Set<() => void>();
  const doneListeners = new Set<(task: UploadTask) => void>();
  let counter = 0;

  const emit = () => listeners.forEach((l) => l());
  const get = (key: string) => tasks.find((t) => t.key === key);
  const patch = (key: string, change: Partial<UploadTask>) => {
    tasks = tasks.map((t) => (t.key === key ? { ...t, ...change } : t));
    emit();
  };

  function transfer(key: string, job: Job, signal: AbortSignal) {
    return transferFile({
      file: job.file,
      transport,
      signal,
      uploadId: job.uploadId,
      onUploadId: (id) => {
        job.uploadId = id;
      },
      start: () => {
        const task = get(key);
        if (!task) throw aborted();
        return transport.start(task, job.file, signal);
      },
      onChange: (change) => patch(key, change),
    });
  }

  async function run(key: string, job: Job) {
    const { signal } = job.controller;
    try {
      await transfer(key, job, signal);
      if (signal.aborted) return;
      jobs.delete(key);
      patch(key, { state: 'done', sent: job.file.size, speed: 0, error: null });
      const task = get(key);
      if (task) doneListeners.forEach((l) => l(task));
    } catch (error) {
      if (signal.aborted) return;
      const unreadable = error instanceof DOMException && error.name === 'NotReadableError';
      patch(key, {
        state: 'error',
        speed: 0,
        error: unreadable ? 'The file changed or was moved on your computer.' : error instanceof Error ? error.message : 'Upload failed',
      });
    } finally {
      pump();
    }
  }

  function pump() {
    const active = tasks.filter((t) => t.state === 'uploading' || t.state === 'retrying' || t.state === 'saving').length;
    for (const task of tasks.filter((t) => t.state === 'queued').slice(0, Math.max(PARALLEL_FILES - active, 0))) {
      const job = jobs.get(task.key);
      if (!job) continue;
      patch(task.key, { state: 'uploading', error: null });
      void run(task.key, job);
    }
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getTasks: () => tasks,
    /** Called once per finished file. */
    onDone(listener: (task: UploadTask) => void) {
      doneListeners.add(listener);
      return () => {
        doneListeners.delete(listener);
      };
    },
    add(files: File[], target: { driveId: string; folderId: string | null }) {
      const added = files.map((file): UploadTask => {
        counter += 1;
        const key = `u${counter}`;
        jobs.set(key, { file, controller: new AbortController(), uploadId: null });
        return { key, ...target, name: file.name, size: file.size, sent: 0, speed: 0, state: 'queued', error: null };
      });
      tasks = [...tasks, ...added];
      emit();
      pump();
    },
    retry(key: string) {
      const job = jobs.get(key);
      if (!job || get(key)?.state !== 'error') return;
      patch(key, { state: 'queued', error: null });
      pump();
    },
    /** Stops and forgets one upload. */
    remove(key: string) {
      jobs.get(key)?.controller.abort();
      jobs.delete(key);
      tasks = tasks.filter((t) => t.key !== key);
      emit();
      pump();
    },
    clearFinished() {
      tasks = tasks.filter((t) => t.state !== 'done');
      emit();
    },
    /** On sign-out: nothing may continue under the next person's login. */
    reset() {
      jobs.forEach((job) => job.controller.abort());
      jobs.clear();
      tasks = [];
      emit();
    },
  };
}

export const uploads = createUploadManager();

export function useUploads() {
  return useSyncExternalStore(uploads.subscribe, uploads.getTasks);
}
