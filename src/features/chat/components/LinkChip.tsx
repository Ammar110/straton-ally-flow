import { useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Link2, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { openAppLink } from '@/lib/app-navigation';

/** Long enough not to flash while the pointer crosses a message, short enough to feel instant. */
const OPEN_DELAY = 140;
const CLOSE_DELAY = 180;

/**
 * A link in a message. It reads as one short chip with a trailing ⋯ instead of
 * a wall of URL; hovering or clicking it opens a small card with the address
 * and the things you actually do with it.
 *
 * The twist: the card names the real destination host under a shield before
 * anything is opened, and a link that stays inside Flow says so.
 */
export function LinkChip({ url, label }: { url: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<'link' | 'markdown' | null>(null);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (openTimer.current) window.clearTimeout(openTimer.current);
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
  }, []);

  const internal = url.startsWith('/');
  let absolute = url;
  let host = url;
  try {
    absolute = internal ? new URL(url, window.location.origin).toString() : url;
    host = internal ? window.location.host : new URL(url).host;
  } catch {
    // A link we cannot parse still renders; it just shows its raw text.
  }

  const shown = label ?? prettyUrl(url);

  const clearOpen = () => {
    if (openTimer.current) window.clearTimeout(openTimer.current);
    openTimer.current = null;
  };
  const clearClose = () => {
    if (closeTimer.current) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  // Opening on hover and on click; the close delay lets the pointer travel the gap into the card.
  const scheduleOpen = () => {
    clearClose();
    if (open) return;
    clearOpen();
    openTimer.current = window.setTimeout(() => setOpen(true), OPEN_DELAY);
  };
  const scheduleClose = () => {
    clearOpen();
    clearClose();
    closeTimer.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY);
  };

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
      window.setTimeout(() => setCopied(null), 1200);
    } catch {
      toast.error('Could not copy the link');
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {/* A real link, so the address is still copyable and middle-clickable; a click opens the card. */}
        <a
          href={url}
          onClick={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
          onPointerEnter={scheduleOpen}
          onPointerLeave={scheduleClose}
          onFocus={() => setOpen(true)}
          onBlur={scheduleClose}
          className="inline-flex max-w-[280px] items-baseline gap-1 rounded border border-border bg-muted/50 px-1.5 py-0.5 align-baseline text-[13px] font-medium text-primary no-underline transition-colors hover:border-primary/40 hover:bg-primary/10 data-[state=open]:border-primary/40 data-[state=open]:bg-primary/10"
        >
          <Link2 className="h-3 w-3 shrink-0 self-center" aria-hidden />
          <span className="min-w-0 truncate">{shown}</span>
          <span aria-hidden className="shrink-0 self-center tracking-tighter text-muted-foreground">⋯</span>
        </a>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        className="w-80 gap-0 p-0"
        onPointerEnter={clearClose}
        onPointerLeave={scheduleClose}
        onFocus={clearClose}
        onBlur={scheduleClose}
      >
        <div className="flex items-center gap-2 px-2.5 py-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <Link2 className="h-3.5 w-3.5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{label ?? 'Link'}</span>
          <button
            type="button"
            onClick={openLink}
            title={internal ? 'Open in Flow' : 'Open in a new tab'}
            aria-label={internal ? 'Open in Flow' : 'Open in a new tab'}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => void copy('link')}
            title="Copy link"
            aria-label="Copy link"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {copied === 'link' ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
          </button>
        </div>

        <p className="mx-2.5 mb-2.5 select-all break-all rounded-md border border-border/60 bg-muted/40 px-2 py-1.5 font-mono text-[11px] leading-relaxed text-muted-foreground">
          {absolute}
        </p>

        <div className="flex items-center justify-between gap-2 border-t border-border px-2.5 py-1.5">
          <span className="inline-flex min-w-0 items-center gap-1 truncate rounded-full border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground/80">
            <ShieldCheck className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
            <span className="truncate">{host}</span>
          </span>
          <span className="shrink-0 text-[10px] text-muted-foreground">{internal ? 'In this workspace' : 'Leaves Flow'}</span>
          <button
            type="button"
            onClick={() => void copy('markdown')}
            className="shrink-0 rounded px-1 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {copied === 'markdown' ? 'Copied' : 'Markdown'}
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
