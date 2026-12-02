import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ChevronLeft, ChevronRight, Download, FileText, Loader2, Minus, Plus, RotateCcw, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { AttachmentLink } from '@/features/drive/attachments';
import { useFileLink } from '../api';
import type { Attachment } from '../types';
import { formatBytes } from '../format';
import { DocxPreview } from './DocxPreview';
import { SheetPreview, csvSheet, xlsxSheets, type Sheet } from './SheetPreview';

const TEXT_LIMIT = 512 * 1024;
const OFFICE_LIMIT = 25 * 1024 * 1024;
const TEXT_EXTENSIONS = /\.(txt|md|csv|log|json|xml|yaml|yml|ts|tsx|js|jsx|css|html|sql)$/i;
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

export type PreviewableFile = Pick<Attachment, 'file_name' | 'mime_type' | 'size_bytes' | 'storage_path'>;
type UseLink = (path: string) => { data?: AttachmentLink | null; isLoading: boolean; error: unknown };

export type PreviewKind = 'image' | 'pdf' | 'docx' | 'sheet' | 'video' | 'audio' | 'text' | 'other';

export function previewKind(file: PreviewableFile): PreviewKind {
  const mime = file.mime_type?.toLowerCase() ?? '';
  const name = file.file_name;
  if (/\.docx$/i.test(name) || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
  if (/\.(xlsx|xlsm|csv|tsv)$/i.test(name) || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' || mime === 'text/csv') return 'sheet';
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  // SVG can carry scripts and is never shown.
  if (mime === 'image/svg+xml' || /\.svg$/i.test(name)) return 'other';
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(name)) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('text/') || TEXT_EXTENSIONS.test(name)) return 'text';
  return 'other';
}

interface ChatFilePreviewProps {
  /** One file, or several to step through with `files` and `startIndex`. */
  file?: PreviewableFile;
  files?: PreviewableFile[];
  startIndex?: number;
  /** Who sent it and when. */
  author?: ReactNode;
  caption?: string;
  useLink?: UseLink;
  onClose: () => void;
}

/** A file shown over the whole of Flow, without leaving the conversation. */
export function ChatFilePreview({ file, files, startIndex = 0, author, caption, useLink = useFileLink, onClose }: ChatFilePreviewProps) {
  const list = files ?? (file ? [file] : []);
  const [index, setIndex] = useState(Math.min(Math.max(startIndex, 0), Math.max(list.length - 1, 0)));
  const current = list[Math.min(index, list.length - 1)];
  const several = list.length > 1;
  const step = (by: number) => setIndex((i) => (i + by + list.length) % list.length);
  if (!current) return null;

  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm animate-in fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-50 flex flex-col text-white outline-none animate-in fade-in-0"
          // React passes events on to the message this belongs to: a file dropped here is not for the conversation.
          onDragEnter={(e) => e.stopPropagation()}
          onDragOver={(e) => e.stopPropagation()}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onKeyDown={(e) => {
            if (!several || (e.target instanceof HTMLElement && /^(VIDEO|AUDIO|INPUT)$/.test(e.target.tagName))) return;
            if (e.key === 'ArrowLeft') step(-1);
            if (e.key === 'ArrowRight') step(1);
          }}
        >
          <Viewer key={`${current.storage_path}:${index}`} file={current} author={author} caption={caption} useLink={useLink} position={several ? `${index + 1} of ${list.length}` : null} onClose={onClose} />
          {several ? (
            <>
              <Arrow label="Previous file" side="left" onClick={() => step(-1)} />
              <Arrow label="Next file" side="right" onClick={() => step(1)} />
            </>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function Arrow({ label, side, onClick }: { label: string; side: 'left' | 'right'; onClick: () => void }) {
  const Icon = side === 'left' ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={cn(
        'absolute top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 transition hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70',
        side === 'left' ? 'left-3' : 'right-3',
      )}
    >
      <Icon className="h-6 w-6" aria-hidden />
    </button>
  );
}

function BarButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-9 min-w-9 items-center justify-center gap-1.5 rounded-lg px-2 text-[13px] text-white/80 transition hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-40"
    >
      {children}
    </button>
  );
}

