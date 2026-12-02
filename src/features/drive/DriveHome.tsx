import { useDeferredValue, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Building2, HardDrive, History, LockKeyhole, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { usePermissions } from '@/hooks/usePermissions';
import { useDriveSearch, useDriveStatus, useDriveUnreadActivity, useDrives } from './api';
import { EmptyState, ItemIcon, RowSkeleton } from './components/bits';
import { NewDriveDialog } from './components/dialogs';
import { PreviewDialog, type PreviewFile } from './components/PreviewDialog';
import { ROLE_LABEL, driveHref, formatSize } from './lib';
import type { Drive } from './types';

function SearchResults({ query, drives }: { query: string; drives: Drive[] }) {
  const { data: hits = [], isLoading, isError } = useDriveSearch(query);
  const [preview, setPreview] = useState<PreviewFile | null>(null);
  const names = new Map(drives.map((d) => [d.id, d.name]));
  const rowClass = 'flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none';

  if (isLoading) return <RowSkeleton />;
  if (isError) return <EmptyState icon={Search} title="Search didn't work">Try again in a moment.</EmptyState>;
  if (hits.length === 0) return <EmptyState icon={Search} title="Nothing found">No file or folder name contains "{query.trim()}".</EmptyState>;
  return (
    <>
      <ul className="divide-y divide-border rounded-lg border border-border bg-card">
        {hits.map((h) => {
          const content = (
            <>
              <ItemIcon kind={h.kind} name={h.name} mime={h.mime_type} />
              <span className="min-w-0 flex-1 truncate text-[13px]">{h.name}</span>
              <span className="hidden truncate text-[12px] text-muted-foreground sm:block">{names.get(h.drive_id)}</span>
              {h.kind === 'file' ? <span className="w-20 text-right text-[12px] tabular-nums text-muted-foreground">{formatSize(h.size_bytes)}</span> : <span className="w-20" />}
            </>
          );
          return (
            <li key={`${h.kind}:${h.id}`} className="flex items-center">
              {h.kind === 'folder' ? (
                <Link to={driveHref(h.drive_id, h.id)} className={rowClass}>
                  {content}
                </Link>
              ) : (
                <>
                  <button type="button" onClick={() => setPreview(h)} className={rowClass}>
                    {content}
                  </button>
                  <Link to={driveHref(h.drive_id, h.parent_id)} className="shrink-0 px-3 text-[12px] text-primary hover:underline">
                    Show in folder
                  </Link>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {preview ? <PreviewDialog file={preview} onClose={() => setPreview(null)} /> : null}
    </>
  );
}

export default function DriveHome() {
  const { can } = usePermissions();
  const { data: drives = [], isLoading, isError, refetch } = useDrives();
  const { data: unreadActivity = [] } = useDriveUnreadActivity();
  const [newOpen, setNewOpen] = useState(false);
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query);
  const canCreate = can('drive.create');
  const status = useDriveStatus();
  const disconnected = status.isError || status.data?.connected === false;
  const companyDrive = drives.find((d) => d.is_company);
  const showOldDriveHint = status.data?.connected === true && can('settings.manage') && companyDrive && Number(companyDrive.file_count) === 0;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h2 className="page-title">Drive</h2>
          <p className="page-subtitle">Company and team files in one place.</p>
        </div>
        {canCreate ? (
          <Button size="sm" className="gap-1.5" onClick={() => setNewOpen(true)}>
            <Plus className="h-4 w-4" /> New drive
          </Button>
        ) : null}
      </div>
      {disconnected && can('settings.manage') ? (
        <div role="alert" className="mb-5 flex items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-[13px]">
          <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden />
          <span className="min-w-0 flex-1">File storage isn't connected, so nobody can upload files in Flow.</span>
          <Button asChild variant="outline" size="sm" className="h-7">
            <Link to="/drive/setup">Connect Telegram</Link>
          </Button>
        </div>
      ) : showOldDriveHint ? (
        <div className="mb-5 flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-[13px]">
          <History className="h-4 w-4 shrink-0 text-primary" aria-hidden />
          <span className="min-w-0 flex-1">Migrating from the previous TelegramDrive? Flow can find and import those files from Saved Messages.</span>
          <Button asChild variant="outline" size="sm" className="h-7">
            <Link to="/drive/setup">Find old files</Link>
          </Button>
        </div>
      ) : null}
      <div className="relative mb-5 max-w-md">
        <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search all your drives" aria-label="Search all your drives" className="h-9 pl-8" />
      </div>

      {search.trim().length >= 2 ? (
        <SearchResults query={search} drives={drives} />
      ) : isLoading ? (
        <RowSkeleton />
      ) : isError ? (
        <EmptyState icon={HardDrive} title="Drives couldn't be loaded" action={<Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button>} />
      ) : drives.length === 0 ? (
        <EmptyState icon={HardDrive} title="No drives yet">You haven't been added to a drive. Ask your manager to add you.</EmptyState>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {drives.map((d) => {
            const Icon = d.is_company ? Building2 : HardDrive;
            return (
              <Link
                key={d.id}
                to={driveHref(d.id)}
                className="rounded-lg border border-border bg-card p-4 transition-colors hover:border-foreground/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex items-center gap-2">
                  <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                  <span className="truncate text-[14px] font-semibold">{d.name}</span>
                  <span className="ml-auto inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                    {d.locked ? <LockKeyhole className="h-3 w-3" aria-hidden /> : null}
                    {d.locked && !d.my_role ? 'Locked' : ROLE_LABEL[d.my_role!]}
                  </span>
                </div>
                <p className="mt-1.5 line-clamp-2 min-h-[36px] text-[12px] text-muted-foreground">{d.description || 'No description'}</p>
                <p className="mt-2 text-[11px] text-muted-foreground">
                  {d.file_count} {Number(d.file_count) === 1 ? 'file' : 'files'} · {formatSize(Number(d.size_bytes))}
                </p>
                {unreadActivity.find((entry) => entry.drive_id === d.id)?.unread_count ? <p className="mt-2 inline-flex rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">{unreadActivity.find((entry) => entry.drive_id === d.id)?.unread_count} new updates · Open Activity to review</p> : null}
              </Link>
            );
          })}
        </div>
      )}
      {canCreate ? <NewDriveDialog open={newOpen} onOpenChange={setNewOpen} /> : null}
    </div>
  );
}
