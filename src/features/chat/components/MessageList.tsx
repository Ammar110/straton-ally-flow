import { useEffect, useMemo, useRef } from 'react';
import { Hash, Loader2 } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { useChannelMessages } from '../api';
import { dayLabel } from '../format';
import { messageReceipt, useChannelReaders, useSeenMarker } from '../receipts';
import type { ChatMessage, DirectoryPerson } from '../types';
import { MessageItem } from './MessageItem';

const GROUP_WINDOW_MS = 5 * 60_000;

export function shouldGroup(prev: ChatMessage | undefined, msg: ChatMessage) {
  if (!prev) return false;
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
  highlightId?: string;
  /** A chat between exactly two people shows ticks; everything else shows view counts. */
  oneToOne: boolean;
  isMember: boolean;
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
  highlightId,
  oneToOne,
  isMember,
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

  // Jump to a linked message once it is loaded.
  useEffect(() => {
    if (!highlightId) return;
    document.getElementById(`m-${highlightId}`)?.scrollIntoView({ block: 'center' });
  }, [highlightId, messages.length]);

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
    <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto" role="log" aria-live="polite" aria-label={`Messages in ${channelTitle}`}>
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
                    highlighted={message.id === highlightId}
                    delivery={receipt.delivery}
                    views={receipt.views}
                  />
                </div>
              );
            })}
          </section>
        ))}
        <div ref={endRef} aria-hidden />
      </div>
    </div>
  );
}
