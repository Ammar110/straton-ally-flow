import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Globe2 } from 'lucide-react';

interface Preview {
  url: string;
  hostname: string;
  siteName: string;
  title: string;
  description: string;
  image: string | null;
}

export function LinkPreviewCard({ url, token }: { url: string; token?: string }) {
  const [imageFailed, setImageFailed] = useState(false);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  const cardRef = useRef<HTMLAnchorElement>(null);
  const host = new URL(url).hostname;
  useEffect(() => { setImageFailed(false); }, [url]);
  useEffect(() => {
    if (visible || !cardRef.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '300px' });
    observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, [visible]);
  const preview = useQuery({
    queryKey: ['chat', 'link-preview', url],
    enabled: Boolean(token && visible),
    staleTime: 30 * 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const base = (import.meta.env.VITE_SOCKET_URL as string | undefined)?.trim().replace(/\/$/, '') || window.location.origin;
      const response = await fetch(`${base}/api/chat/link-preview?url=${encodeURIComponent(url)}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal,
      });
      if (!response.ok) throw new Error('Preview unavailable');
      return await response.json() as Preview;
    },
  });
  const data = preview.data;

  return <a ref={cardRef} href={url} target="_blank" rel="noreferrer noopener" referrerPolicy="no-referrer" className="group mt-2 flex max-w-[540px] overflow-hidden rounded-lg border border-border bg-card text-left shadow-sm transition-colors hover:border-primary/40 hover:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Open ${data?.title ?? host}`}>
    <span className="flex min-w-0 flex-1 flex-col justify-center gap-1 border-l-[3px] border-primary/50 px-3 py-3 sm:px-4">
      <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground"><Globe2 className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{data?.siteName || host}</span></span>
      <span className="line-clamp-2 text-[13px] font-semibold leading-snug text-foreground group-hover:text-primary">{data?.title || host}</span>
      {data?.description ? <span className="line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">{data.description}</span> : preview.isPending && visible ? <span className="text-[11px] text-muted-foreground">Loading preview…</span> : null}
      <span className="mt-1 flex items-center gap-1 truncate text-[11px] text-primary/80"><span className="truncate">{url}</span><ExternalLink className="h-3 w-3 shrink-0" /></span>
    </span>
    {data?.image && !imageFailed ? <img src={data.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setImageFailed(true)} className="hidden h-28 w-28 shrink-0 object-cover sm:block" /> : null}
  </a>;
}
