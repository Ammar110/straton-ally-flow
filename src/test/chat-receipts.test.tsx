import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mergeReceipt, messageReceipt, toMicros, toReaders, useSeenMarker, type Reader } from '@/features/chat/receipts';
import { useDeliveryReceipts } from '@/features/chat/useDeliveryReceipts';
import { DeliveryTicks, ViewCount } from '@/features/chat/components/MessageReceipts';
import type { ChatMessage, DirectoryPerson } from '@/features/chat/types';

const server = vi.hoisted(() => ({
  rpc: vi.fn(),
  onInsert: undefined as undefined | ((payload: { new: Record<string, unknown> }) => void),
  onStatus: undefined as undefined | ((status: string) => void),
}));

vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/integrations/supabase/client', () => {
  const channel = {
    on: (_event: string, _filter: unknown, handler: typeof server.onInsert) => { server.onInsert = handler; return channel; },
    subscribe: (handler: typeof server.onStatus) => { server.onStatus = handler; return channel; },
  };
  return {
    supabase: {
      rpc: server.rpc,
      channel: () => channel,
      removeChannel: vi.fn(),
      from: () => ({ select: () => ({ neq: async () => ({ data: [{ id: 'general' }], error: null }) }) }),
    },
  };
});

const at = (second: number) => `2026-12-02T10:00:${String(second).padStart(2, '0')}+00:00`;
const message = (patch: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm1', channel_id: 'dm', user_id: 'me', author_kind: 'user', parent_id: null, body: 'hi', mentions: [], metadata: {},
  reply_count: 0, last_reply_at: null, edited_at: null, deleted_at: null, created_at: at(10), reactions: [], message_attachments: [], ...patch,
});
const reader = (userId: string, from: number, delivered: number, seen: number): Reader =>
  toReaders([{ user_id: userId, tracked_from: at(from), delivered_through: at(delivered), seen_through: at(seen) }])[0];
const people = new Map<string, DirectoryPerson>(['ann', 'ben'].map((id) => [id, {
  user_id: id, full_name: id === 'ann' ? 'Ann Lee' : 'Ben Roy', avatar_url: null, designation: null, email: '', status: 'active',
}]));

describe('receipt rules', () => {
  it('goes from sent to delivered to seen in a one-to-one chat', () => {
    const state = (delivered: number, seen: number) => messageReceipt(message(), [reader('me', 0, 20, 20), reader('ann', 0, delivered, seen)], true, 'me').delivery;
    expect(state(5, 5)).toBe('sent');
    expect(state(10, 5)).toBe('delivered');
    expect(state(10, 10)).toBe('seen');
    expect(messageReceipt(message({ pending: true }), [], true, 'me').delivery).toBe('pending');
  });

  it('shows nothing it cannot know: other people\'s DMs, deleted, system, or older than tracking', () => {
    const readers = [reader('ann', 0, 20, 20)];
    expect(messageReceipt(message({ user_id: 'ann' }), readers, true, 'me')).toEqual({});
    expect(messageReceipt(message({ deleted_at: at(11) }), readers, true, 'me')).toEqual({});
    expect(messageReceipt(message({ author_kind: 'system' }), readers, true, 'me')).toEqual({});
    expect(messageReceipt(message(), [reader('ann', 10, 10, 10)], true, 'me')).toEqual({});
    expect(messageReceipt(message(), [], true, 'me')).toEqual({});
  });

  it('counts viewers in groups without the author or people who joined later', () => {
    const readers = [reader('me', 0, 20, 20), reader('ann', 0, 0, 10), reader('ben', 0, 0, 9), reader('late', 15, 15, 20)];
    expect(messageReceipt(message(), readers, false, 'me')).toEqual({ views: 1 });
    expect(messageReceipt(message({ user_id: 'ann' }), readers, false, 'me')).toEqual({ views: 1 });
    expect(messageReceipt(message(), [reader('late', 15, 15, 20)], false, 'me')).toEqual({});
  });

  it('compares timestamps to the microsecond in every format the server uses', () => {
    expect(toMicros('2026-12-02T10:00:00.1234+00:00')).toBeLessThan(toMicros('2026-12-02T10:00:00.123401+00:00'));
    expect(toMicros('2026-12-02T10:00:00.5Z')).toBe(toMicros('2026-12-02 15:00:00.500000+05'));
    expect(toMicros('2026-12-02T10:00:00+00:00')).toBe(toMicros('2026-12-02T10:00:00.000000Z'));
    const exact = '2026-12-02T10:00:10.000007+00:00';
    const readers = toReaders([{ user_id: 'ann', tracked_from: at(0), delivered_through: exact, seen_through: exact }]);
    expect(messageReceipt(message({ created_at: exact }), readers, true, 'me').delivery).toBe('seen');
    expect(messageReceipt(message({ created_at: '2026-12-02T10:00:10.000008+00:00' }), readers, true, 'me').delivery).toBe('sent');
  });

  it('never moves a watermark backwards when events arrive late', () => {
    const row = (delivered: number, seen: number) => ({ user_id: 'ann', tracked_from: at(0), delivered_through: at(delivered), seen_through: at(seen) });
    expect(mergeReceipt([row(10, 10)], row(12, 8))).toEqual([row(12, 10)]);
    expect(mergeReceipt(undefined, row(1, 1))).toEqual([row(1, 1)]);
  });

  it('takes seen from the thread, not from the conversation', () => {
    const members = [{ user_id: 'ann', tracked_from: at(0), delivered_through: at(20), seen_through: at(20) }];
    const reply = message({ parent_id: 'root' });
    expect(messageReceipt(reply, toReaders(members, []), true, 'me').delivery).toBe('delivered');
    expect(messageReceipt(reply, toReaders(members, [{ user_id: 'ann', seen_through: at(10) }]), true, 'me').delivery).toBe('seen');
  });
});

