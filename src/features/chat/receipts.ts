import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { ChatMessage } from './types';

// These tables and functions come from the chat receipts migration.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export type DeliveryState = 'pending' | 'sent' | 'delivered' | 'seen';

export interface MemberReceipt {
  user_id: string;
  tracked_from: string;
  delivered_through: string;
  seen_through: string;
}

interface ThreadReceipt {
  user_id: string;
  seen_through: string;
}

/** One member's watermarks, in microseconds so Postgres precision survives. */
export interface Reader {
  userId: string;
  from: number;
  delivered: number;
  seen: number;
}

export interface MessageViewer {
  user_id: string;
  seen_at: string;
}

export interface MessageReceipt {
  /** Ticks: only on your own messages in a one-to-one chat. */
  delivery?: DeliveryState;
  /** Eye + count: group chats and channels. Undefined when the message predates tracking. */
  views?: number;
}

export const receiptKeys = {
  channel: (channelId: string) => ['chat', 'receipts', channelId] as const,
  thread: (threadId: string) => ['chat', 'thread-receipts', threadId] as const,
  viewers: (messageId: string) => ['chat', 'viewers', messageId] as const,
};

// ------------------------------------------------------------------ pure logic

/**
 * Timestamps from PostgREST and Realtime carry microseconds with trailing zeros
 * dropped. Date rounds to milliseconds, which would leave the newest message
 * just past its own watermark.
 */
export function toMicros(timestamp: string): number {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6})\d*)?(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(timestamp);
  if (!match) return Date.parse(timestamp) * 1000;
  const [, day, time, fraction = '', zone = 'Z'] = match;
  const offset = /^[+-]\d{2}$/.test(zone) ? `${zone}:00` : zone;
  return Date.parse(`${day}T${time}${offset}`) * 1000 + Number(fraction.padEnd(6, '0'));
}

export function toReaders(members: MemberReceipt[], thread?: ThreadReceipt[]): Reader[] {
  const threadSeen = thread ? new Map(thread.map((row) => [row.user_id, toMicros(row.seen_through)])) : undefined;
  return members.map((row) => ({
    userId: row.user_id,
    from: toMicros(row.tracked_from),
    delivered: toMicros(row.delivered_through),
    seen: threadSeen ? threadSeen.get(row.user_id) ?? -Infinity : toMicros(row.seen_through),
  }));
}

type ReceiptSubject = Pick<ChatMessage, 'user_id' | 'author_kind' | 'created_at' | 'deleted_at' | 'pending'>;

/** What to show next to one message. `oneToOne` picks ticks instead of view counts. */
export function messageReceipt(message: ReceiptSubject, readers: Reader[], oneToOne: boolean, meId?: string): MessageReceipt {
  if (message.deleted_at || message.author_kind === 'system') return {};
  const mine = message.user_id === meId && message.author_kind === 'user';
  if (oneToOne) {
    if (!mine) return {};
    if (message.pending) return { delivery: 'pending' };
    const other = readers.find((reader) => reader.userId !== meId);
    const sentAt = toMicros(message.created_at);
    if (!other || sentAt <= other.from) return {};
    return { delivery: sentAt <= other.seen ? 'seen' : sentAt <= other.delivered ? 'delivered' : 'sent' };
  }
  if (message.pending) return {};
  const sentAt = toMicros(message.created_at);
  let tracked = false;
  let views = 0;
  for (const reader of readers) {
    if (reader.userId === message.user_id || sentAt <= reader.from) continue;
    tracked = true;
    if (sentAt <= reader.seen) views += 1;
  }
  return tracked ? { views } : {};
}

/** Watermarks only ever move forward, so late or repeated events are harmless. */
export function mergeReceipt<T extends { user_id: string; seen_through: string; delivered_through?: string }>(rows: T[] | undefined, next: T): T[] {
  const list = rows ?? [];
  const current = list.find((row) => row.user_id === next.user_id);
  if (!current) return [...list, next];
  const later = (a?: string, b?: string) => (a && b ? (toMicros(a) >= toMicros(b) ? a : b) : a ?? b);
  const merged = {
    ...next,
    seen_through: later(current.seen_through, next.seen_through),
    ...(next.delivered_through ? { delivered_through: later(current.delivered_through, next.delivered_through) } : {}),
  } as T;
  return list.map((row) => (row.user_id === next.user_id ? merged : row));
}

// ------------------------------------------------------------------ server calls

/** True until the receipts migration is found to be missing, so chat keeps working while a deploy waits for it. */
let available = true;

export function receiptsUnavailable(error: { code?: string } | null) {
  const missing = Boolean(error?.code && ['42P01', '42883', 'PGRST202', 'PGRST205'].includes(error.code));
  if (missing) available = false;
  return missing;
}

export const receiptsAvailable = () => available;

/** Acknowledge messages this app has received. */
export async function acknowledgeDelivery(messageIds: string[]) {
  if (!available || messageIds.length === 0) return true;
  const { error } = await db.rpc('mark_chat_delivered', { _message_ids: messageIds });
  return !error || receiptsUnavailable(error);
}

export async function acknowledgeSeen(messageId: string) {
  if (!available) return true;
  const { error } = await db.rpc('mark_chat_seen', { _message_id: messageId });
  return !error || receiptsUnavailable(error);
}

