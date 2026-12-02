import { useCallback, useEffect, useRef } from 'react';
import type { Socket } from 'socket.io-client';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { AlertCircle, FileText, Loader2, RotateCw, X } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import { cn } from '@/lib/utils';
import { postMessage } from '../api';
import { discardMessage, queueMessage, retryMessage, useOutbox, type ChatUpload, type OutgoingMessage } from '../chat-outbox';
import { RichText, formatBytes, timeLabel } from '../format';
import type { DirectoryPerson } from '../types';
import { PersonAvatar } from './PersonAvatar';

/** Sends a message with files once they are stored, and tells the others it is there. */
export function sendWhenUploaded(
  queryClient: QueryClient,
  socket: () => Socket | null,
  input: { channelId: string; parentId: string | null; userId: string; body: string; mentions: string[]; uploads: ChatUpload[]; metadata?: Record<string, unknown> },
) {
  return queueMessage(input, async (item, files) => {
    const message = await postMessage(
      queryClient,
      { channelId: item.channelId, userId: item.userId, body: item.body, mentions: item.mentions, parentId: item.parentId, metadata: item.metadata },
      files.map(({ upload, path }) => ({ path, name: upload.file.name, type: upload.file.type, size: upload.file.size })),
    );
    const connection = socket();
    if (connection?.connected) connection.emit('chat:message:sent', { channelId: item.channelId, parentId: item.parentId, messageId: message.id });
    return message;
  });
}

type SendInput = Parameters<typeof sendWhenUploaded>[2];
export function useSendWhenUploaded() {
  const queryClient = useQueryClient();
  return useCallback((socket: () => Socket | null, input: SendInput) => sendWhenUploaded(queryClient, socket, input), [queryClient]);
}

/** Messages of this conversation that wait for their files, below the ones already sent. */
export function OutgoingMessages({ channelId, parentId, byId, onQueued }: { channelId: string; parentId: string | null; byId: Map<string, DirectoryPerson>; onQueued?: () => void }) {
  const { user } = useAuth();
  const items = useOutbox(channelId, parentId);
  const count = useRef(items.length);
  const queued = useRef(onQueued);
  queued.current = onQueued;
  useEffect(() => {
    if (items.length > count.current) queued.current?.();
    count.current = items.length;
  }, [items.length]);
  if (items.length === 0) return null;
  return (
    <div aria-label="Messages being sent">
      {items.map((item) => (
        <Outgoing key={item.id} item={item} person={user ? byId.get(user.id) : undefined} byId={byId} meId={user?.id} />
      ))}
    </div>
  );
}

function Outgoing({ item, person, byId, meId }: { item: OutgoingMessage; person?: DirectoryPerson; byId: Map<string, DirectoryPerson>; meId?: string }) {
  const failed = item.status === 'failed';
  const total = item.uploads.reduce((n, u) => n + u.file.size, 0) || 1;
  const sent = item.uploads.reduce((n, u) => n + u.file.size * u.progress, 0);
  return (
    <div className="group relative flex gap-3 px-4 pb-0.5 pt-2" aria-busy={!failed}>
      <div className="w-8 shrink-0">
        <PersonAvatar tinted person={person} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-[14px] font-semibold leading-5">{person?.full_name ?? 'You'}</span>
          <time className="text-[11px] text-muted-foreground" dateTime={item.createdAt}>{timeLabel(item.createdAt)}</time>
          <span className={cn('inline-flex items-center gap-1 self-center text-[11px] font-medium', failed ? 'text-destructive' : 'text-muted-foreground')} role="status">
            {failed ? (
              <><AlertCircle className="h-3 w-3" aria-hidden /> Not sent</>
            ) : item.status === 'sending' ? (
              <><Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Sending</>
            ) : (
              <><Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Uploading {Math.round((sent / total) * 100)}%</>
            )}
          </span>
        </div>
        {item.body ? (
          <div className="whitespace-pre-wrap break-words text-[14px] leading-relaxed text-foreground/70">
            <RichText body={item.body} byId={byId} meId={meId} />
          </div>
        ) : null}
        <div className="mt-1 flex flex-wrap gap-2">
          {item.uploads.map((upload) => {
            const percent = Math.round(upload.progress * 100);
            return (
              <div key={upload.id} className={cn('relative flex w-64 max-w-full items-center gap-2.5 overflow-hidden rounded-lg border bg-card p-2.5', upload.status === 'failed' ? 'border-destructive/40' : 'border-border')}>
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                  <FileText className="h-4 w-4" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{upload.file.name}</span>
                  <span className={cn('block text-[11px]', upload.status === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>
                    {upload.status === 'failed' ? upload.error ?? 'Upload failed' : upload.status === 'done' ? formatBytes(upload.file.size) : `${formatBytes(upload.file.size * upload.progress)} of ${formatBytes(upload.file.size)}`}
                  </span>
                </span>
                {upload.status === 'uploading' ? (
                  <span role="progressbar" aria-label={`Uploading ${upload.file.name}`} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="absolute inset-x-0 bottom-0 h-1 bg-primary/10">
                    <span className="block h-full bg-primary transition-[width] duration-200" style={{ width: `${percent}%` }} />
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
        {failed ? (
          <div className="mt-1.5 flex items-center gap-2 text-[12px]">
            <span className="text-muted-foreground">{item.error}</span>
            <button type="button" onClick={() => retryMessage(item.id)} className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
              <RotateCw className="h-3 w-3" aria-hidden /> Try again
            </button>
            <button type="button" onClick={() => discardMessage(item.id)} className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline">
              <X className="h-3 w-3" aria-hidden /> Remove
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => discardMessage(item.id)} className="mt-1 text-[11px] text-muted-foreground opacity-0 transition hover:text-foreground hover:underline focus-visible:opacity-100 group-hover:opacity-100">
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}