function Viewer({ file, author, caption, useLink, position, onClose }: { file: PreviewableFile; author?: ReactNode; caption?: string; useLink: UseLink; position: string | null; onClose: () => void }) {
  const { data: link, isLoading, error } = useLink(file.storage_path);
  const kind = previewKind(file);
  const [zoom, setZoom] = useState(1);
  const [broken, setBroken] = useState(false);

  const download = () => {
    if (!link?.download) return;
    const anchor = document.createElement('a');
    anchor.href = link.download;
    anchor.download = file.file_name;
    anchor.rel = 'noopener noreferrer';
    anchor.click();
  };
  const change = useCallback(
    (by: 1 | -1) => setZoom((z) => (by > 0 ? ZOOM_STEPS.find((s) => s > z) : [...ZOOM_STEPS].reverse().find((s) => s < z)) ?? z),
    [],
  );

  return (
    <>
      <header className="flex h-16 shrink-0 items-center gap-3 border-b border-white/10 bg-black/40 px-4">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {author ?? (
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/10">
              <FileText className="h-5 w-5" aria-hidden />
            </span>
          )}
          <div className="min-w-0">
            <DialogPrimitive.Title className="truncate text-[14px] font-semibold">{file.file_name}</DialogPrimitive.Title>
            <p className="truncate text-[12px] text-white/60">{[caption, formatBytes(file.size_bytes), position].filter(Boolean).join(' · ')}</p>
          </div>
        </div>
        {kind === 'image' && link?.url && !broken ? (
          <div className="hidden items-center sm:flex">
            <BarButton label="Zoom out" disabled={zoom <= ZOOM_STEPS[0]} onClick={() => change(-1)}>
              <Minus className="h-4 w-4" />
            </BarButton>
            <span className="w-12 text-center text-[12px] tabular-nums text-white/70">{Math.round(zoom * 100)}%</span>
            <BarButton label="Zoom in" disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} onClick={() => change(1)}>
              <Plus className="h-4 w-4" />
            </BarButton>
            <BarButton label="Fit to screen" disabled={zoom === 1} onClick={() => setZoom(1)}>
              <RotateCcw className="h-4 w-4" />
            </BarButton>
          </div>
        ) : null}
        <BarButton label="Download" disabled={!link?.download} onClick={download}>
          <Download className="h-4 w-4" /> <span className="hidden sm:inline">Download</span>
        </BarButton>
        <DialogPrimitive.Close asChild>
          <button
            type="button"
            aria-label="Close preview"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-white/80 transition hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            <X className="h-5 w-5" />
          </button>
        </DialogPrimitive.Close>
      </header>
      <div className="flex min-h-0 flex-1 flex-col" onClick={(e) => e.target === e.currentTarget && onClose()}>
        {isLoading ? (
          <Loading>Preparing preview…</Loading>
        ) : error ? (
          <Problem file={file}>Preview unavailable. Download the file to open it.</Problem>
        ) : !link?.url ? (
          <Problem file={file}>File unavailable.</Problem>
        ) : broken ? (
          <Problem file={file}>The preview could not be loaded. Download the file to open it.</Problem>
        ) : kind === 'image' ? (
          <ImageView url={link.url} name={file.file_name} zoom={zoom} onZoom={change} onToggle={() => setZoom((z) => (z === 1 ? 2 : 1))} onBroken={() => setBroken(true)} onClose={onClose} />
        ) : kind === 'pdf' ? (
          <iframe src={link.url} title={`Preview of ${file.file_name}`} className="mx-auto h-full w-full max-w-6xl border-0 bg-white" />
        ) : kind === 'video' ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
            <video src={link.url} controls autoPlay onError={() => setBroken(true)} className="max-h-full max-w-full rounded-lg bg-black" />
          </div>
        ) : kind === 'audio' ? (
          <div className="flex min-h-0 flex-1 items-center justify-center p-4" onClick={(e) => e.target === e.currentTarget && onClose()}>
            <audio src={link.url} controls onError={() => setBroken(true)} className="w-full max-w-xl" />
          </div>
        ) : kind === 'docx' ? (
          <DocxView url={link.url} file={file} />
        ) : kind === 'sheet' ? (
          <SheetView url={link.url} file={file} />
        ) : kind === 'text' ? (
          <TextView url={link.url} file={file} />
        ) : (
          <Problem file={file}>This file type has no preview. Download it to open it.</Problem>
        )}
      </div>
    </>
  );
}