describe('recording delivery', () => {
  function Probe() {
    useDeliveryReceipts();
    return null;
  }
  beforeEach(() => {
    server.rpc.mockReset();
    server.rpc.mockImplementation(async (name: string) => ({ data: name === 'get_undelivered_chat_messages' ? [{ message_id: 'missed' }] : null, error: null }));
  });
  afterEach(() => vi.useRealTimers());
  const delivered = () => server.rpc.mock.calls.filter(([name]) => name === 'mark_chat_delivered').map(([, args]) => args._message_ids);

  it('acknowledges what arrived while offline on every connect, then each incoming DM', async () => {
    render(<Probe />);
    expect(delivered()).toEqual([]);
    await act(async () => server.onStatus?.('SUBSCRIBED'));
    await waitFor(() => expect(delivered()).toEqual([['missed']]));

    vi.useFakeTimers();
    server.onInsert?.({ new: { id: 'a', channel_id: 'dm', user_id: 'ann' } });
    server.onInsert?.({ new: { id: 'b', channel_id: 'dm', user_id: 'ann' } });
    server.onInsert?.({ new: { id: 'mine', channel_id: 'dm', user_id: 'me' } });
    server.onInsert?.({ new: { id: 'c', channel_id: 'general', user_id: 'ann' } });
    await act(async () => vi.advanceTimersByTimeAsync(400));
    expect(delivered()).toEqual([['missed'], ['a', 'b']]);
  });
});

