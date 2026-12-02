import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { openAppLink } from '@/lib/app-navigation';

/** Long enough not to flash while the pointer crosses a message, short enough to feel instant. */
const OPEN_DELAY = 120;
const CLOSE_DELAY = 220;

/**
 * A link in a message, read as a link and not as a boxed token. Hovering or
 * clicking it opens a card above the message with where it really goes and the
 * two things anyone does with a link: open it, or copy it.
 */
export function LinkChip({ url, label }: { url: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<'link' | 'markdown' | null>(null);
  const anchorRef = useRef<HTMLAnchorElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const openRef = useRef(false);

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  const internal = url.startsWith('/');
  let absolute = url;
  let host = url;
  try {
    absolute = internal ? new URL(url, window.location.origin).toString() : url;
    host = internal ? window.location.host : new URL(url).host.replace(/^www\./, '');
  } catch {
    // A link we cannot parse still renders; it just shows its raw text.
  }

  const shown = label ?? prettyUrl(url);

  const clearOpen = useCallback(() => {
    if (openTimer.current) window.clearTimeout(openTimer.current);
    openTimer.current = null;
  }, []);
  const clearClose = useCallback(() => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);

  const scheduleOpen = useCallback(() => {
    clearClose();
    if (openRef.current) return;
    clearOpen();
    openTimer.current = window.setTimeout(() => setOpen(true), OPEN_DELAY);
  }, [clearClose, clearOpen]);

  const scheduleClose = useCallback(() => {
    clearOpen();
    clearClose();
    closeTimer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY);
  }, [clearClose, clearOpen]);

  useEffect(() => () => {
    clearOpen();
    clearClose();
  }, [clearOpen, clearClose]);

  // Closing from the pointer leaving the anchor alone is not enough: the card
  // is portalled, so the pointer can travel from one to the other without a
  // leave event, and it can also leave both without one. Watch the pointer
  // while the card is open instead.
  useEffect(() => {
    if (!open) return;
    const inside = (rect: DOMRect | undefined, x: number, y: number) =>
      Boolean(rect) && x >= rect!.left && x <= rect!.right && y >= rect!.top && y <= rect!.bottom;
    const onMove = (event: PointerEvent) => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      const card = cardRef.current?.getBoundingClientRect();
      if (inside(anchor, event.clientX, event.clientY) || inside(card, event.clientX, event.clientY)) clearClose();
      else scheduleClose();
    };
    document.addEventListener('pointermove', onMove, { passive: true });
    return () => document.removeEventListener('pointermove', onMove);
  }, [open, clearClose, scheduleClose]);

  const openLink = () => {
    setOpen(false);
    // Same-app links (a drive file, say) go through the router; the rest open in a new tab.
    if (internal) openAppLink(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  };

  const copy = async (kind: 'link' | 'markdown') => {
    const text = kind === 'link' ? absolute : `[${shown}](${absolute})`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      toast.success(kind === 'link' ? 'Link copied' : 'Copied as Markdown');
      window.setTimeout(() => setCopied(null), 1400);
    } catch {
      toast.error('Could not copy the link');
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        {/* A real link, so the address is still copyable and middle-clickable; a click opens the card. */}
        <a
          ref={anchorRef}
          href={url}
          onClick={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
          onPointerEnter={scheduleOpen}
          onPointerLeave={scheduleClose}
          onFocus={() => setOpen(true)}
          onBlur={scheduleClose}
          className="group/link inline-flex max-w-[300px] items-baseline gap-0.5 rounded-sm align-baseline text-[13px] font-medium text-primary no-underline outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0 truncate decoration-primary/40 underline decoration-dotted underline-offset-[3px] group-hover/link:decoration-solid group-focus-visible/link:decoration-solid">
            {shown}
          </span>
          <ExternalLink
            aria-hidden
            className="h-2.5 w-2.5 shrink-0 self-center text-primary/60 opacity-0 transition-opacity group-hover/link:opacity-100"
          />
        </a>
      </PopoverAnchor>
      <PopoverContent
        ref={cardRef}
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={10}
        className="w-[304px] overflow-hidden rounded-xl p-0 shadow-lg"
        onPointerEnter={clearClose}
        onPointerLeave={scheduleClose}
        onFocus={clearClose}
        onBlur={scheduleClose}
      >
        <div className="flex items-start gap-2.5 px-3 pt-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-[15px] font-semibold text-primary">
            {(host[0] ?? '?').toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold leading-5 text-foreground">{label ?? shown}</p>
            <p className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
              <ShieldCheck className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
              <span className="truncate">{host}</span>
            </p>
          </div>
        </div>

        <p className="mx-3 mb-3 mt-2.5 line-clamp-2 select-all break-all rounded-md border border-border/60 bg-muted/40 px-2 py-1.5 font-mono text-[10.5px] leading-[1.5] text-muted-foreground">
          {absolute}
        </p>

        <div className="flex items-center gap-1.5 border-t border-border/70 bg-muted/20 px-2 py-1.5">
          <button
            type="button"
            onClick={openLink}
            title={internal ? 'Open in Flow' : 'Open in a new tab'}
            aria-label={internal ? 'Open in Flow' : 'Open in a new tab'}
            className="flex h-7 flex-1 items-center justify-center gap-1.5 rounded-md bg-primary text-[12px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            Open
          </button>
          <button
            type="button"
            onClick={() => void copy('link')}
            title="Copy link"
            aria-label="Copy link"
            className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {copied === 'link' ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
            {copied === 'link' ? 'Copied' : 'Copy'}
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border/70 px-3 py-1.5">
          <span className="text-[10px] text-muted-foreground">{internal ? 'In this workspace' : 'Leaves Flow'}</span>
          <button
            type="button"
            onClick={() => void copy('markdown')}
            className="rounded px-1 py-0.5 text-[10px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {copied === 'markdown' ? 'Copied' : 'Copy as Markdown'}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** `https://www.notion.so/team/page-123` reads as `notion.so/team/page-123`. */
function prettyUrl(url: string, max = 42) {
  const bare = url.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
  if (bare.length <= max) return bare;
  return `${bare.slice(0, max - 1)}…`;
}
