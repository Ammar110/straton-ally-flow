import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Hash, Loader2 } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useChannelMessages } from '../api';
import { dayLabel } from '../format';
import { messageReceipt, useChannelReaders, useSeenMarker } from '../receipts';
import type { ChatMessage, DirectoryPerson } from '../types';
import { cn } from '@/lib/utils';
import { MessageItem } from './MessageItem';
import { OutgoingMessages } from './OutgoingMessages';

const GROUP_WINDOW_MS = 5 * 60_000;
/** This close to the end somebody is reading along. */
const NEAR_PX = 80;
/** Further away than this a button leads back. */
const FAR_PX = 500;
/** What was missed while away may be loaded a moment after coming back. */
const CATCH_UP_MS = 10_000;
const isAway = () => document.visibilityState === 'hidden' || !document.hasFocus();

export function shouldGroup(prev: ChatMessage | undefined, msg: ChatMessage) {
  if (!prev) return false;
  if (msg.metadata?.reply_to) return false;
  if (prev.user_id !== msg.user_id || prev.author_kind !== msg.author_kind) return false;
  if (prev.reply_count > 0 || prev.deleted_at) return false;
  if (new Date(prev.created_at).toDateString() !== new Date(msg.created_at).toDateString()) return false;
  return new Date(msg.created_at).getTime() - new Date(prev.created_at).getTime() < GROUP_WINDOW_MS;
}

interface MessageListProps {
  channelId: string;
  channelTitle: string;
  intro: string;
  byId: Map<string, DirectoryPerson>;
  people: DirectoryPerson[];
  canReact: boolean;
  readOnly?: boolean;
  /** Messages newer than this (from others) get a "New" divider. Captured on open. */
  lastReadAt: string | null;
  onOpenThread: (message: ChatMessage) => void;
  onReply?: (message: ChatMessage) => void;
  highlightId?: string;
  /** Changes each time the conversation is opened: then the newest message, or the linked one, is shown. */
  openKey?: string;
  /** A chat between exactly two people shows ticks; everything else shows view counts. */
  oneToOne: boolean;
  isMember: boolean;
  /** Channels can label messages; direct conversations cannot. */
  isChannel?: boolean;
}

