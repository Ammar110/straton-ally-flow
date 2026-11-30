import { describe, expect, it, vi } from 'vitest';
import { buildEntries, fileType, flattenFolders, folderPath, formatSize } from '@/features/drive/lib';
import type { DriveFile, DriveFolder } from '@/features/drive/types';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null } }) } } }));
const { createUploadManager, RETRY_DELAYS } = await import('@/features/drive/uploads');
const { DriveError } = await import('@/features/drive/server');
type Transport = NonNullable<Parameters<typeof createUploadManager>[0]>;

const folder = (id: string, parent_id: string | null, name = id) => ({ id, parent_id, name, created_at: '2026-01-01' }) as DriveFolder;
const file = (id: string, size_bytes: number, created_at: string) => ({ id, name: id, size_bytes, created_at }) as DriveFile;

describe('drive helpers', () => {
  it('formats sizes', () => {
    expect([0, 5, 1024, 1536, 200 * 1024 ** 2, 3 * 1024 ** 3].map(formatSize)).toEqual(['0 B', '5 B', '1.0 KB', '1.5 KB', '200 MB', '3.0 GB']);
  });
  it('recognises file types by extension, then MIME type', () => {
    expect(fileType('a.XLSX', null)).toBe('sheet');
    expect(fileType('noext', 'image/png')).toBe('image');
    expect(fileType('noext', null)).toBe('other');
  });
  it('builds paths and survives a cycle', () => {
    const list = [folder('a', null), folder('b', 'a'), folder('c', 'b')];
    expect(folderPath(list, 'c').map((f) => f.id)).toEqual(['a', 'b', 'c']);
    expect(folderPath(list, 'missing')).toEqual([]);
    expect(folderPath([folder('x', 'y'), folder('y', 'x')], 'x').map((f) => f.id)).toEqual(['y', 'x']);
  });
  it('offers every move target except the folder itself and its contents', () => {
    const list = [folder('b', null), folder('a', null), folder('b1', 'b'), folder('b2', 'b1'), folder('a10', 'a'), folder('a2', 'a')];
    expect(flattenFolders(list).map((r) => `${r.depth}${r.folder.id}`)).toEqual(['0a', '1a2', '1a10', '0b', '1b1', '2b2']);
    expect(flattenFolders(list, 'b').map((r) => r.folder.id)).toEqual(['a', 'a2', 'a10']);
  });
  it('sorts folders before files', () => {
    const files = [file('f2', 5, '2026-01-02'), file('f10', 9, '2026-01-01')];
    const ids = (key: 'name' | 'size' | 'date', desc: boolean) => buildEntries([folder('z', null)], files, undefined, { key, desc }).map((e) => e.id);
    expect(ids('name', false)).toEqual(['z', 'f2', 'f10']);
    expect(ids('size', true)).toEqual(['z', 'f10', 'f2']);
    expect(ids('date', false)).toEqual(['z', 'f10', 'f2']);
  });
});

