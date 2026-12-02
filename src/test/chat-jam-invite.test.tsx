import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ stop: vi.fn(), ring: vi.fn(), chime: vi.fn(), read: vi.fn(), status: vi.fn(), toast: vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me' }, session: { access_token: 't' } }) }));
vi.mock('@/features/chat/ringtone', () => ({ startRinging: () => (mocks.ring(), mocks.stop), chime: mocks.chime }));
vi.mock('@/features/chat/api', () => ({ useDirectory: () => ({ byId: new Map([['ann', { user_id: 'ann', full_name: 'Ann Example', status: 'active' }]]) }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => ({ update: (v: unknown) => ({ eq: async (_c: string, id: string) => mocks.read(id, v) }) }) } }));
vi.mock('@/features/chat/jam-api', () => ({
  jamRequest: (...a: unknown[]) => mocks.status(...a),
  JamRequestError: class extends Error { constructor(m: string, readonly status: number) { super(m); } },
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));

const { announceInvite, enterJam, invitedRoom, jamHref, readInvite } = await import('@/features/chat/jam-invite');
const { IncomingJam } = await import('@/features/chat/components/IncomingJam');
const { JamRequestError } = await import('@/features/chat/jam-api');

const row = (over = {}) => ({
  id: 'n1', actor_id: 'ann', created_at: new Date().toISOString(),
  metadata: { chat_channel_id: 'c1', huddle_room_sid: 'RM_1', ring: true, caller_id: 'ann', caller_name: 'Ann' }, ...over,
});
const Where = () => {
  const { pathname, search } = useLocation();
  return <p data-testid="where">{pathname + search}</p>;
};
const open = () => render(<MemoryRouter initialEntries={['/projects']}><Where /><IncomingJam /></MemoryRouter>);
const call = (over = {}) => act(() => announceInvite(readInvite(row(over))!));

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.status.mockResolvedValue({ active: true, roomSid: 'RM_1' });
});
afterEach(() => vi.useRealTimers());

describe('reading an invitation', () => {
  it('needs a room, and forgets old ones', () => {
    expect(readInvite(row())).toMatchObject({ id: 'n1', channelId: 'c1', roomSid: 'RM_1', callerId: 'ann', ring: true });
    expect(readInvite(row({ metadata: {} }))).toBeNull();
    expect(readInvite(row({ metadata: null }))).toBeNull();
    expect(readInvite(row({ created_at: new Date(Date.now() - 120_000).toISOString() }))).toBeNull();
    // From before this version: shown, without ringing.
    expect(readInvite(row({ metadata: { chat_channel_id: 'c1', huddle_room_sid: 'RM_1' } }))).toMatchObject({ ring: false, callerId: 'ann', callerName: 'A teammate' });
  });
  it('makes and reads links, old ones too', () => {
    expect(jamHref('c1', 'RM/1')).toBe('/chat/c1?jam=join&room=RM%2F1');
    expect(invitedRoom(new URLSearchParams('jam=join&room=RM_1'))).toBe('RM_1');
    expect(invitedRoom(new URLSearchParams('huddle=join&room=RM_1'))).toBe('RM_1');
    expect(invitedRoom(new URLSearchParams('room=RM_1'))).toBeNull();
  });
});

describe('an incoming Jam', () => {
  it('rings with a popup anywhere in Flow, and joins', async () => {
    open();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    call();
    expect(screen.getByRole('alertdialog', { name: 'Ann Example is calling' })).toBeInTheDocument();
    expect(mocks.ring).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/chat/c1?jam=join&room=RM_1');
    expect(mocks.stop).toHaveBeenCalledOnce();
    expect(mocks.read).toHaveBeenCalledWith('n1', { is_read: true });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
  it('can be declined without leaving the page', () => {
    open();
    call();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/projects');
    expect(mocks.stop).toHaveBeenCalledOnce();
  });
  it('rings once, however often it is announced', () => {
    open();
    call();
    call();
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    expect(mocks.ring).toHaveBeenCalledOnce();
  });
  it('in a channel only tells about it', () => {
    open();
    call({ metadata: { chat_channel_id: 'c1', huddle_room_sid: 'RM_2', ring: false, caller_name: 'Ann', channel_name: 'general' } });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect([mocks.ring.mock.calls.length, mocks.chime.mock.calls.length]).toEqual([0, 1]);
    const [title, options] = mocks.toast.mock.calls[0];
    expect([title, options.description]).toEqual(['Ann started a Jam', 'In #general']);
    act(() => options.action.onClick());
    expect(screen.getByTestId('where')).toHaveTextContent('/chat/c1?jam=join&room=RM_2');
  });
  it('does not ring into a Jam that is going on', () => {
    const leave = enterJam();
    open();
    call();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect([mocks.ring.mock.calls.length, mocks.chime.mock.calls.length]).toEqual([0, 1]);
    leave();
  });
  it('stops when the caller gave up, when it was answered elsewhere, and after a while', async () => {
    vi.useFakeTimers();
    open();
    call();
    mocks.status.mockRejectedValueOnce(new JamRequestError('busy', 502)); // a passing problem
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    mocks.status.mockResolvedValue({ active: false, roomSid: null });
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(mocks.toast).toHaveBeenCalledWith('You missed a Jam from Ann Example', expect.anything());
    expect(mocks.stop).toHaveBeenCalledOnce();

    mocks.status.mockResolvedValue({ active: true, roomSid: 'RM_1' });
    call();
    await act(() => vi.advanceTimersByTimeAsync(46_000));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    vi.useRealTimers();

    call();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    const otherTab = new BroadcastChannel('flow-jam');
    otherTab.postMessage({ answered: 'RM_1' });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    otherTab.close();
  });
});