export function MessageList({
  channelId,
  channelTitle,
  intro,
  byId,
  people,
  canReact,
  readOnly = false,
  lastReadAt,
  onOpenThread,
  onReply,
  highlightId,
  openKey,
  oneToOne,
  isMember,
  isChannel = false,
}: MessageListProps) {
  const { user } = useAuth();
  const query = useChannelMessages(channelId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const readers = useChannelReaders(channelId);

  // pages are newest -> oldest; render oldest -> newest
  const messages = useMemo(() => (query.data?.pages.flat() ?? []).slice().reverse(), [query.data]);

  useSeenMarker({ messages, endRef, rootRef: scrollRef, meId: user?.id, enabled: isMember });

  // One section per day, so its label can stay in view while you scroll through that day.
  const days = useMemo(() => {
    const sections: { key: string; day: string; start: number; messages: ChatMessage[] }[] = [];
    messages.forEach((message, index) => {
      const day = new Date(message.created_at).toDateString();
      const current = sections[sections.length - 1];
      if (current?.day === day) current.messages.push(message);
      // The day alone keeps a section mounted when older messages load above it.
      else sections.push({ key: sections.some((section) => section.day === day) ? `${day}-${message.id}` : day, day, start: index, messages: [message] });
    });
    return sections;
  }, [messages]);

  const firstUnreadId = useMemo(() => {
    if (!lastReadAt) return undefined;
    return messages.find((m) => m.created_at > lastReadAt && m.user_id !== user?.id && !m.pending)?.id;
  }, [messages, lastReadAt, user?.id]);

  // Load older pages when the top sentinel scrolls into view.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  useEffect(() => {
    const el = topRef.current;
    if (!el || !hasNextPage) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingNextPage) void fetchNextPage();
      },
      { root: scrollRef.current, rootMargin: '400px 0px 0px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const atEnd = useRef(true);
  const [far, setFar] = useState(false);
  const [below, setBelow] = useState(0);
  const toNewest = useCallback(() => {
    // column-reverse: 0 is the end.
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    atEnd.current = true;
    setFar(false);
    setBelow(0);
  }, []);
  const onScroll = () => {
    const distance = Math.abs(scrollRef.current?.scrollTop ?? 0);
    atEnd.current = distance < NEAR_PX;
    setFar(distance > FAR_PX);
    if (atEnd.current) setBelow(0);
  };

  // An opened conversation shows its newest message, whatever was read there before.
  const linked = useRef<string>();
  const ready = !query.isLoading && !query.isError;
  useEffect(() => {
    if (highlightId && ready && !messages.some((message) => message.id === highlightId) && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [highlightId, ready, messages, hasNextPage, isFetchingNextPage, fetchNextPage]);
  useLayoutEffect(() => {
    linked.current = undefined;
    if (ready && !highlightId) toNewest();
  }, [openKey, highlightId, ready, toNewest]);

  // Or the linked message, once it is loaded. Only once: later messages must not pull the view back.
  useEffect(() => {
    if (!highlightId || linked.current === highlightId) return;
    const el = document.getElementById(`m-${highlightId}`);
    if (!el) return;
    linked.current = highlightId;
    el.scrollIntoView({ block: 'center' });
    onScroll();
  }, [openKey, highlightId, messages.length]);

  // New messages: follow them when reading along, when they are one's own, and when they came while away.
  const away = useRef({ missed: false, since: 0, returned: 0 });
  const seen = useRef(new Set<string>());
  useLayoutEffect(() => {
    const before = seen.current;
    seen.current = new Set(messages.map((m) => m.id));
    if (before.size === 0) return;
    // At the end only: older pages are loaded at the beginning.
    let first = messages.length;
    while (first > 0 && !before.has(messages[first - 1].id)) first -= 1;
    const added = messages.slice(first);
    if (added.length === 0) return;
    const others = added.filter((m) => m.user_id !== user?.id);
    const { since, returned } = away.current;
    const missed = since > 0 && returned > 0 && Date.now() - returned < CATCH_UP_MS
      && others.some((m) => Date.parse(m.created_at) >= since && Date.parse(m.created_at) <= returned);
    if (atEnd.current || others.length < added.length || missed) return toNewest();
    if (isAway()) away.current.missed = true;
    setBelow((n) => n + others.length);
  }, [messages, user?.id, toNewest]);

  useEffect(() => {
    const onChange = () => {
      const now = isAway();
      const { since, returned, missed } = away.current;
      const wasAway = since > 0 && returned === 0;
      if (now === wasAway) return;
      if (now) {
        away.current = { missed: false, since: Date.now(), returned: 0 };
        return;
      }
      away.current.returned = Date.now();
      if (missed) toNewest();
    };
    if (isAway()) away.current.since = Date.now();
    window.addEventListener('focus', onChange);
    window.addEventListener('blur', onChange);
    document.addEventListener('visibilitychange', onChange);
    return () => {
      window.removeEventListener('focus', onChange);
      window.removeEventListener('blur', onChange);
      document.removeEventListener('visibilitychange', onChange);
    };
  }, [toNewest]);

  if (query.isLoading) {
    return (
      <div className="flex flex-1 flex-col justify-end gap-4 p-4" aria-busy="true">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex gap-3">
            <div className="h-8 w-8 rounded-md bg-muted motion-safe:animate-pulse" />
            <div className="flex-1 space-y-2">
              <div className="h-3 w-32 rounded bg-muted motion-safe:animate-pulse" />
              <div className="h-3 w-2/3 rounded bg-muted motion-safe:animate-pulse" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-[13px] text-muted-foreground">
        Couldn't load messages. {query.error instanceof Error ? query.error.message : ''}
      </div>
    );
  }

  return (
    // column-reverse keeps the view pinned to the newest message and
    // preserves the scroll position when older pages are prepended.
    <div className="relative flex min-h-0 flex-1 flex-col">
    <div ref={scrollRef} onScroll={onScroll} className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto" role="log" aria-live="polite" aria-label={`Messages in ${channelTitle}`}>
      <div className="pb-2">
        <div ref={topRef} />
        {hasNextPage ? (
          <div className="flex justify-center py-3 text-muted-foreground">
            {isFetchingNextPage ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Loading older messages" /> : null}
          </div>
        ) : (
          <div className="px-4 pb-4 pt-10">
            {channelTitle.startsWith('#') ? (
              <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <Hash className="h-5 w-5" aria-hidden />
              </span>
            ) : null}
            <h2 className="text-[18px] font-semibold">{channelTitle}</h2>
            <p className="mt-1 text-[13px] text-muted-foreground">{intro}</p>
          </div>
        )}

        {days.map(({ key, start, messages: dayMessages }) => (
          <section key={key} aria-label={dayLabel(dayMessages[0].created_at)}>
            <div className="pointer-events-none sticky top-0 z-[5] flex justify-center py-2" role="separator">
              <span className="rounded-md border border-border bg-background px-2 py-0.5 text-[12px] text-muted-foreground">{dayLabel(dayMessages[0].created_at)}</span>
            </div>
            {dayMessages.map((message, offset) => {
              const prev = messages[start + offset - 1];
              const isFirstUnread = message.id === firstUnreadId;
              const receipt = messageReceipt(message, readers, oneToOne, user?.id);
              return (
                <div key={message.id}>
                  {isFirstUnread ? (
                    <div className="my-1 flex items-center gap-2 px-4" role="separator" aria-label="New messages">
                      <div className="h-px flex-1 bg-primary/40" />
                      <span className="text-[12px] font-medium text-primary">New</span>
                    </div>
                  ) : null}
                  <MessageItem
                    message={message}
                    compact={offset > 0 && !isFirstUnread && shouldGroup(prev, message)}
                    byId={byId}
                    people={people}
                    canReact={canReact}
                    readOnly={readOnly}
                    onOpenThread={onOpenThread}
                    onReply={onReply}
                    highlighted={message.id === highlightId}
                    delivery={receipt.delivery}
                    views={receipt.views}
                    isChannel={isChannel}
                  />
                </div>
              );
            })}
          </section>
        ))}
        <OutgoingMessages channelId={channelId} parentId={null} byId={byId} onQueued={toNewest} />
        <div ref={endRef} aria-hidden />
      </div>
    </div>
    {far || below > 0 ? (
      <button
        type="button"
        onClick={toNewest}
        className={cn(
          'absolute bottom-3 left-1/2 inline-flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold shadow-lg transition',
          below > 0 ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'border border-border bg-background text-foreground hover:bg-muted',
        )}
      >
        <ArrowDown className="h-3.5 w-3.5" aria-hidden />
        {below > 0 ? `${below} new ${below === 1 ? 'message' : 'messages'}` : 'Jump to latest'}
      </button>
    ) : null}
    </div>
  );
}