function Loading({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 items-center justify-center gap-2 text-sm text-white/70">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {children}
    </div>
  );
}

function Problem({ file, children }: { file: PreviewableFile; children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
      <span className="flex h-20 w-20 items-center justify-center rounded-2xl bg-white/10 text-[13px] font-semibold uppercase text-white/80">
        {/\.([a-z0-9]{1,5})$/i.exec(file.file_name)?.[1] ?? <FileText className="h-8 w-8" aria-hidden />}
      </span>
      <p role="alert" className="max-w-sm text-sm text-white/75">
        {children}
      </p>
    </div>
  );
}

function ImageView({ url, name, zoom, onZoom, onToggle, onBroken, onClose }: { url: string; name: string; zoom: number; onZoom: (by: 1 | -1) => void; onToggle: () => void; onBroken: () => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [space, setSpace] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSpace({ width: el.clientWidth, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Not a React handler: those can't stop the browser from zooming the whole page.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let last = 0;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (e.timeStamp - last < 120) return;
      last = e.timeStamp;
      onZoom(e.deltaY < 0 ? 1 : -1);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [onZoom]);

  // 100% is as large as fits, but a small screenshot is not blown up.
  const fit = size && space.width ? Math.min(1, (space.width - 32) / size.width, (space.height - 32) / size.height) : null;

  return (
    <div
      ref={box}
      className={cn('min-h-0 flex-1 overflow-auto', zoom > 1 && 'cursor-grab active:cursor-grabbing')}
      onPointerDown={(e) => {
        if (zoom <= 1 || e.pointerType === 'touch' || !box.current) return;
        drag.current = { x: e.clientX, y: e.clientY, left: box.current.scrollLeft, top: box.current.scrollTop, moved: false };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || !box.current) return;
        if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) d.moved = true;
        box.current.scrollLeft = d.left - (e.clientX - d.x);
        box.current.scrollTop = d.top - (e.clientY - d.y);
      }}
      onPointerUp={() => (drag.current = drag.current?.moved ? drag.current : null)}
      onPointerLeave={() => (drag.current = null)}
      onClick={(e) => {
        const dragged = drag.current?.moved;
        drag.current = null;
        if (!dragged && !(e.target instanceof HTMLImageElement)) onClose();
      }}
    >
      <div className="flex min-h-full w-max min-w-full items-center justify-center p-4">
        <img
          src={url}
          alt={name}
          draggable={false}
          onLoad={(e) => setSize({ width: e.currentTarget.naturalWidth || 1, height: e.currentTarget.naturalHeight || 1 })}
          onError={onBroken}
          onDoubleClick={onToggle}
          style={size && fit ? { width: size.width * fit * zoom, height: size.height * fit * zoom, maxWidth: 'none' } : undefined}
          className={cn('rounded-md bg-white/5 shadow-2xl', !fit && 'max-h-[80vh] max-w-[92vw] object-contain')}
        />
      </div>
    </div>
  );
}

