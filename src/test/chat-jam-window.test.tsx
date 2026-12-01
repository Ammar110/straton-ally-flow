import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@/features/chat/types';

const query = vi.hoisted(() => ({
  data: { pages: [] as ChatMessage[][] },
  isLoading: false,
  isError: false,
  error: null,
  hasNextPage: false,
  isFetchingNextPage: false,
  fetchNextPage: vi.fn(),
}));

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/features/chat/api', () => ({ useChannelMessages: () => query }));
vi.mock('@/features/chat/receipts', () => ({
  messageReceipt: () => ({ delivery: undefined, views: undefined }),
  useChannelReaders: () => new Map(),
  useSeenMarker: () => {},
}));
vi.mock('@/features/chat/components/MessageItem', () => ({
  MessageItem: ({ message }: { message: ChatMessage }) => <p id={`m-${message.id}`}>{message.body}</p>,
}));

const { MessageList } = await import('@/features/chat/components/MessageList');
const { clampPosition } = await import('@/features/chat/useJamWindow');
const { expandJam, jamStore, leaveJam, setJamConnected, startJam } = await import('@/features/chat/jam-store');

const message = (id: string, body: string): ChatMessage => ({
  id,
  channel_id: 'c1',
  user_id: 'ann',
  author_kind: 'user',
  parent_id: null,
  body,
  mentions: [],
  metadata: {},
  reply_count: 0,
  last_reply_at: null,
  edited_at: null,
  deleted_at: null,
  created_at: `2026-12-02T12:0${id}:00.000Z`,
  reactions: [],
  message_attachments: [],
});

afterEach(() => {
  const current = jamStore.get();
  if (current) leaveJam(current.target);
  vi.restoreAllMocks();
});

describe('the Flow-wide Jam window', () => {
  it('keeps the active Jam while it is minimized and brought back', () => {
    const target = { channelId: 'c1', title: '#general' };
    expect(startJam(target)).toBe(true);
    setJamConnected(target, true);
    expandJam(false);
    expect(jamStore.get()).toEqual({ target, expanded: false, connected: true });
    expect(startJam(target)).toBe(true);
    expect(jamStore.get()).toEqual({ target, expanded: true, connected: true });
  });

  it('does not replace an active Jam unless the user confirms', () => {
    const first = { channelId: 'c1', title: '#general' };
    const second = { channelId: 'c2', title: '#sales' };
    startJam(first);
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    expect(startJam(second)).toBe(false);
    expect(jamStore.get()?.target).toBe(first);
  });

  it('keeps the minimized window inside the viewport', () => {
    expect(clampPosition({ left: -20, bottom: 900 }, { width: 300, height: 200 }, { width: 1000, height: 700 }))
      .toEqual({ left: 8, bottom: 492 });
  });
});

describe('opening a conversation', () => {
  beforeEach(() => {
    query.data = { pages: [[message('2', 'Newest'), message('1', 'Older')]] };
  });

  it('moves directly to the newest message instead of preserving the old scroll', () => {
    const props = {
      channelId: 'c1',
      channelTitle: '#general',
      intro: 'General discussion',
      byId: new Map(),
      people: [],
      canReact: true,
      oneToOne: false,
      isMember: true,
      lastReadAt: null,
      onOpenThread: vi.fn(),
    };
    const view = render(<MessageList {...props} openKey="c1:first" />);
    const log = screen.getByRole('log');
    Object.defineProperty(log, 'scrollTop', { value: -700, writable: true });
    fireEvent.scroll(log);
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeInTheDocument();

    act(() => view.rerender(<MessageList {...props} openKey="c1:second" />));
    expect(log.scrollTop).toBe(0);
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).not.toBeInTheDocument();
  });
});