describe('recording seen', () => {
  let intersect: (visible: boolean) => void;
  beforeEach(() => {
    vi.useFakeTimers();
    server.rpc.mockReset();
    server.rpc.mockResolvedValue({ data: null, error: null });
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { intersect = (visible) => callback([{ isIntersecting: visible }]); }
      observe() {}
      disconnect() {}
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  function Probe({ messages, enabled = true }: { messages: ChatMessage[]; enabled?: boolean }) {
    const endRef = useRef<HTMLDivElement>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    useSeenMarker({ messages, endRef, rootRef, meId: 'me', enabled });
    return <div ref={rootRef}><div ref={endRef} /></div>;
  }
  const incoming = message({ id: 'in', user_id: 'ann' });
  const seen = () => server.rpc.mock.calls.filter(([name]) => name === 'mark_chat_seen').map(([, args]) => args._message_id);
  const settle = () => act(async () => vi.advanceTimersByTimeAsync(600));

  it('records the newest message from someone else once the end of the list is on screen', async () => {
    const { rerender } = render(<Probe messages={[incoming, message({ id: 'own' })]} />);
    await settle();
    expect(seen()).toEqual([]);
    intersect(true);
    await settle();
    expect(seen()).toEqual(['in']);
    rerender(<Probe messages={[incoming, message({ id: 'own' }), message({ id: 'in2', user_id: 'ann' })]} />);
    await settle();
    expect(seen()).toEqual(['in', 'in2']);
  });

  it('does not count while scrolled up, unfocused, or not a member', async () => {
    const { rerender } = render(<Probe messages={[incoming]} />);
    intersect(false);
    await settle();
    expect(seen()).toEqual([]);
    vi.mocked(document.hasFocus).mockReturnValue(false);
    intersect(true);
    await settle();
    expect(seen()).toEqual([]);
    rerender(<Probe messages={[incoming]} enabled={false} />);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    fireEvent.focus(window);
    await settle();
    expect(seen()).toEqual([]);
    rerender(<Probe messages={[incoming]} />);
    fireEvent.focus(window);
    await settle();
    expect(seen()).toEqual(['in']);
  });

  it('tries again after a failed call', async () => {
    server.rpc.mockResolvedValueOnce({ data: null, error: { code: '500', message: 'offline' } });
    render(<Probe messages={[incoming]} />);
    intersect(true);
    await settle();
    fireEvent.focus(window);
    await settle();
    expect(seen()).toEqual(['in', 'in']);
  });
});

describe('receipt indicators', () => {
  beforeEach(() => {
    server.rpc.mockReset();
    server.rpc.mockResolvedValue({ data: [{ user_id: 'ann', seen_at: at(12) }, { user_id: 'me', seen_at: at(14) }], error: null });
  });
  const show = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

  it('names each delivery state for screen readers', () => {
    const { rerender } = show(<DeliveryTicks messageId="m1" state="pending" />);
    expect(screen.getByRole('img', { name: 'Sending' })).toBeInTheDocument();
    for (const [state, name] of [['sent', 'Sent'], ['delivered', 'Delivered'], ['seen', 'Seen']] as const) {
      rerender(<QueryClientProvider client={new QueryClient()}><DeliveryTicks messageId="m1" state={state} /></QueryClientProvider>);
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
  });

  it('loads who saw it and when only after the list is opened by click, tap or Enter', async () => {
    show(<ViewCount messageId="m1" views={2} byId={people} meId="me" />);
    const button = screen.getByRole('button', { name: 'Seen by 2 people' });
    expect(server.rpc).not.toHaveBeenCalled();
    fireEvent.click(button); // keyboard Enter/Space and taps arrive as clicks on a button
    expect(await screen.findByText('Ann Lee')).toBeInTheDocument();
    expect(screen.getByText('You')).toBeInTheDocument();
    expect(document.querySelector(`time[datetime="${at(12)}"]`)).toHaveTextContent(/\d{1,2}:\d{2} [AP]M/);
    expect(server.rpc).toHaveBeenCalledExactlyOnceWith('get_chat_message_viewers', { _message_id: 'm1' });
  });

  it('opens on mouse hover', async () => {
    show(<ViewCount messageId="m1" views={2} byId={people} meId="me" />);
    const button = screen.getByRole('button', { name: 'Seen by 2 people' });
    const enter = new Event('pointerover', { bubbles: true });
    Object.defineProperty(enter, 'pointerType', { value: 'mouse' });
    fireEvent(button, enter);
    expect(await screen.findByText('Ann Lee')).toBeInTheDocument();
  });

  it('shows zero views without asking the server', () => {
    show(<ViewCount messageId="m1" views={0} byId={people} meId="me" />);
    fireEvent.click(screen.getByRole('button', { name: 'Not seen yet' }));
    expect(server.rpc).not.toHaveBeenCalled();
  });
});
