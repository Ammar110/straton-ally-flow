import { useEffect, useRef } from 'react';
import { RotateCw, X } from 'lucide-react';
import type { Socket } from 'socket.io-client';
import { useAuth } from '@/hooks/useAuth';
import { useSendMessage, useThread } from '../api';
import { messageReceipt, useSeenMarker, useThreadReaders } from '../receipts';
import { useTypingRoom } from '../useChatSocket';
import type { ChatMessage, DirectoryPerson } from '../types';
import { Composer, type ComposerHandle } from './Composer';
import { FileDropOverlay, useFileDropZone } from './FileDropOverlay';
import { MessageItem } from './MessageItem';
import { OutgoingMessages, useSendWhenUploaded } from './OutgoingMessages';
import { shouldGroup } from './MessageList';
import { TypingIndicator } from './TypingIndicator';

interface ThreadPaneProps {
  socket: Socket | null;
  parentId: string;
  initialParent?: ChatMessage;
  channelTitle: string;
  byId: Map<string, DirectoryPerson>;
  people: DirectoryPerson[];
  canPost: boolean;
  canReact: boolean;
  readOnly?: boolean;
  maxFileBytes?: number;
  oneToOne?: boolean;
  isMember?: boolean;
  onClose: () => void;
  onReply?: (message: ChatMessage) => void;
  highlightId?: string;
}

const NO_REPLIES: ChatMessage[] = [];

export function ThreadPane({ socket, parentId, initialParent, channelTitle, byId, people, canPost, canReact, readOnly = false, maxFileBytes, oneToOne = false, isMember = false, onClose, onReply, highlightId }: ThreadPaneProps) {
  const { user } = useAuth();
  const thread = useThread(parentId);
  const send = useSendMessage();
  const sendWhenUploaded = useSendWhenUploaded();
  const endRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const replies = thread.data?.replies ?? NO_REPLIES;
  const parent = thread.data?.parent ?? initialParent;
  const typing = useTypingRoom(socket, parent?.channel_id ?? '', parentId, user?.id, Boolean(parent));
  const readers = useThreadReaders(parent?.channel_id, parentId);
  useSeenMarker({ messages: replies, endRef, rootRef: scrollRef, meId: user?.id, enabled: isMember });
  const dropZone = useFileDropZone({
    enabled: Boolean(parent && canPost),
    onDropFiles: (dropped) => composerRef.current?.addFiles(dropped),
  });

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [parentId, replies.length]);

  useEffect(() => {
    if (!highlightId) return;
    const target = document.getElementById(`m-${highlightId}`);
    if (target && scrollRef.current?.contains(target)) target.scrollIntoView({ block: 'center' });
  }, [highlightId, parentId, replies.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !(e.target instanceof HTMLTextAreaElement)) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <aside
      aria-label="Thread"
      className="fixed inset-0 z-40 flex flex-col bg-background md:relative md:inset-auto md:z-auto md:w-[380px] md:shrink-0 md:border-l md:border-border"
      {...dropZone.dropProps}
    >
      <FileDropOverlay visible={dropZone.dragging} target={`thread in ${channelTitle}`} maxFileBytes={maxFileBytes} />
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <div className="min-w-0">
          <h2 className="text-[13px] font-semibold">Thread</h2>
          <p className="truncate text-[11px] text-muted-foreground">{channelTitle}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close thread"
          className="ml-auto flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto py-2">
        {thread.isLoading && !parent ? (
          <p className="px-4 py-6 text-[13px] text-muted-foreground">Loading thread…</p>
        ) : !parent && !thread.isError ? (
          <p className="px-4 py-6 text-[13px] text-muted-foreground">This thread isn't available.</p>
        ) : (
          <>
            {parent ? <MessageItem message={parent} compact={false} byId={byId} people={people} canReact={canReact} readOnly={readOnly} onReply={onReply} /> : null}
            {thread.isError ? (
              <div className="mx-4 my-3 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-[12px]">
                <p className="font-medium">Could not load thread replies.</p>
                <p className="mt-1 text-muted-foreground">{thread.error instanceof Error ? thread.error.message : 'Please try again.'}</p>
                <button type="button" onClick={() => void thread.refetch()} className="mt-2 inline-flex items-center gap-1 font-medium text-primary hover:underline"><RotateCw className="h-3 w-3" /> Retry</button>
              </div>
            ) : thread.isFetching && !thread.data ? (
              <p className="px-4 py-3 text-[12px] text-muted-foreground">Loading replies…</p>
            ) : null}
            {parent ? <>
            <div className="my-2 flex items-center gap-3 px-4">
              <span className="text-[11px] font-medium text-muted-foreground">
                {replies.length} {replies.length === 1 ? 'reply' : 'replies'}
              </span>
              <div className="h-px flex-1 bg-border" />
            </div>
            {replies.map((reply, index) => (
              <MessageItem
                key={reply.id}
                message={reply}
                compact={shouldGroup(replies[index - 1], reply)}
                byId={byId}
                people={people}
                canReact={canReact}
                readOnly={readOnly}
                onReply={onReply}
                {...messageReceipt(reply, readers, oneToOne, user?.id)}
              />
            ))}
            <OutgoingMessages channelId={parent.channel_id} parentId={parentId} byId={byId} onQueued={() => endRef.current?.scrollIntoView?.({ block: 'end' })} />
            </> : null}
            <div ref={endRef} />
          </>
        )}
      </div>

      {parent && canReact ? <div className="shrink-0 px-3"><TypingIndicator activities={typing.activities} byId={byId} /></div> : null}
      {parent && canPost ? (
        <div className="shrink-0 p-3 pt-0">
          <Composer
            ref={composerRef}
            key={parentId}
            channelId={parent.channel_id}
            parentId={parentId}
            people={people}
            maxFileBytes={maxFileBytes}
            placeholder="Reply…"
            onTypingChange={typing.notifyTyping}
            onRecordingChange={typing.notifyRecording}
            onSubmit={async ({ body, mentions, files, uploads, onUploadProgress }) => {
              if (uploads.length > 0 && user) {
                const live = socket;
                sendWhenUploaded(() => live, { channelId: parent.channel_id, parentId, userId: user.id, body, mentions, uploads });
                return;
              }
              const message = await send.mutateAsync({ channelId: parent.channel_id, parentId, body, mentions, files, onUploadProgress });
              if (socket?.connected) socket.emit('chat:message:sent', { channelId: parent.channel_id, parentId, messageId: message.id });
            }}
          />
        </div>
      ) : null}
    </aside>
  );
}
