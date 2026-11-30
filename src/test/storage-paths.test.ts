import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const rows: Record<string, unknown[]> = {};
const inserted: unknown[] = [];
const signed: string[] = [];
vi.mock('@/integrations/supabase/client', () => {
  const table = (name: string) => {
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'order', 'single', 'in']) chain[m] = () => chain;
    chain.insert = (v: unknown) => {
      inserted.push(v);
      rows[name] = [v];
      return chain;
    };
    chain.then = (resolve: (r: unknown) => void) => resolve({ data: rows[name]?.length === 1 && inserted.length ? rows[name][0] : rows[name], error: null });
    return chain;
  };
  return {
    supabase: {
      auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }), getUser: async () => ({ data: { user: { id: 'user-1' } } }) },
      from: table,
      rpc: async (name: string) => ({ data: rows[name] ?? [], error: null }),
      storage: {
        from: (bucket: string) => ({
          createSignedUrl: async (path: string) => {
            signed.push(`${bucket}/${path}`);
            return { data: { signedUrl: `https://old/${path}` }, error: null };
          },
        }),
      },
    },
  };
});
const { httpTransport } = await import('@/features/drive/uploads');
const work = await import('@/lib/work');
const flowpay = await import('@/lib/flowpay');

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const link = { url: '/api/drive/content/i', download: '/api/drive/content/d', type: 'image/png' };
const starts: Record<string, unknown>[] = [];
function fakeServer() {
  vi.spyOn(httpTransport, 'put').mockImplementation(async (_id, n) => ({ nextChunk: n + 1 }));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.endsWith('/uploads')) starts.push(JSON.parse(String(init!.body)));
    const body = path.endsWith('/complete') ? { fileId: ID } : path.endsWith('/tickets') ? { files: { [ID]: link } } : { id: 'u', chunkBytes: 8, nextChunk: 0, totalChunks: 1 };
    return new Response(JSON.stringify(body));
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  starts.length = inserted.length = signed.length = 0;
  for (const k of Object.keys(rows)) delete rows[k];
});

describe('old work module', () => {
  it('stores chat files in the drive storage', async () => {
    fakeServer();
    expect(await work.uploadChatAttachment('room-1', new File(['x'], 'a.txt', { type: 'text/plain' }))).toEqual({
      name: 'a.txt', type: 'text/plain', size: 1, path: `room-1/drive/${ID}`,
    });
    expect(starts).toMatchObject([{ kind: 'work_chat', scopeId: 'room-1', name: 'a.txt' }]);
  });
  it('stores task files in the drive storage', async () => {
    fakeServer();
    const attachment = await work.uploadTaskAttachment('task-1', 'user-1', new File(['x'], 'a.txt'));
    expect(starts).toMatchObject([{ kind: 'work_task', scopeId: 'task-1' }]);
    expect(inserted).toMatchObject([{ task_id: 'task-1', path: `task-1/drive/${ID}` }]);
    expect(attachment).toMatchObject({ url: link.url, download_url: link.download });
    expect(signed).toEqual([]);
  });
  it('still opens files that are in Supabase Storage', async () => {
    fakeServer();
    rows.get_work_chat_messages = [{ id: 'm', attachments: [{ name: 'old.pdf', path: 'room-1/old.pdf' }, { name: 'new.pdf', path: `room-1/drive/${ID}` }] }];
    const [message] = await work.fetchChatMessages('room-1');
    expect(message.attachments.map((a) => a.url)).toEqual(['https://old/room-1/old.pdf', link.url]);
    expect(signed).toEqual(['work-chat-attachments/room-1/old.pdf', 'work-chat-attachments/room-1/old.pdf']);
  });
});

describe('FlowPay logo', () => {
  it('is stored in the drive storage and has an absolute address', async () => {
    fakeServer();
    expect(await flowpay.uploadFlowPayCompanyLogo(new File(['x'], 'l.png', { type: 'image/png' }), 'Acme')).toBe(`${window.location.origin}/api/drive/public/${ID}`);
    expect(starts).toMatchObject([{ kind: 'logo', scopeId: 'user-1', name: 'Acme logo.png', mimeType: 'image/png' }]);
  });
  it('refuses anything but images', async () => {
    await expect(flowpay.uploadFlowPayCompanyLogo(new File(['x'], 'l.pdf', { type: 'application/pdf' }), 'Acme')).rejects.toThrow('image');
  });
});

// Guards the rule itself: a new feature must not start filling Supabase Storage again.
it('nothing in the app uploads to Supabase Storage', () => {
  const offenders: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'graphify-out' && entry.name !== 'test') visit(path);
      } else if (/\.tsx?$/.test(entry.name) && /\.(upload|uploadToSignedUrl|createSignedUploadUrl)\(/.test(readFileSync(path, 'utf8'))) {
        offenders.push(path);
      }
    }
  };
  visit(join(process.cwd(), 'src'));
  expect(offenders).toEqual([]);
});
