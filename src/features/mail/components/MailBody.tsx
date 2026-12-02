import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { cleanMailHtml, linkPieces } from '../sanitize';

/**
 * An email's text. HTML is cleaned and shown in a sandboxed frame that cannot
 * run scripts or load anything; pictures from the web wait for a click.
 */
export function MailBody({ html, text }: { html: string | null; text: string | null }) {
  const [allowRemote, setAllowRemote] = useState(false);
  if (html) return <HtmlBody html={html} allowRemote={allowRemote} onAllow={() => setAllowRemote(true)} />;
  if (text) {
    return (
      <div className="whitespace-pre-wrap break-words text-[14px] leading-relaxed text-foreground">
        {linkPieces(text).map((piece, i) => (piece.href ? (
          <a key={i} href={piece.href} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline-offset-2 hover:underline">{piece.text}</a>
        ) : <span key={i}>{piece.text}</span>))}
      </div>
    );
  }
  return <p className="text-[13px] text-muted-foreground">This message has no text.</p>;
}

function HtmlBody({ html, allowRemote, onAllow }: { html: string; allowRemote: boolean; onAllow: () => void }) {
  const { document, blockedImages } = useMemo(() => cleanMailHtml(html, { allowRemote }), [html, allowRemote]);
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);

  const measure = useCallback(() => {
    const doc = frame.current?.contentDocument;
    if (!doc?.documentElement) return;
    setHeight(Math.max(60, Math.ceil(doc.documentElement.scrollHeight)));
  }, []);

  useEffect(() => {
    const node = frame.current;
    if (!node) return undefined;
    let observer: ResizeObserver | null = null;
    const onLoad = () => {
      measure();
      const body = node.contentDocument?.body;
      if (body && typeof ResizeObserver !== 'undefined') {
        observer?.disconnect();
        observer = new ResizeObserver(measure);
        observer.observe(body);
      }
    };
    node.addEventListener('load', onLoad);
    return () => {
      node.removeEventListener('load', onLoad);
      observer?.disconnect();
    };
  }, [measure, document]);

  return (
    <div className="space-y-3">
      {blockedImages > 0 && !allowRemote ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-muted/50 px-3 py-2 text-[12px] text-muted-foreground">
          <ImageOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">Pictures from the web are hidden. Loading them tells the sender you opened this.</span>
          <button type="button" onClick={onAllow} className="font-medium text-foreground underline-offset-2 hover:underline">Show pictures</button>
        </div>
      ) : null}
      {/* The letter itself: a white sheet in both themes, since mail is written for white paper. */}
      <div className="overflow-hidden rounded-lg border border-border bg-white">
        <iframe
          ref={frame}
          title="Message"
          srcDoc={document}
          sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
          referrerPolicy="no-referrer"
          className="block w-full border-0"
          style={{ height }}
        />
      </div>
    </div>
  );
}
