import { useEffect, useRef, useState, type ReactNode } from 'react';
import { format, isToday, isYesterday } from 'date-fns';
import { Check, CheckCheck, Clock3, Eye } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { useMessageViewers, type DeliveryState } from '../receipts';
import type { DirectoryPerson } from '../types';
import { PersonAvatar } from './PersonAvatar';

function seenLabel(iso: string) {
  const date = new Date(iso);
  const time = format(date, 'h:mm a');
  if (isToday(date)) return `Today, ${time}`;
  if (isYesterday(date)) return `Yesterday, ${time}`;
  return `${format(date, 'd MMM')}, ${time}`;
}

const OPEN_DELAY_MS = 150;
const CLOSE_DELAY_MS = 180;

/**
 * Opens on mouse hover, and on click, tap, Enter or Space. A tooltip would not
 * work on touch, and a list that only hovers would not work from the keyboard.
 */
function DetailsPopover({ label, trigger, className, children }: { label: string; trigger: ReactNode; className?: string; children: (open: boolean) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const [byHover, setByHover] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const hover = (next: boolean, pointerType: string) => {
    if (pointerType !== 'mouse') return;
    clearTimeout(timer.current);
    if (next) {
      if (open) return;
      timer.current = setTimeout(() => {
        setByHover(true);
        setOpen(true);
      }, OPEN_DELAY_MS);
    } else if (byHover) {
      timer.current = setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
    }
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        clearTimeout(timer.current);
        // A click on a list that hover already opened keeps it open instead of closing it.
        if (!next && byHover && open) {
          setByHover(false);
          return;
        }
        setByHover(false);
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onPointerEnter={(event) => hover(true, event.pointerType)}
          onPointerLeave={(event) => hover(false, event.pointerType)}
          className={cn(
            'inline-flex h-6 items-center gap-1 rounded px-1 text-[11px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
            className,
          )}
        >
          {trigger}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        collisionPadding={8}
        className="w-auto min-w-40 max-w-[min(18rem,calc(100vw-2rem))] p-0"
        // Hovering must not pull focus out of the composer.
        onOpenAutoFocus={(event) => { if (byHover) event.preventDefault(); }}
        onCloseAutoFocus={(event) => { if (byHover) event.preventDefault(); }}
        onEscapeKeyDown={() => { setByHover(false); setOpen(false); }}
        onInteractOutside={() => { setByHover(false); setOpen(false); }}
        onPointerEnter={(event) => hover(true, event.pointerType)}
        onPointerLeave={(event) => hover(false, event.pointerType)}
      >
        {children(open)}
      </PopoverContent>
    </Popover>
  );
}

const DELIVERY: Record<DeliveryState, string> = { pending: 'Sending', sent: 'Sent', delivered: 'Delivered', seen: 'Seen' };

/** WhatsApp-style ticks for your own messages in a one-to-one chat. */
export function DeliveryTicks({ messageId, state }: { messageId: string; state: DeliveryState }) {
  if (state === 'pending') {
    return <span role="img" aria-label="Sending" className="inline-flex h-6 items-center px-1 text-muted-foreground"><Clock3 className="h-3 w-3" aria-hidden /></span>;
  }
  const Icon = state === 'sent' ? Check : CheckCheck;
  return (
    <DetailsPopover label={DELIVERY[state]} trigger={<Icon className={cn('h-3.5 w-3.5', state === 'seen' && 'text-primary')} aria-hidden />}>
      {(open) => <DeliveryDetails messageId={messageId} state={state} open={open} />}
    </DetailsPopover>
  );
}

function DeliveryDetails({ messageId, state, open }: { messageId: string; state: DeliveryState; open: boolean }) {
  const viewers = useMessageViewers(messageId, open && state === 'seen');
  const seenAt = viewers.data?.[0]?.seen_at;
  return (
    <p className="px-3 py-2 text-[12px]">
      <span className="font-medium">{DELIVERY[state]}</span>
      {state === 'seen' && seenAt ? <span className="text-muted-foreground"> {seenLabel(seenAt)}</span> : null}
      {state === 'sent' ? <span className="block text-muted-foreground">Not on their device yet</span> : null}
      {state === 'delivered' ? <span className="block text-muted-foreground">Not opened yet</span> : null}
    </p>
  );
}

/** Eye and view count for group chats and channels, with who saw it and when. */
export function ViewCount({ messageId, views, byId, meId }: { messageId: string; views: number; byId: Map<string, DirectoryPerson>; meId?: string }) {
  const label = views === 0 ? 'Not seen yet' : `Seen by ${views} ${views === 1 ? 'person' : 'people'}`;
  return (
    <DetailsPopover label={label} trigger={<><Eye className="h-3.5 w-3.5" aria-hidden /><span className="tabular-nums">{views}</span></>}>
      {(open) => <ViewerList messageId={messageId} views={views} label={label} byId={byId} meId={meId} open={open} />}
    </DetailsPopover>
  );
}

function ViewerList({ messageId, views, label, byId, meId, open }: { messageId: string; views: number; label: string; byId: Map<string, DirectoryPerson>; meId?: string; open: boolean }) {
  const viewers = useMessageViewers(messageId, open && views > 0);
  const { refetch } = viewers;
  // The count moved while the list is open: load the new names.
  const shown = useRef(views);
  useEffect(() => {
    if (open && shown.current !== views) void refetch();
    shown.current = views;
  }, [open, views, refetch]);

  if (views === 0) return <p className="px-3 py-2 text-[12px] text-muted-foreground">{label}</p>;
  return (
    <div className="w-64 max-w-full">
      <p className="border-b border-border px-3 py-2 text-[12px] font-semibold">{label}</p>
      {viewers.isError ? (
        <p role="alert" className="px-3 py-3 text-[12px] text-muted-foreground">Could not load who saw this.</p>
      ) : viewers.isLoading ? (
        <p className="px-3 py-3 text-[12px] text-muted-foreground">Loading…</p>
      ) : (
        <ul className="max-h-56 overflow-y-auto py-1" tabIndex={0} aria-label={label}>
          {(viewers.data ?? []).map((viewer) => {
            const person = byId.get(viewer.user_id);
            return (
              <li key={viewer.user_id} className="flex items-center gap-2 px-3 py-1.5">
                <PersonAvatar tinted person={person} className="h-6 w-6 rounded" />
                <span className="min-w-0 flex-1 truncate text-[12px] font-medium">{viewer.user_id === meId ? 'You' : person?.full_name ?? 'Former member'}</span>
                <time dateTime={viewer.seen_at} className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{seenLabel(viewer.seen_at)}</time>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
