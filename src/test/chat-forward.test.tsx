import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ForwardMessageDialog } from '@/features/chat/components/MessageToolsDialogs';
import type { ChatMessage } from '@/features/chat/types';

const send = vi.fn().mockResolvedValue({ id: 'new-message' });
afterEach(() => vi.unstubAllGlobals());
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me', accessRole: 'employee' } }) }));
vi.mock('@/features/chat/api', () => ({
  useMyChannels: () => ({ data: [{ id: 'target', kind: 'public', name: 'general', posting_policy: 'everyone', dm_user_ids: null }] }),
  useDirectory: () => ({ byId: new Map([['author', { full_name: 'A teammate' }]]), people: [] }),
  useSendMessage: () => ({ mutateAsync: send, isPending: false }),
  useOpenDm: () => ({ mutateAsync: vi.fn(), isPending: false }),
  getChatFileLink: async () => ({ url: 'https://files.example/source', download: 'https://files.example/download', type: null }),
}));

describe('forwarding a chat message', () => {
  it('copies attachments into the target conversation with source attribution', async () => {
    send.mockClear();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, blob: async () => new Blob(['report'], { type: 'text/plain' }) });
    vi.stubGlobal('fetch', fetchMock);
    const message: ChatMessage = {
      id: 'original', channel_id: 'source', user_id: 'author', author_kind: 'user', parent_id: null,
      body: 'Please review', mentions: [], metadata: {}, reply_count: 0, last_reply_at: null,
      edited_at: null, deleted_at: null, created_at: '2026-12-01T10:00:00Z', reactions: [],
      message_attachments: [{ id: 'file', file_name: 'report.txt', mime_type: 'text/plain', size_bytes: 6, storage_path: 'source/file' }],
    };
    render(<ForwardMessageDialog message={message} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: /general/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Forward$/i }));
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    const input = send.mock.calls[0][0];
    expect(input.channelId).toBe('target');
    expect(input.body).toBe('Please review');
    expect(input.metadata.forwarded_from).toEqual({ author: 'A teammate', channel_id: 'source', message_id: 'original' });
    expect(input.files[0]).toBeInstanceOf(File);
    expect(input.files[0].name).toBe('report.txt');
    expect(fetchMock).toHaveBeenCalledWith('https://files.example/source');
  });
});
