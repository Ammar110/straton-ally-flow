import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { downloadFile, getTicket, type Ticket } from '../server';
import { formatSize } from '../lib';
import { ItemIcon } from './bits';

export interface PreviewFile {
  id: string;
  name: string;
  mime_type: string | null;
  size_bytes: number | null;
}

/** Text previews show the start of the file only. */
const TEXT_LIMIT = 512 * 1024;

export async function startDownload(fileId: string) {
  try {
    await downloadFile(fileId);
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'Download failed');
  }
}

function TextPreview({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(url, { headers: { Range: `bytes=0-${TEXT_LIMIT - 1}` }, signal: controller.signal });
        if (!response.ok) throw new Error();
        const total = Number(/\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1] ?? 0);
        setTruncated(total > TEXT_LIMIT);
        setText(await response.text());
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    })();
    return () => controller.abort();
  }, [url]);
  if (failed) return <p className="p-6 text-[13px] text-muted-foreground">The preview couldn't be loaded. Download the file to open it.</p>;
  if (text === null) return <p className="p-6 text-[13px] text-muted-foreground">Loading preview…</p>;
  return (
    <div className="h-[65vh] overflow-auto">
      <pre className="whitespace-pre-wrap break-words p-4 font-mono text-[12px] leading-5">{text}</pre>
      {truncated ? <p className="border-t border-border p-3 text-[12px] text-muted-foreground">Only the beginning is shown. Download the file to see all of it.</p> : null}
    </div>
  );
}

function Body({ file, ticket }: { file: PreviewFile; ticket: Ticket }) {
  const [broken, setBroken] = useState(false);
  const type = ticket.type ?? '';
  const onError = () => setBroken(true);
  if (!broken) {
    if (type.startsWith('image/')) return <img src={ticket.url} alt={file.name} onError={onError} className="mx-auto max-h-[65vh] object-contain" />;
    if (type.startsWith('video/')) return <video src={ticket.url} controls onError={onError} className="mx-auto max-h-[65vh] w-full bg-black" />;
    if (type.startsWith('audio/')) return <audio src={ticket.url} controls onError={onError} className="my-10 w-full px-6" />;
    if (type === 'application/pdf') return <iframe src={ticket.url} title={file.name} className="h-[70vh] w-full border-0" />;
    if (type.startsWith('text/plain')) return <TextPreview url={ticket.url} />;
  }
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center">
      <ItemIcon kind="file" name={file.name} mime={file.mime_type} className="h-10 w-10" />
      <p className="text-[13px] text-muted-foreground">This file can't be previewed here. Download it to open it.</p>
    </div>
  );
}

export function PreviewDialog({ file, onClose }: { file: PreviewFile; onClose: () => void }) {
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setTicket(null);
    setError(null);
    getTicket(file.id, 'inline').then(
      (t) => current && setTicket(t),
      (e) => current && setError(e instanceof Error ? e.message : 'Preview failed'),
    );
    return () => {
      current = false;
    };
  }, [file.id]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-[min(960px,95vw)] gap-3 p-0">
        <DialogHeader className="border-b border-border px-4 py-3 pr-12">
          <div className="flex items-center gap-2">
            <ItemIcon kind="file" name={file.name} mime={file.mime_type} />
            <DialogTitle className="min-w-0 flex-1 truncate text-[14px]">{file.name}</DialogTitle>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => void startDownload(file.id)}>
              <Download className="h-4 w-4" /> Download
            </Button>
          </div>
          <DialogDescription className="sr-only">Preview, {formatSize(file.size_bytes)}</DialogDescription>
        </DialogHeader>
        <div className="overflow-hidden pb-3">
          {error ? (
            <p role="alert" className="px-4 py-16 text-center text-[13px] text-muted-foreground">
              {error}
            </p>
          ) : ticket ? (
            <Body key={ticket.url} file={file} ticket={ticket} />
          ) : (
            <p className="px-4 py-16 text-center text-[13px] text-muted-foreground">Loading preview…</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
