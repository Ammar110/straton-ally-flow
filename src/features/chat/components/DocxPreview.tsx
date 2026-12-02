import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';

/**
 * A Word document as Word lays it out: pages, fonts, colours, backgrounds,
 * tables, images, headers and footers. Drawn inside a frame where nothing in
 * the document can run, and whose styles can't reach the rest of Flow.
 */
export function DocxPreview({ data, name, onProblem }: { data: ArrayBuffer; name: string; onProblem: (message: string) => void }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const problem = useRef(onProblem);
  problem.current = onProblem;

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    let cancelled = false;
    let observer: ResizeObserver | null = null;
    setReady(false);

    const render = async () => {
      const doc = frame.contentDocument;
      if (!doc) throw new Error('Preview unavailable.');
      doc.open();
      doc.write(`<!doctype html><html><head><meta charset="utf-8"><style>
        html,body{margin:0;background:#3b3f46;}
        body{padding:0;}
        .docx-wrapper{background:transparent!important;padding:24px 12px 48px!important;transform-origin:top center;}
        .docx-wrapper>section.docx{box-shadow:0 12px 40px rgb(0 0 0 / .45);margin:0 auto 24px!important;}
        a{cursor:pointer;}
      </style></head><body></body></html>`);
      doc.close();
      const { renderAsync } = await import('docx-preview');
      if (cancelled) return;
      await renderAsync(data, doc.body, doc.head, {
        inWrapper: true,
        breakPages: true,
        ignoreLastRenderedPageBreak: true,
        ignoreWidth: false,
        ignoreHeight: false,
        ignoreFonts: false,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        renderEndnotes: true,
        renderComments: false,
        renderChanges: false,
        // Embedded HTML is a way in for scripts and tracking pixels.
        renderAltChunks: false,
        useBase64URL: true,
        experimental: true,
      });
      if (cancelled) return;

      // Pages wider than the screen are shrunk to fit, as a phone's Word app does.
      const wrapper = doc.querySelector<HTMLElement>('.docx-wrapper');
      const fit = () => {
        if (!wrapper) return;
        const page = wrapper.querySelector<HTMLElement>('section.docx');
        const available = frame.clientWidth - 24;
        const width = page?.offsetWidth ?? 0;
        const scale = width > available && width > 0 ? available / width : 1;
        wrapper.style.zoom = scale < 1 ? String(scale) : '';
      };
      fit();
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(fit);
        observer.observe(frame);
      }

      // Links open beside Flow; nothing else in the document can navigate.
      doc.addEventListener('click', (event) => {
        const anchor = (event.target as Element | null)?.closest?.('a');
        if (!anchor) return;
        const href = anchor.getAttribute('href') ?? '';
        if (href.startsWith('#')) return;
        event.preventDefault();
        if (/^(https?:|mailto:)/i.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
      });
      setReady(true);
    };

    render().catch((cause) => {
      if (!cancelled) problem.current(cause instanceof Error && cause.message ? `This document could not be shown (${cause.message}). Download it to open it.` : 'This document could not be shown. Download it to open it.');
    });
    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [data]);

  return (
    <div className="relative min-h-0 flex-1">
      {ready ? null : (
        <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-white/70">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Laying out the pages…
        </div>
      )}
      <iframe
        ref={frameRef}
        title={`Preview of ${name}`}
        // No scripts. Same origin only so Flow can draw the pages into it.
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        className={`h-full w-full border-0 transition-opacity duration-200 ${ready ? 'opacity-100' : 'opacity-0'}`}
      />
    </div>
  );
}
