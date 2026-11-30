import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, RotateCw, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { supabase } from '@/integrations/supabase/client';
import { useRefreshDrive } from '../api';
import { formatSize } from '../lib';
import { uploads, useUploads, type UploadTask } from '../uploads';

const isActive = (task: UploadTask) => task.state !== 'done' && task.state !== 'error';

// On every page, FlowMath and FlowPay included: ask before closing the tab mid-upload.
window.addEventListener('beforeunload', (e) => {
  if (uploads.getTasks().some(isActive)) e.preventDefault();
});

// Never continue someone's uploads under another login.
let owner: string | null = null;
supabase.auth.onAuthStateChange((event) => {
  if (event !== 'SIGNED_OUT') return;
  owner = null;
  uploads.reset();
});

function label(task: UploadTask) {
  switch (task.state) {
    case 'queued':
      return 'Waiting';
    case 'retrying':
      return 'Connection problem, retrying…';
    case 'saving':
      return 'Saving…';
    case 'done':
      return formatSize(task.size);
    case 'error':
      return task.error ?? 'Upload failed';
    default:
      return `${formatSize(task.sent)} of ${formatSize(task.size)}${task.speed > 0 ? ` · ${formatSize(Math.round(task.speed))}/s` : ''}`;
  }
}

/** Stays mounted in the shell, so uploads are visible on every page. */
export default function UploadTray() {
  const tasks = useUploads();
  const { user } = useAuth();
  const refresh = useRefreshDrive();
  const [open, setOpen] = useState(true);
  const active = tasks.filter(isActive);
  const failed = tasks.filter((t) => t.state === 'error').length;

  useEffect(() => uploads.onDone((task) => refresh(task.driveId)));

  // The shell unmounts in FlowMath and FlowPay; uploads go on and only a different person clears them.
  const userId = user?.id;
  useEffect(() => {
    if (owner && userId && owner !== userId) uploads.reset();
    if (userId) owner = userId;
  }, [userId]);

  // Files may have finished while the shell was unmounted.
  useEffect(() => {
    new Set(uploads.getTasks().map((t) => t.driveId)).forEach(refresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const busy = active.length > 0;

  if (tasks.length === 0) return null;
  const title = busy
    ? `Uploading ${active.length} ${active.length === 1 ? 'file' : 'files'}`
    : failed > 0
      ? `${failed} ${failed === 1 ? 'upload' : 'uploads'} failed`
      : 'Uploads complete';

  return (
    <section
      aria-label="Uploads"
      className="fixed bottom-16 right-3 z-40 w-[min(360px,calc(100vw-1.5rem))] overflow-hidden rounded-lg border border-border bg-card shadow-lg md:bottom-4 md:right-4"
    >
      <div className="flex h-10 items-center gap-1 border-b border-border px-3">
        <p className="min-w-0 flex-1 truncate text-[13px] font-medium" role="status">
          {title}
        </p>
        <button
          type="button"
          aria-label={open ? 'Collapse uploads' : 'Expand uploads'}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-muted"
        >
          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
        </button>
        {!busy ? (
          <button
            type="button"
            aria-label="Close uploads"
            onClick={() => tasks.forEach((t) => uploads.remove(t.key))}
            className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-muted"
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>
      {open ? (
        <ul className="max-h-64 divide-y divide-border overflow-y-auto">
          {tasks.map((t) => (
            <li key={t.key} className="px-3 py-2">
              <div className="flex items-center gap-2">
                {t.state === 'done' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-label="Done" />
                ) : t.state === 'error' ? (
                  <AlertCircle className="h-4 w-4 shrink-0 text-destructive" aria-label="Failed" />
                ) : null}
                <span className="min-w-0 flex-1 truncate text-[13px]" title={t.name}>
                  {t.name}
                </span>
                {t.state === 'error' ? (
                  <button
                    type="button"
                    aria-label={`Retry ${t.name}`}
                    onClick={() => uploads.retry(t.key)}
                    className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-muted"
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                  </button>
                ) : null}
                {t.state !== 'saving' ? (
                  <button
                    type="button"
                    aria-label={t.state === 'done' || t.state === 'error' ? `Dismiss ${t.name}` : `Cancel ${t.name}`}
                    onClick={() => uploads.remove(t.key)}
                    className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-muted"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
              {t.state !== 'done' && t.state !== 'error' ? (
                <div
                  className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted"
                  role="progressbar"
                  aria-label={t.name}
                  aria-valuenow={Math.round((t.sent / t.size) * 100)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${(t.sent / t.size) * 100}%` }} />
                </div>
              ) : null}
              <p className={cn('mt-1 text-[11px]', t.state === 'error' ? 'text-destructive' : 'text-muted-foreground')}>{label(t)}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
