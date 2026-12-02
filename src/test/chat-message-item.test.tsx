import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { ChatMessage } from '@/features/chat/types';

const mocks = vi.hoisted(() => ({ react: vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me' }, session: null }) }));
vi.mock('@/features/projects/api', () => ({ useCreateTask: () => ({}) }));
vi.mock('@/features/chat/message-tools', () => ({
  useMessageActions: () => ({ data: undefined }), useToggleMessageAction: () => ({}), useSetMessageReminder: () => ({}), markMessageUnread: vi.fn(),
}));
vi.mock('@/features/chat/components/MessageToolsDialogs', () => ({ ForwardMessageDialog: () => null, PinnedMessagesDialog: () => null }));
vi.mock('@/features/chat/api', () => ({
  chatKeys: { channels: () => ['c'] },
  useDeleteMessage: () => ({}), useEditMessage: () => ({}), useToggleReaction: () => ({ mutate: mocks.react }),
  useSetMessageLabels: () => ({ mutate: vi.fn() }),
  useOpenDm: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useFileLink: (path: string) => ({ data: { url: `https://files.example/${path}`, download: `https://files.example/${path}?download`, type: null }, isLoading: false, isSuccess: true, isError: false, error: null }),
}));
vi.mock('@/features/chat/components/Composer', () => ({ Composer: () => null }));

const { MessageItem } = await import('@/features/chat/components/MessageItem');
const { previewKind } = await import('@/features/chat/components/ChatFilePreview');

const file = (id: string, file_name: string, mime_type: string | null) => ({ id, file_name, mime_type, size_bytes: 2048, storage_path: id });
const message = (files: ReturnType<typeof file>[] = []): ChatMessage => ({
  id: 'm1', channel_id: 'c1', user_id: 'ann', author_kind: 'user', parent_id: null, body: 'Hello', mentions: [], metadata: {}, reply_count: 0,
  last_reply_at: null, edited_at: null, deleted_at: null, created_at: '2026-12-02T10:00:00Z', reactions: [], message_attachments: files,
});
const show = (files?: ReturnType<typeof file>[], onReply?: (value: ChatMessage) => void, onOpenThread = vi.fn(), quoted?: ChatMessage) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <MemoryRouter>
          <MessageItem message={quoted ?? message(files)} compact={false} people={[]} canReact onReply={onReply} onOpenThread={onOpenThread}
            byId={new Map([['ann', { user_id: 'ann', full_name: 'Ann Example', avatar_url: null, designation: null, email: '', status: 'active' as const }]])} />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
const toolbar = () => screen.getByRole('button', { name: 'Add reaction', hidden: true }).parentElement!;

beforeEach(() => mocks.react.mockReset());

describe('replying in the conversation', () => {
  it('keeps Reply and Reply in thread as separate actions', () => {
    const reply = vi.fn();
    const thread = vi.fn();
    show(undefined, reply, thread);
    fireEvent.click(screen.getByRole('button', { name: 'Reply', hidden: true }));
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }));
    expect(thread).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reply in thread', hidden: true }));
    expect(thread).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }));
  });
  it('shows a quoted message with a link to its source', () => {
    const quoted = { ...message(), id: 'm2', body: 'My answer', metadata: { reply_to: { id: 'm1', author: 'Ann Example', body: 'Hello' } } };
    show(undefined, undefined, vi.fn(), quoted);
    expect(screen.getByRole('link', { name: /Ann Example Hello/ })).toHaveAttribute('href', '/chat/c1#m-m1');
  });
});

describe('reacting', () => {
  it('keeps the toolbar while the choices are open, so they stay in place', async () => {
    show();
    expect(toolbar().className).toContain('sm:hidden');
    fireEvent.click(screen.getByRole('button', { name: 'Add reaction' }));
    const choice = await screen.findByRole('button', { name: 'React with 👍' });
    expect(toolbar().className).not.toContain('hidden'); // also when the pointer is over the choices
    fireEvent.click(choice);
    expect(mocks.react).toHaveBeenCalledWith(expect.objectContaining({ emoji: '👍', active: false }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'React with 👍' })).not.toBeInTheDocument());
    expect(toolbar().className).toContain('sm:hidden');
  });
  it('keeps it for the menu as well', async () => {
    show();
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions' }), { key: 'Enter' });
    await screen.findByRole('menu');
    expect(toolbar().className).not.toContain('hidden');
  });
});

describe('previewing files of a message', () => {
  const files = [file('a', 'shot.png', 'image/png'), file('b', 'report.zip', 'application/zip'), file('c', 'other.jpg', 'image/jpeg')];
  it('opens over the conversation, without a new tab, and steps through the files', async () => {
    show(files);
    expect(document.querySelector('a[target="_blank"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Preview shot.png' }));
    expect(await screen.findByRole('dialog', { name: 'shot.png' })).toBeInTheDocument();
    expect(screen.getByText(/Ann Example, .* · 2(\.0)? KB · 1 of 3/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next file' }));
    expect(screen.getByRole('dialog', { name: 'report.zip' })).toBeInTheDocument();
    expect(screen.getByText('This file type has no preview. Download it to open it.')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' });
    expect(screen.getByRole('dialog', { name: 'other.jpg' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'ArrowRight' });
    expect(screen.getByRole('dialog', { name: 'shot.png' })).toBeInTheDocument(); // round again
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
  it('zooms images', async () => {
    show(files);
    fireEvent.click(screen.getByRole('button', { name: 'Preview other.jpg' }));
    expect(await screen.findByText('100%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(screen.getByText('150%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next file' }));
    expect(screen.getByText('100%')).toBeInTheDocument(); // every file starts fitted
    fireEvent.error(screen.getAllByAltText('shot.png').at(-1)!);
    expect(screen.getByRole('alert')).toHaveTextContent('could not be loaded');
  });
  it('knows what it can show', () => {
    const kind = (name: string, mime: string | null) => previewKind(file('x', name, mime));
    expect([kind('a.png', 'image/png'), kind('A.JPG', null), kind('a.pdf', null), kind('a.docx', null), kind('a.mp4', 'video/mp4'), kind('a.csv', null), kind('a.xlsx', null)])
      .toEqual(['image', 'image', 'pdf', 'docx', 'video', 'sheet', 'sheet']);
    expect([kind('a.svg', 'image/svg+xml'), kind('a.svg', null)]).toEqual(['other', 'other']);
  });
});
