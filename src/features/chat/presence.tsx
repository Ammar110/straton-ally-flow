import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOff, Headphones, Target } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { cn } from '@/lib/utils';

// The generated types don't know this table until they are regenerated.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export type Presence = 'active' | 'away' | 'offline';

/** What is stored. A time in the past means it has ended. */
export interface StatusRow {
  user_id: string;
  emoji: string;
  text: string;
  clears_at: string | null;
  away: boolean;
  dnd_until: string | null;
  focus: boolean;
}

/** What applies right now. */
export interface Status {
  emoji: string;
  text: string;
  clearsAt: string | null;
  away: boolean;
  /** No sounds or popups until then. */
  pausedUntil: string | null;
  focus: boolean;
}

export const NO_STATUS: Status = { emoji: '', text: '', clearsAt: null, away: false, pausedUntil: null, focus: false };
const later = (value: string | null, now: number) => (value !== null && Date.parse(value) > now ? value : null);

export function currentStatus(row: StatusRow | undefined, now = Date.now()): Status {
  if (!row) return NO_STATUS;
  const ended = row.clears_at !== null && Date.parse(row.clears_at) <= now;
  const pausedUntil = later(row.dnd_until, now);
  return {
    emoji: ended ? '' : row.emoji,
    text: ended ? '' : row.text,
    clearsAt: ended ? null : row.clears_at,
    away: row.away,
    pausedUntil,
    focus: row.focus && pausedUntil !== null,
  };
}

// ------------------------------------------------------------------ online
// Outside React state: one person coming online must not redraw every message.

let online = new Map<string, Presence>();
let inJam = new Set<string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const presenceStore = {
  /** Everybody who is online, as the server sees it. */
  replace(all: Record<string, unknown>) {
    online = new Map(Object.entries(all).filter((e): e is [string, Presence] => e[1] === 'active' || e[1] === 'away'));
    changed();
  },
  set(userId: string, state: unknown) {
    if (state === 'active' || state === 'away') online.set(userId, state);
    else online.delete(userId);
    changed();
  },
  clear() {
    if (online.size === 0 && inJam.size === 0) return;
    online = new Map();
    inJam = new Set();
    changed();
  },
  /** Everybody who is in a Jam right now. */
  replaceJams(all: unknown) {
    inJam = new Set(Array.isArray(all) ? all.filter((id): id is string => typeof id === 'string') : []);
    changed();
  },
  setJam(userId: string, value: unknown) {
    if (value === true) inJam.add(userId);
    else inJam.delete(userId);
    changed();
  },
  inJam: (userId: string | null | undefined) => Boolean(userId && inJam.has(userId)),
  get: (userId: string | null | undefined): Presence => (userId && online.get(userId)) || 'offline',
};

// ------------------------------------------------------------------ statuses

const StatusContext = createContext<{ rows: Map<string, StatusRow>; now: number }>({ rows: new Map(), now: 0 });
const STATUS_KEY = ['chat', 'statuses'] as const;
const COLUMNS = 'user_id, emoji, text, clears_at, away, dnd_until, focus';

let pausedUntil = 0;
/** For code outside React: are this person's notifications paused right now? */
export const notificationsPaused = () => pausedUntil > Date.now();

