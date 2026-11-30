import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 't' } } }) } },
}));
const { attachmentId, attachmentPath, cleanFileName, getAttachmentLink, uploadAttachment, uploadAttachments } = await import('@/features/drive/attachments');
const { httpTransport } = await import('@/features/drive/uploads');

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
afterEach(() => vi.restoreAllMocks());

const answer = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('attachment paths', () => {
  it('tells new files from older ones', () => {
    expect(attachmentId(attachmentPath('scope', ID))).toBe(ID);
    for (const old of ['c/uuid/report.pdf', `c/${ID}/drive`, `c/drive/${ID}/x.pdf`, '', null, undefined]) expect(attachmentId(old)).toBeNull();
  });
  it('makes names the storage accepts', () => {
    expect(cleanFileName('a/b\\c\u0000.pdf')).toBe('a_b_c_.pdf');
    expect([cleanFileName('  '), cleanFileName('..')]).toEqual(['file', 'file']);
    const long = cleanFileName(`${'x'.repeat(300)}.docx`);
    expect([long.length, long.endsWith('.docx')]).toEqual([255, true]);
  });
});

describe('uploadAttachment', () => {
  it('sends the place it belongs to and never touches Supabase Storage', async () => {
    const calls: [string, unknown][] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      calls.push([String(url), init?.body ? JSON.parse(String(init.body)) : null]);
      return String(url).endsWith('/complete') ? answer({ fileId: ID }) : answer({ id: 'u1', chunkBytes: 4, nextChunk: 0, totalChunks: 2 }, 201);
    });
    const put = vi.spyOn(httpTransport, 'put').mockImplementation(async (_id, n) => ({ nextChunk: n + 1 }));
    const progress: number[] = [];
    const id = await uploadAttachment(new File(['123456'], 'a/b.txt', { type: 'text/plain' }), { kind: 'chat', scopeId: 's' }, { onProgress: (n) => progress.push(n) });
    expect(id).toBe(ID);
    expect(calls).toEqual([
      ['/api/drive/uploads', { kind: 'chat', scopeId: 's', name: 'a_b.txt', size: 6, mimeType: 'text/plain' }],
      ['/api/drive/uploads/u1/complete', null],
    ]);
    expect(put.mock.calls.map((c) => [c[0], c[1], c[2].size])).toEqual([['u1', 0, 4], ['u1', 1, 2]]);
    expect(progress.at(-1)).toBe(6);
  });
  it('refuses empty files', async () => {
    await expect(uploadAttachment(new File([], 'x.txt'), { kind: 'chat', scopeId: 's' })).rejects.toThrow('x.txt is empty');
  });
  it('stops at the first file that fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => answer({ error: "You can't attach files here" }, 403));
    await expect(uploadAttachments([new File(['1'], 'a'), new File(['2'], 'b')], { kind: 'task', scopeId: 's' })).rejects.toThrow("can't attach");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('attachment links', () => {
  it('asks for a whole page of links in one request', async () => {
    const link = { url: '/i', download: '/d', type: 'image/png' };
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => answer({ files: { [ID]: link } }));
    const other = 'aaaaaaaa-d9cb-469f-a165-70867728950e';
    expect(await Promise.all([getAttachmentLink(ID), getAttachmentLink(ID), getAttachmentLink(other)])).toEqual([link, link, null]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('reports a failed request to everyone waiting', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => answer({ error: 'down' }, 502));
    const results = await Promise.allSettled([getAttachmentLink(ID), getAttachmentLink(ID)]);
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
  });
});
