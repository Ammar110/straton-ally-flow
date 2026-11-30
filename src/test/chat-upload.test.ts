import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadChatFile } from '@/features/chat/uploadChatFile';

const mocks = vi.hoisted(() => ({
  standardUpload: vi.fn().mockResolvedValue({ error: null }),
  getSession: vi.fn().mockResolvedValue({ data: { session: { access_token: 'test-token' } }, error: null }),
  tusOptions: [] as Array<{ endpoint: string; chunkSize: number; onProgress: (done: number, total: number) => void; onSuccess: () => void }>,
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    storage: { from: () => ({ upload: mocks.standardUpload }) },
    auth: { getSession: mocks.getSession },
  },
}));
vi.mock('tus-js-client', () => ({
  Upload: class {
    constructor(_file: File, options: (typeof mocks.tusOptions)[number]) { mocks.tusOptions.push(options); }
    start() {
      const options = mocks.tusOptions.at(-1)!;
      options.onProgress(3, 6);
      options.onSuccess();
    }
  },
}));

afterEach(() => {
  mocks.standardUpload.mockClear();
  mocks.getSession.mockClear();
  mocks.tusOptions.length = 0;
  vi.unstubAllEnvs();
});

describe('chat attachments', () => {
  it('uploads small audio directly and sends video through the chunked endpoint', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'test-key');
    const progress = vi.fn();
    await uploadChatFile('channel/me/small.webm', new File(['voice'], 'small.webm', { type: 'audio/webm' }), progress);
    expect(mocks.standardUpload).toHaveBeenCalledOnce();
    expect(progress).toHaveBeenLastCalledWith(100);

    await uploadChatFile('channel/me/tiny.webm', new File(['video'], 'tiny.webm', { type: 'video/webm' }), progress);
    expect(mocks.standardUpload).toHaveBeenCalledOnce();
    expect(mocks.tusOptions).toHaveLength(1);

    const video = new File([new Uint8Array(6 * 1024 * 1024 + 1)], 'clip.webm', { type: 'video/webm' });
    await uploadChatFile('channel/me/clip.webm', video, progress);
    expect(mocks.standardUpload).toHaveBeenCalledOnce();
    expect(mocks.tusOptions).toHaveLength(2);
    expect(mocks.tusOptions[1].endpoint).toBe('https://example.storage.supabase.co/storage/v1/upload/resumable');
    expect(mocks.tusOptions[1].chunkSize).toBe(6 * 1024 * 1024);
    expect(progress).toHaveBeenLastCalledWith(50);
  });
});