/** The whole file, up to a size a browser can lay out comfortably. */
function useFileBytes(url: string, size: number | null | undefined) {
  const [data, setData] = useState<ArrayBuffer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setProblem(null);
    void (async () => {
      try {
        if ((size ?? 0) > OFFICE_LIMIT) throw new Error('This file is too large to preview. Download it to open it.');
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error('Could not load the file.');
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > OFFICE_LIMIT) throw new Error('This file is too large to preview. Download it to open it.');
        if (!controller.signal.aborted) setData(buffer);
      } catch (cause) {
        if (!controller.signal.aborted) setProblem(cause instanceof Error ? cause.message : 'Preview unavailable.');
      }
    })();
    return () => controller.abort();
  }, [url, size]);
  return { data, problem, setProblem };
}

function DocxView({ url, file }: { url: string; file: PreviewableFile }) {
  const { data, problem, setProblem } = useFileBytes(url, file.size_bytes);
  if (problem) return <Problem file={file}>{problem}</Problem>;
  if (!data) return <Loading>Loading document…</Loading>;
  return <DocxPreview data={data} name={file.file_name} onProblem={setProblem} />;
}

function SheetView({ url, file }: { url: string; file: PreviewableFile }) {
  const { data, problem, setProblem } = useFileBytes(url, file.size_bytes);
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  useEffect(() => {
    if (!data) return;
    let cancelled = false;
    setSheets(null);
    const csv = /\.(csv|tsv)$/i.test(file.file_name) || /csv|tab-separated/i.test(file.mime_type ?? '');
    (csv ? Promise.resolve([csvSheet(new TextDecoder().decode(data), file.file_name)]) : xlsxSheets(data))
      .then((result) => { if (!cancelled) setSheets(result); })
      .catch((cause) => { if (!cancelled) setProblem(cause instanceof Error ? `This spreadsheet could not be shown (${cause.message}). Download it to open it.` : 'Preview unavailable.'); });
    return () => { cancelled = true; };
  }, [data, file.file_name, file.mime_type, setProblem]);
  if (problem) return <Problem file={file}>{problem}</Problem>;
  if (!sheets) return <Loading>Loading spreadsheet…</Loading>;
  return <SheetPreview sheets={sheets} />;
}

function TextView({ url, file }: { url: string; file: PreviewableFile }) {
  const [content, setContent] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setContent(null);
    setProblem(null);
    void (async () => {
      try {
        const response = await fetch(url, { headers: { Range: `bytes=0-${TEXT_LIMIT - 1}` }, signal: controller.signal });
        if (!response.ok) throw new Error('Could not load the text preview.');
        const reader = response.body?.getReader();
        if (!reader) throw new Error('Could not read this file.');
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (total < TEXT_LIMIT) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value.subarray(0, TEXT_LIMIT - total));
          total += value.length;
          if (total >= TEXT_LIMIT) {
            await reader.cancel();
            break;
          }
        }
        const bytes = new Uint8Array(Math.min(total, TEXT_LIMIT));
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        const remoteTotal = Number(/\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1] ?? file.size_bytes ?? 0);
        if (controller.signal.aborted) return;
        setTruncated(remoteTotal > TEXT_LIMIT || total > TEXT_LIMIT);
        setContent(new TextDecoder().decode(bytes));
      } catch (cause) {
        if (!controller.signal.aborted) setProblem(cause instanceof Error ? cause.message : 'Preview unavailable.');
      }
    })();
    return () => controller.abort();
  }, [url, file.size_bytes]);
  if (problem) return <Problem file={file}>{problem}</Problem>;
  if (content === null) return <Loading>Loading preview…</Loading>;
  return (
    <div className="min-h-0 flex-1 overflow-auto px-4 py-6">
      <div className="mx-auto max-w-4xl rounded-lg bg-card text-card-foreground shadow-2xl">
        <pre className="whitespace-pre-wrap break-words p-5 font-mono text-xs leading-5">{content}</pre>
        {truncated ? <p className="border-t border-border p-3 text-xs text-muted-foreground">Showing the first 512 KB. Download for the full file.</p> : null}
      </div>
    </div>
  );
}
