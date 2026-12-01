import { useEffect, useState } from 'react';
import { Download, FileText, Loader2 } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useFileLink } from '../api';
import type { Attachment } from '../types';
import { formatBytes } from '../format';

const TEXT_LIMIT = 512 * 1024;
const DOCX_LIMIT = 15 * 1024 * 1024;
const TEXT_EXTENSIONS = /\.(txt|md|csv|log|json|xml|yaml|yml|ts|tsx|js|jsx|css|html|sql)$/i;

export function ChatFilePreview({ file, onClose }: { file: Pick<Attachment, 'file_name' | 'mime_type' | 'size_bytes' | 'storage_path'>; onClose: () => void }) {
  const { data: link, isLoading, error } = useFileLink(file.storage_path);
  const [content, setContent] = useState<string | null>(null);
  const [contentError, setContentError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const mime = file.mime_type?.toLowerCase() ?? '';
  const isDocx = /\.docx$/i.test(file.file_name) || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const isPdf = mime === 'application/pdf' || /\.pdf$/i.test(file.file_name);
  const isText = mime.startsWith('text/') || TEXT_EXTENSIONS.test(file.file_name);
  const isImage = mime.startsWith('image/') && mime !== 'image/svg+xml';

  useEffect(() => {
    if (!link?.url || (!isText && !isDocx)) return;
    const controller = new AbortController();
    setContent(null);
    setContentError(null);
    void (async () => {
      try {
        if (isDocx) {
          if ((file.size_bytes ?? 0) > DOCX_LIMIT) throw new Error('This document is too large to preview. Download it to open it.');
          const response = await fetch(link.url, { signal: controller.signal });
          if (!response.ok) throw new Error('Could not load the document.');
          const buffer = await response.arrayBuffer();
          if (buffer.byteLength > DOCX_LIMIT) throw new Error('This document is too large to preview.');
          const [{ default: mammoth }, { default: DOMPurify }] = await Promise.all([import('mammoth/mammoth.browser'), import('dompurify')]);
          const converted = await mammoth.convertToHtml({ arrayBuffer: buffer });
          if (!controller.signal.aborted) setContent(DOMPurify.sanitize(converted.value));
        } else {
          const response = await fetch(link.url, { headers: { Range: `bytes=0-${TEXT_LIMIT - 1}` }, signal: controller.signal });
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
            if (total >= TEXT_LIMIT) { await reader.cancel(); break; }
          }
          const bytes = new Uint8Array(Math.min(total, TEXT_LIMIT));
          let offset = 0;
          for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
          const remoteTotal = Number(/\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1] ?? file.size_bytes ?? 0);
          if (!controller.signal.aborted) {
            setTruncated(remoteTotal > TEXT_LIMIT || total > TEXT_LIMIT);
            setContent(new TextDecoder().decode(bytes));
          }
        }
      } catch (cause) {
        if (!controller.signal.aborted) setContentError(cause instanceof Error ? cause.message : 'Preview unavailable.');
      }
    })();
    return () => controller.abort();
  }, [link?.url, isText, isDocx, file.size_bytes]);

  const download = () => {
    if (!link?.download) return;
    const anchor = document.createElement('a');
    anchor.href = link.download;
    anchor.download = file.file_name;
    anchor.rel = 'noopener noreferrer';
    anchor.click();
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex max-h-[92vh] w-[min(960px,95vw)] max-w-none flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b border-border px-5 py-4 pr-12">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><FileText className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1"><DialogTitle className="truncate text-sm">{file.file_name}</DialogTitle><DialogDescription className="text-xs">{formatBytes(file.size_bytes)}</DialogDescription></div>
            <Button variant="outline" size="sm" onClick={download} disabled={!link?.download}><Download className="mr-1.5 h-4 w-4" />Download</Button>
          </div>
        </DialogHeader>
        <div className="min-h-48 overflow-auto bg-muted/20">
          {isLoading ? <div className="flex h-52 items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Preparing preview…</div> :
            error || contentError ? <p role="alert" className="p-8 text-center text-sm text-muted-foreground">{contentError ?? 'Preview unavailable. Download the file to open it.'}</p> :
            !link?.url ? <p className="p-8 text-center text-sm text-muted-foreground">File unavailable.</p> :
            isPdf ? <iframe src={link.url} title={`Preview of ${file.file_name}`} className="h-[min(72vh,720px)] w-full border-0 bg-white" /> :
            isImage ? <img src={link.url} alt={file.file_name} className="mx-auto max-h-[72vh] object-contain" /> :
            mime.startsWith('video/') ? <video src={link.url} controls className="mx-auto max-h-[72vh] w-full bg-black" /> :
            mime.startsWith('audio/') ? <audio src={link.url} controls className="mx-auto my-16 w-[90%]" /> :
            (isDocx || isText) && content === null ? <div className="flex h-52 items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading preview…</div> :
            isDocx ? <article className="prose prose-sm dark:prose-invert mx-auto max-w-3xl px-6 py-5" dangerouslySetInnerHTML={{ __html: content ?? '' }} /> :
            isText ? <div><pre className="whitespace-pre-wrap break-words p-5 font-mono text-xs leading-5">{content}</pre>{truncated ? <p className="border-t p-3 text-xs text-muted-foreground">Showing the first 512 KB. Download for the full file.</p> : null}</div> :
            <p className="p-8 text-center text-sm text-muted-foreground">This file type has no preview. Download it to open it.</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