async function fetchRows<T>(table: string, columns: string, key: string, value: string): Promise<T[]> {
  if (!available) return [];
  const { data, error } = await db.from(table).select(columns).eq(key, value);
  if (error) {
    if (receiptsUnavailable(error)) return [];
    throw new Error(error.message);
  }
  return (data ?? []) as T[];
}

/** Follow one table for the open conversation or thread. Row-level security decides what arrives. */
function useLiveRows<T extends { user_id: string; seen_through: string }>(
  table: string,
  filterColumn: string,
  id: string | undefined,
  key: readonly unknown[],
) {
  const client = useQueryClient();
  const cacheKey = JSON.stringify(key);
  useEffect(() => {
    if (!id || !available) return;
    const queryKey = JSON.parse(cacheKey) as unknown[];
    const channel = supabase
      .channel(`${table}:${id}:${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table, filter: `${filterColumn}=eq.${id}` }, (payload) => {
        if (payload.eventType === 'DELETE') return;
        client.setQueryData<T[]>(queryKey, (rows) => mergeReceipt(rows, payload.new as T));
      })
      // Also runs after a reconnect: pick up whatever was missed meanwhile.
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') void client.invalidateQueries({ queryKey });
      });
    return () => void supabase.removeChannel(channel);
  }, [client, table, filterColumn, id, cacheKey]);
}

const NO_READERS: Reader[] = [];

export function useChannelReaders(channelId: string): Reader[] {
  const key = receiptKeys.channel(channelId);
  const { data } = useQuery({
    queryKey: key,
    staleTime: 30_000,
    queryFn: () => fetchRows<MemberReceipt>('chat_receipts', 'user_id, tracked_from, delivered_through, seen_through', 'channel_id', channelId),
  });
  useLiveRows<MemberReceipt>('chat_receipts', 'channel_id', channelId, key);
  return useMemo(() => (data?.length ? toReaders(data) : NO_READERS), [data]);
}

/** Readers of one thread: seen comes from the thread, the rest from the conversation. */
export function useThreadReaders(channelId: string | undefined, threadId: string): Reader[] {
  const key = receiptKeys.thread(threadId);
  const { data: thread } = useQuery({
    queryKey: key,
    enabled: Boolean(channelId),
    staleTime: 30_000,
    queryFn: () => fetchRows<ThreadReceipt>('chat_thread_receipts', 'user_id, seen_through', 'thread_id', threadId),
  });
  const { data: members } = useQuery({
    queryKey: receiptKeys.channel(channelId ?? ''),
    enabled: Boolean(channelId),
    staleTime: 30_000,
    queryFn: () => fetchRows<MemberReceipt>('chat_receipts', 'user_id, tracked_from, delivered_through, seen_through', 'channel_id', channelId!),
  });
  useLiveRows<ThreadReceipt>('chat_thread_receipts', 'thread_id', channelId ? threadId : undefined, key);
  return useMemo(() => (members?.length ? toReaders(members, thread ?? []) : NO_READERS), [members, thread]);
}

/** Names and times, loaded only when someone opens the list for a message. */
export function useMessageViewers(messageId: string, open: boolean) {
  return useQuery({
    queryKey: receiptKeys.viewers(messageId),
    enabled: open,
    staleTime: 0,
    gcTime: 60_000,
    queryFn: async () => {
      const { data, error } = await db.rpc('get_chat_message_viewers', { _message_id: messageId });
      if (error) throw new Error(error.message);
      return (data ?? []) as MessageViewer[];
    },
  });
}

// ------------------------------------------------------------------ recording "seen"

const SEEN_DWELL_MS = 500;

/**
 * Records the newest message from someone else as seen, but only while the end of
 * the list is really on screen in a focused window. Scrolled up, another tab, or
 * a window in the background does not count.
 */
export function useSeenMarker({
  messages,
  endRef,
  rootRef,
  meId,
  enabled,
}: {
  /** Oldest to newest. */
  messages: ChatMessage[];
  endRef: RefObject<Element>;
  rootRef: RefObject<Element>;
  meId?: string;
  enabled: boolean;
}) {
  const latestId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (!message.pending && (message.user_id !== meId || message.author_kind !== 'user')) return message.id;
    }
    return undefined;
  }, [messages, meId]);

  const atEnd = useRef(false);
  const recorded = useRef<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const check = useCallback(() => {
    clearTimeout(timer.current);
    const onScreen = () => atEnd.current && document.visibilityState === 'visible' && document.hasFocus();
    if (!enabled || !latestId || recorded.current === latestId || !onScreen()) return;
    timer.current = setTimeout(() => {
      if (!onScreen() || recorded.current === latestId) return;
      recorded.current = latestId;
      void acknowledgeSeen(latestId).then((ok) => {
        // Let the next focus, scroll or message try again.
        if (!ok && recorded.current === latestId) recorded.current = undefined;
      });
    }, SEEN_DWELL_MS);
  }, [enabled, latestId]);

  useEffect(() => {
    check();
    return () => clearTimeout(timer.current);
  }, [check]);

  useEffect(() => {
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [check]);

  const hasMessages = messages.length > 0;
  useEffect(() => {
    const end = endRef.current;
    if (!end || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        atEnd.current = Boolean(entries[entries.length - 1]?.isIntersecting);
        check();
      },
      { root: rootRef.current, rootMargin: '0px 0px 48px 0px' },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [endRef, rootRef, check, hasMessages]);
}