describe('upload manager', () => {
  const CHUNK = 10;
  const setup = (over: Partial<Transport> = {}) => {
    const log: string[] = [];
    const server = new Map<string, { next: number; total: number; done: boolean }>();
    const transport: Transport = {
      start: async (task) => {
        const id = `s${server.size + 1}`;
        server.set(id, { next: 0, total: Math.ceil(task.size / CHUNK), done: false });
        log.push(`start ${task.name}`);
        return { id, chunkBytes: CHUNK, nextChunk: 0, totalChunks: server.get(id)!.total };
      },
      status: async (id) => {
        const s = server.get(id)!;
        log.push(`status ${id}`);
        return { id, chunkBytes: CHUNK, nextChunk: s.next, totalChunks: s.total, fileId: s.done ? 'f' : null };
      },
      put: async (id, n, chunk) => {
        log.push(`put ${id}:${n}:${chunk.size}`);
        server.get(id)!.next = n + 1;
        return { nextChunk: n + 1 };
      },
      complete: async (id) => {
        log.push(`complete ${id}`);
        server.get(id)!.done = true;
        return { fileId: 'f' };
      },
      wait: async () => void log.push('wait'),
      ...over,
    };
    const manager = createUploadManager(transport);
    return { manager, log, server, transport };
  };
  const target = { driveId: 'd', folderId: null };
  const make = (size: number, name = 'a.txt') => new File([new Uint8Array(size)], name);
  const settled = (m: ReturnType<typeof createUploadManager>) =>
    vi.waitFor(() => expect(m.getTasks().every((t) => t.state === 'done' || t.state === 'error')).toBe(true));

  it('sends every chunk, completes, and reports once', async () => {
    const { manager, log } = setup();
    const done = vi.fn();
    manager.onDone(done);
    manager.add([make(25)], target);
    await settled(manager);
    expect(log).toEqual(['start a.txt', 'put s1:0:10', 'put s1:1:10', 'put s1:2:5', 'complete s1']);
    expect(done).toHaveBeenCalledTimes(1);
    expect(manager.getTasks()[0]).toMatchObject({ state: 'done', sent: 25 });
  });

  it('resumes from where the server is after a lost connection', async () => {
    let fail = true;
    const t = setup();
    const put = t.transport.put;
    t.transport.put = async (...args) => {
      if (args[1] === 1 && fail) {
        fail = false;
        await put(...args); // it arrived, but the answer was lost
        throw new DriveError('lost', 0);
      }
      return put(...args);
    };
    t.manager.add([make(25)], target);
    await settled(t.manager);
    expect(t.log).toEqual(['start a.txt', 'put s1:0:10', 'put s1:1:10', 'wait', 'status s1', 'put s1:2:5', 'complete s1']);
  });

  it('starts over once when Telegram lost the parts', async () => {
    let fail = true;
    const t = setup();
    const complete = t.transport.complete;
    t.transport.complete = async (...args) => {
      if (fail) {
        fail = false;
        throw new DriveError('gone', 410);
      }
      return complete(...args);
    };
    t.manager.add([make(5)], target);
    await settled(t.manager);
    expect(t.log).toEqual(['start a.txt', 'put s1:0:5', 'start a.txt', 'put s2:0:5', 'complete s2']);
  });

  it('gives up on refusals at once and on outages after the retries', async () => {
    const refused = setup({ start: async () => { throw new DriveError('No access', 403); } });
    refused.manager.add([make(5)], target);
    await settled(refused.manager);
    expect(refused.manager.getTasks()[0]).toMatchObject({ state: 'error', error: 'No access' });
    expect(refused.log).toEqual([]);

    const down = setup({ start: async () => { throw new DriveError('down', 502); } });
    down.manager.add([make(5)], target);
    await settled(down.manager);
    expect(down.log).toHaveLength(RETRY_DELAYS.length);
  });

  it('does not retry when the drive is switched off', async () => {
    const off = setup({ start: async () => { throw new DriveError('off', 503, { enabled: false }); } });
    off.manager.add([make(5)], target);
    await settled(off.manager);
    expect(off.log).toEqual([]);
  });

  it('continues the same upload on manual retry', async () => {
    const t = setup();
    const put = t.transport.put;
    t.transport.put = async (...args) => {
      if (args[1] === 1) throw new DriveError('refused', 403);
      return put(...args);
    };
    t.manager.add([make(15)], target);
    await settled(t.manager);
    expect(t.manager.getTasks()[0].state).toBe('error');
    t.transport.put = put;
    t.manager.retry(t.manager.getTasks()[0].key);
    await settled(t.manager);
    expect(t.log).toEqual(['start a.txt', 'put s1:0:10', 'status s1', 'put s1:1:5', 'complete s1']);
  });

  it('runs two files at a time, and removing one frees its place', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const t = setup();
    const put = t.transport.put;
    t.transport.put = async (...args) => {
      await gate;
      if (args[4].aborted) throw new DOMException('x', 'AbortError');
      return put(...args);
    };
    t.manager.add([make(5, '1'), make(5, '2'), make(5, '3')], target);
    const states = () => t.manager.getTasks().map((x) => x.state);
    expect(states()).toEqual(['uploading', 'uploading', 'queued']);
    t.manager.remove(t.manager.getTasks()[0].key);
    expect(states()).toEqual(['uploading', 'uploading']);
    release();
    await settled(t.manager);
    expect(t.log.filter((l) => l.startsWith('complete'))).toHaveLength(2);
    expect(t.manager.getTasks().map((x) => x.name)).toEqual(['2', '3']);
  });

  it('stops everything on reset', async () => {
    const t = setup();
    const put = t.transport.put;
    t.transport.put = async (...args) => {
      await Promise.resolve();
      if (args[4].aborted) throw new DOMException('x', 'AbortError');
      return put(...args);
    };
    t.manager.add([make(50)], target);
    t.manager.reset();
    await new Promise((r) => setTimeout(r, 20));
    expect(t.manager.getTasks()).toEqual([]);
    expect(t.log.some((l) => l.startsWith('complete'))).toBe(false);
  });
});
