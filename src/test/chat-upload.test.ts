import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'test-token' } } }) } },
}));
const { uploadChatFile } = await import('@/features/chat/uploadChatFile');
const { httpTransport } = await import('@/features/drive/uploads');

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const CHUNK = 8 * 1024 * 1024;
const starts: { kind: string; scopeId: string; mimeType: string }[] = [];
const sent: number[] = [];

function fakeServer(size: number) {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url).endsWith('/uploads')) starts.push(JSON.parse(String(init!.body)));
    return new Response(JSON.stringify(
      String(url).endsWith('/complete') ? { fileId: ID } : { id: 'u', chunkBytes: CHUNK, nextChunk: 0, totalChunks: Math.ceil(size / CHUNK) },
    ));
  });
  vi.spyOn(httpTransport, 'put').mockImplementation(async (_id, n, chunk, onProgress) => {
    sent.push(chunk.size);
    onProgress(chunk.size / 2);
    return { nextChunk: n + 1 };
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  starts.length = sent.length = 0;
});

describe('chat attachments', () => {
  it.each([
    ['voice clip', 'audio/webm;codecs=opus', 5],
    ['short video clip', 'video/webm', 5],
    ['long video clip', 'video/webm;codecs=vp8,opus', 20 * 1024 * 1024],
    ['large document above 25 MB', 'application/pdf', 30 * 1024 * 1024],
    ['document', 'application/pdf', 5],
  ])('stores a %s in the drive storage, in chunks and with progress', async (_name, type, size) => {
    fakeServer(size);
    const progress = vi.fn();
    const path = await uploadChatFile('channel-1', new File([new Uint8Array(size)], 'clip.webm', { type }), progress);
    expect(path).toBe(`channel-1/drive/${ID}`);
    expect(starts).toMatchObject([{ kind: 'chat', scopeId: 'channel-1', mimeType: type }]);
    expect(sent).toHaveLength(Math.ceil(size / CHUNK));
    expect(sent.reduce((a, b) => a + b, 0)).toBe(size);
    expect(progress).toHaveBeenLastCalledWith(100);
    expect(progress.mock.calls.every(([p]) => p >= 0 && p <= 100)).toBe(true);
  });
});
