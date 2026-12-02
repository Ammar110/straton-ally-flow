import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StatusRow } from '@/features/chat/presence';

const state = vi.hoisted(() => ({ rows: [] as unknown[], saved: [] as unknown[], fail: false, onChange: null as null | ((p: { new: unknown }) => void) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 'me' }, session: null }) }));
vi.mock('@/integrations/supabase/client', () => {
  const channel = { on: (_e: string, _f: unknown, cb: (p: { new: unknown }) => void) => ((state.onChange = cb), channel), subscribe: () => channel };
  return {
    supabase: {
      from: () => ({
        select: async () => ({ data: state.rows, error: null }),
        upsert: async (row: unknown) => (state.fail ? { error: { message: 'no' } } : (state.saved.push(row), { error: null })),
      }),
      channel: () => channel,
      removeChannel: async () => {},
    },
  };
});

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { currentStatus, InJamMark, NO_STATUS, notificationsPaused, PresenceDot, presenceStore, StatusEmoji, StatusProvider, useMyStatus, usePresence } = await import('@/features/chat/presence');
const { endOf, STATUS_PRESETS } = await import('@/features/chat/status-options');
const { StatusDialog } = await import('@/features/chat/components/StatusMenu');

const row = (over: Partial<StatusRow> = {}): StatusRow => ({ user_id: 'ann', emoji: '', text: '', clears_at: null, away: false, dnd_until: null, focus: false, ...over });
const soon = (ms: number) => new Date(Date.now() + ms).toISOString();
const wrap = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StatusProvider>{ui}</StatusProvider>
    </QueryClientProvider>,
  );

beforeEach(() => {
  state.rows = [];
  state.saved = [];
  state.fail = false;
  presenceStore.clear();
});
afterEach(() => vi.useRealTimers());

describe('what applies now', () => {
  it('ends by itself', () => {
    const at = Date.now();
    const r = row({ emoji: '📅', text: 'Meeting', clears_at: soon(1000), dnd_until: soon(1000), focus: true });
    expect(currentStatus(r, at)).toMatchObject({ emoji: '📅', text: 'Meeting', focus: true, pausedUntil: r.dnd_until });
    expect(currentStatus(r, at + 2000)).toEqual(NO_STATUS);
    expect(currentStatus(undefined)).toEqual(NO_STATUS);
    expect(currentStatus(row({ focus: true })).focus).toBe(false); // never without a pause
  });
  it('knows when a choice ends', () => {
    const now = new Date(2026, 11, 2, 14, 30); // a Wednesday afternoon
    const local = (iso: string | null) => (iso ? new Date(iso) : null);
    expect(endOf('never', now)).toBeNull();
    expect(local(endOf('30m', now))!.getTime() - now.getTime()).toBe(30 * 60_000);
    expect(local(endOf('today', now))).toEqual(new Date(2026, 11, 2, 23, 59, 59));
    expect(local(endOf('tomorrow', now))).toEqual(new Date(2026, 11, 3, 9));
    expect(local(endOf('tomorrow', new Date(2026, 11, 3, 1)))).toEqual(new Date(2026, 11, 3, 9)); // late at night
    expect(local(endOf('week', now))).toEqual(new Date(2026, 11, 6, 23, 59, 59)); // Sunday
    expect(local(endOf('week', new Date(2026, 11, 6, 12)))).toEqual(new Date(2026, 11, 6, 23, 59, 59));
    for (const p of STATUS_PRESETS) expect(p.text.length).toBeLessThanOrEqual(100);
  });
});