export function StatusProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [now, setNow] = useState(() => Date.now());
  const { data } = useQuery({
    queryKey: STATUS_KEY,
    enabled: Boolean(user),
    staleTime: 60_000,
    queryFn: async () => {
      const { data: rows, error } = await db.from('user_statuses').select(COLUMNS);
      if (error) throw new Error(error.message);
      return (rows ?? []) as StatusRow[];
    },
  });
  const userId = user?.id;

  useEffect(() => {
    if (!userId) return;
    const channel = supabase
      .channel(`statuses:${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'user_statuses' }, (payload) => {
        const row = payload.new as StatusRow;
        if (!row?.user_id) return;
        queryClient.setQueryData<StatusRow[]>(STATUS_KEY, (old) => [...(old ?? []).filter((r) => r.user_id !== row.user_id), row]);
      })
      .subscribe();
    return () => void supabase.removeChannel(channel);
  }, [userId, queryClient]);

  const rows = useMemo(() => new Map((data ?? []).map((r) => [r.user_id, r])), [data]);

  // Redraw when the next status or pause ends, not every second.
  useEffect(() => {
    const t = Date.now();
    const next = Math.min(...(data ?? []).flatMap((r) => [r.clears_at, r.dnd_until]).flatMap((v) => (v && Date.parse(v) > t ? [Date.parse(v)] : [])));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(next - t + 200, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [data, now]);

  useEffect(() => {
    const mine = userId ? rows.get(userId)?.dnd_until : null;
    pausedUntil = mine ? Date.parse(mine) : 0;
  }, [rows, userId]);

  const value = useMemo(() => ({ rows, now }), [rows, now]);
  return <StatusContext.Provider value={value}>{children}</StatusContext.Provider>;
}

export function useStatus(userId: string | null | undefined): Status {
  const { rows } = useContext(StatusContext);
  return currentStatus(userId ? rows.get(userId) : undefined);
}

/** Online as others see it: somebody who chose to appear away does. */
export function usePresence(userId: string | null | undefined): Presence {
  const state = useSyncExternalStore(subscribe, () => presenceStore.get(userId), () => 'offline' as Presence);
  const { away } = useStatus(userId);
  return state === 'active' && away ? 'away' : state;
}

export const useInJam = (userId: string | null | undefined) =>
  useSyncExternalStore(subscribe, () => presenceStore.inJam(userId), () => false);

export function useMyStatus() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const status = useStatus(user?.id);
  const { mutateAsync, isPending } = useMutation({
    mutationFn: async (patch: Partial<Omit<StatusRow, 'user_id'>>) => {
      const old = queryClient.getQueryData<StatusRow[]>(STATUS_KEY)?.find((r) => r.user_id === user!.id);
      const s = currentStatus(old);
      // Everything is sent, so what has ended is also cleared in the database.
      const row: StatusRow = {
        user_id: user!.id, emoji: s.emoji, text: s.text, clears_at: s.clearsAt, away: s.away, dnd_until: s.pausedUntil, focus: s.focus, ...patch,
      };
      const { error } = await db.from('user_statuses').upsert(row, { onConflict: 'user_id' });
      if (error) throw new Error(error.message);
      return row;
    },
    onSuccess: (row) =>
      queryClient.setQueryData<StatusRow[]>(STATUS_KEY, (all) => [...(all ?? []).filter((r) => r.user_id !== row.user_id), row]),
  });
  return { status, save: mutateAsync, saving: isPending };
}

// ------------------------------------------------------------------ display

export const PRESENCE_LABEL: Record<Presence, string> = { active: 'Online', away: 'Away', offline: 'Offline' };

/** The small mark on a photo: green online, amber away, hollow offline, and what pauses notifications. */
export function PresenceDot({ userId, className }: { userId: string | null | undefined; className?: string }) {
  const presence = usePresence(userId);
  const { pausedUntil: paused, focus } = useStatus(userId);
  const label = `${PRESENCE_LABEL[presence]}${focus ? ', in focus mode' : paused ? ', notifications paused' : ''}`;
  if (paused) {
    const Icon = focus ? Target : BellOff;
    return (
      <span role="img" aria-label={label} title={label} className={cn('flex h-3.5 w-3.5 items-center justify-center rounded-full bg-background', className)}>
        <span className={cn('flex h-3 w-3 items-center justify-center rounded-full text-white', presence === 'active' ? 'bg-emerald-500' : presence === 'away' ? 'bg-amber-500' : 'bg-zinc-400')}>
          <Icon className="h-2 w-2" strokeWidth={3} aria-hidden />
        </span>
      </span>
    );
  }
  return (
    <span role="img" aria-label={label} title={label} className={cn('flex h-3 w-3 items-center justify-center rounded-full bg-background', className)}>
      <span
        className={cn(
          'h-2 w-2 rounded-full',
          presence === 'active' ? 'bg-emerald-500' : presence === 'away' ? 'bg-amber-400' : 'border-[1.5px] border-zinc-400 bg-background',
        )}
      />
    </span>
  );
}

/** The headphone in front of the name of somebody who is in a Jam. */
export function InJamMark({ userId, className }: { userId: string | null | undefined; className?: string }) {
  if (!useInJam(userId)) return null;
  return (
    <span role="img" aria-label="In a Jam" title="In a Jam" className={cn('inline-flex shrink-0 text-emerald-600 dark:text-emerald-400', className)}>
      <Headphones className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden />
    </span>
  );
}

export function statusTitle(status: Status) {
  return [status.emoji, status.text].filter(Boolean).join(' ');
}

/** The emoji of somebody's status, with the text on hover. */
export function StatusEmoji({ userId, className }: { userId: string | null | undefined; className?: string }) {
  const status = useStatus(userId);
  const emoji = status.emoji || (status.text ? '💬' : '');
  if (!emoji) return null;
  return (
    <span role="img" aria-label={`Status: ${statusTitle(status)}`} title={statusTitle(status)} className={cn('shrink-0 text-[13px] leading-none', className)}>
      {emoji}
    </span>
  );
}

const time = (iso: string) => {
  const date = new Date(iso);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString([], today ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' });
};
export const untilLabel = (iso: string | null) => (iso ? `until ${time(iso)}` : '');
