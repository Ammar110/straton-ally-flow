import { useState } from 'react';
import { Check, Copy, ExternalLink, Link2, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { openAppLink } from '@/lib/app-navigation';

/**
 * A link in a message. It reads as one short chip with a trailing ⋯ instead of
 * a wall of URL; clicking it opens a small menu to open or copy the address.
 *
 * The twist: the menu always shows the real destination host in its own pill,
 * so a link that pretends to be somewhere else is visible before it is opened.
 */
export function LinkChip({ url, label }: { url: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<'link' | 'markdown' | null>(null);

  const internal = url.startsWith('/');
  let host = '';
  try {
    host = internal ? window.location.host : new URL(url).host;
  } catch {
    host = url;
  }

  const shown = label ?? prettyUrl(url);
  const openLink = () => {
    setOpen(false);
    // Same-app links (a drive file, say) go through the router; the rest open in a new tab.
    if (internal) openAppLink(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  };

  const copy = async (kind: 'link' | 'markdown') => {
    const text = kind === 'link' ? (internal ? new URL(url, window.location.origin).toString() : url) : `[${shown}](${internal ? new URL(url, window.location.origin).toString() : url})`;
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
        {/* A real link, so the address is still copyable and middle-clickable; clicking opens the menu. */}
        <a
          href={url}
          title={url}
          onClick={(event) => event.preventDefault()}
          className="inline-flex max-w-[280px] items-baseline gap-1 rounded border border-border bg-muted/50 px-1.5 py-0.5 align-baseline text-[13px] font-medium text-primary no-underline transition-colors hover:border-primary/40 hover:bg-primary/10"
        >
          <Link2 className="h-3 w-3 shrink-0 self-center" aria-hidden />
          <span className="min-w-0 truncate">{shown}</span>
          <span aria-hidden className="shrink-0 self-center tracking-tighter text-muted-foreground">⋯</span>
        </a>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 gap-0 p-0">
        <div className="space-y-1.5 p-3">
          <p className="flex items-center gap-1.5 text-[12px] font-medium">
            <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground/80">
              <ShieldCheck className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
              {host}
            </span>
          </p>
          <p className="break-all text-[12px] leading-relaxed text-muted-foreground">{internal ? new URL(url, window.location.origin).toString() : url}</p>
        </div>
        <div className="grid grid-cols-2 gap-px border-t border-border bg-border">
          <button type="button" onClick={openLink} className="flex items-center gap-1.5 bg-popover px-3 py-2 text-[12px] font-medium hover:bg-muted">
            <ExternalLink className="h-3.5 w-3.5" aria-hidden /> Open link
          </button>
          <button type="button" onClick={() => void copy('link')} className="flex items-center gap-1.5 bg-popover px-3 py-2 text-[12px] font-medium hover:bg-muted">
            {copied === 'link' ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
            Copy link
          </button>
          <button type="button" onClick={() => void copy('markdown')} className="col-span-2 flex items-center gap-1.5 bg-popover px-3 py-2 text-[12px] font-medium hover:bg-muted">
            {copied === 'markdown' ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
            Copy as Markdown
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