describe('presence', () => {
  const Show = ({ id }: { id: string }) => <p data-testid={id}>{usePresence(id)}</p>;
  it('follows the server, and ignores what it does not know', () => {
    wrap(<><Show id="ann" /><Show id="bob" /></>);
    expect(screen.getByTestId('ann')).toHaveTextContent('offline');
    act(() => presenceStore.replace({ ann: 'active', bob: 'away', eve: 'hacked' }));
    expect(screen.getByTestId('ann')).toHaveTextContent('active');
    expect(screen.getByTestId('bob')).toHaveTextContent('away');
    expect(presenceStore.get('eve')).toBe('offline');
    act(() => presenceStore.set('ann', 'offline'));
    expect(screen.getByTestId('ann')).toHaveTextContent('offline');
  });
  it('shows away when somebody chose that, but not online when they are gone', async () => {
    state.rows = [row({ away: true })];
    wrap(<Show id="ann" />);
    act(() => presenceStore.set('ann', 'active'));
    await waitFor(() => expect(screen.getByTestId('ann')).toHaveTextContent('away'));
    act(() => presenceStore.set('ann', 'offline'));
    expect(screen.getByTestId('ann')).toHaveTextContent('offline');
  });
  it('says what the mark means', async () => {
    state.rows = [row({ dnd_until: soon(60_000), focus: true, emoji: '🎧', text: 'Focusing' }), row({ user_id: 'bob', dnd_until: soon(60_000) })];
    wrap(<><PresenceDot userId="ann" /><PresenceDot userId="bob" /><PresenceDot userId="eve" /><StatusEmoji userId="ann" /></>);
    expect(await screen.findByRole('img', { name: 'Offline, in focus mode' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Offline, notifications paused' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Offline' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Status: 🎧 Focusing' })).toBeInTheDocument();
  });
  it('shows headphones only while somebody is in a Jam', () => {
    wrap(<><InJamMark userId="ann" /><InJamMark userId="bob" /></>);
    expect(screen.queryByRole('img', { name: 'In a Jam' })).not.toBeInTheDocument();
    act(() => presenceStore.replaceJams(['ann', 42, null]));
    expect(screen.getByRole('img', { name: 'In a Jam' })).toBeInTheDocument();
    act(() => presenceStore.setJam('ann', false));
    expect(screen.queryByRole('img', { name: 'In a Jam' })).not.toBeInTheDocument();
  });
  it('shows a change made by somebody else at once, and removes a status when it ends', async () => {
    wrap(<StatusEmoji userId="ann" />);
    await waitFor(() => expect(state.onChange).not.toBeNull());
    act(() => state.onChange!({ new: row({ emoji: '🍽️', text: 'Lunch', clears_at: soon(300) }) }));
    expect(await screen.findByRole('img', { name: 'Status: 🍽️ Lunch' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('img')).not.toBeInTheDocument(), { timeout: 2000 });
  });
  it('tells the notifications when they are paused', async () => {
    state.rows = [row({ user_id: 'me', dnd_until: soon(60_000) })];
    const view = wrap(null);
    await waitFor(() => expect(notificationsPaused()).toBe(true));
    act(() => state.onChange!({ new: row({ user_id: 'me' }) }));
    await waitFor(() => expect(notificationsPaused()).toBe(false));
    view.unmount();
  });
});

describe('setting a status', () => {
  it('saves a suggestion with its end', async () => {
    const close = vi.fn();
    wrap(<StatusDialog onClose={close} />);
    fireEvent.click(await screen.findByRole('button', { name: /In a meeting/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Pause notifications/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    const saved = state.saved[0] as StatusRow;
    expect(saved).toMatchObject({ user_id: 'me', emoji: '📅', text: 'In a meeting', away: false });
    expect(Date.parse(saved.clears_at!) - Date.now()).toBeGreaterThan(59 * 60_000);
    expect(saved.dnd_until).toBe(saved.clears_at);
  });
  it('keeps what else is set, and stays open when saving fails', async () => {
    state.rows = [row({ user_id: 'me', away: true, emoji: '🌴', text: 'On leave' })];
    const Probe = () => <p data-testid="away">{String(useMyStatus().status.away)}</p>;
    const close = vi.fn();
    const view = wrap(<Probe />);
    await waitFor(() => expect(screen.getByTestId('away')).toHaveTextContent('true'));
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <StatusProvider><Probe /></StatusProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('away')).toHaveTextContent('true'));
    state.fail = true;
    const second = wrap(<><Probe /><Late><StatusDialog onClose={close} /></Late></>);
    await waitFor(() => expect(second.getByDisplayValue('On leave')).toBeInTheDocument());
    fireEvent.change(second.getByDisplayValue('On leave'), { target: { value: 'Back Monday' } });
    fireEvent.click(second.getByRole('button', { name: 'Save' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(close).not.toHaveBeenCalled();
    state.fail = false;
    fireEvent.click(second.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(state.saved[0]).toMatchObject({ away: true, emoji: '🌴', text: 'Back Monday' });
  });
});

/** Opened by a person, so after the statuses are there. */
function Late({ children }: { children: React.ReactNode }) {
  const { status } = useMyStatus();
  return status.text ? <>{children}</> : null;
}
