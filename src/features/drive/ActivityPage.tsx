import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { Activity, ArrowDownToLine, FilePlus2, FolderPlus, History, Link2, RotateCcw, StickyNote, Trash2, UserRound } from 'lucide-react';
import { useParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useDirectory } from '@/features/chat/api';
import { markDriveActivitySeen, useDrive, useDriveActivity } from './api';
import { EmptyState, RowSkeleton } from './components/bits';
import { LockedDrive } from './components/DriveLock';

const ACTIONS: Record<string, { text: string; icon: typeof Activity }> = {
  uploaded: { text: 'uploaded', icon: FilePlus2 }, folder_created: { text: 'created folder', icon: FolderPlus },
  note_created: { text: 'added note', icon: StickyNote },
  renamed: { text: 'renamed', icon: Activity }, moved: { text: 'moved', icon: Activity },
  trashed: { text: 'moved to trash', icon: Trash2 }, restored: { text: 'restored', icon: RotateCcw },
  purged: { text: 'permanently deleted', icon: Trash2 }, trash_emptied: { text: 'emptied the trash', icon: Trash2 }, shared: { text: 'created a share link for', icon: Link2 },
  share_revoked: { text: 'removed a share link for', icon: Link2 },
  downloaded: { text: 'downloaded', icon: ArrowDownToLine }, share_downloaded: { text: 'downloaded via share link', icon: ArrowDownToLine },
};

export default function DriveActivityPage() {
  const { driveId = '' } = useParams();
  const { drive, isLoading: driveLoading } = useDrive(driveId);
  const [page, setPage] = useState(0);
  const { data: rows = [], isLoading, isError, refetch } = useDriveActivity(driveId, page, Boolean(drive?.my_role));
  const { byId } = useDirectory();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (page === 0 && !isLoading && !isError && drive?.my_role && rows[0]) void markDriveActivitySeen(driveId, rows[0].created_at, queryClient).catch(() => {});
  }, [page, isLoading, isError, drive?.my_role, driveId, queryClient, rows]);
  if (driveLoading || isLoading) return <div className="page"><RowSkeleton /></div>;
  if (!drive) return <div className="page"><EmptyState icon={History} title="This drive isn't available" /></div>;
  if (drive.locked && drive.password_scope === 'open') return <LockedDrive drive={drive} />;
  return <div className="page mx-auto max-w-4xl">
    <div className="page-header"><div><h2 className="page-title">Activity</h2><p className="page-subtitle">A record of changes in {drive.name}.</p></div></div>
    {isError ? <EmptyState icon={History} title="Activity couldn't be loaded" action={<Button variant="outline" onClick={() => void refetch()}>Try again</Button>} />
      : rows.length === 0 && page === 0 ? <EmptyState icon={History} title="No activity yet">Uploads and file changes will appear here.</EmptyState>
      : <div className="overflow-hidden rounded-xl border bg-card">
        <ol className="divide-y">{rows.map((row) => {
          const action = ACTIONS[row.kind] ?? { text: row.kind.replaceAll('_', ' '), icon: Activity };
          const Icon = action.icon;
          const actor = row.actor_id ? byId.get(row.actor_id)?.full_name ?? 'Former member' : 'The system';
          return <li key={row.id} className="flex gap-3 px-4 py-3.5 sm:px-5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Icon className="h-4 w-4" aria-hidden /></div>
            <div className="min-w-0 flex-1"><p className="break-words text-sm"><span className="font-semibold">{actor}</span> {action.text} {row.item_name ? <span className="font-medium">{row.item_name}</span> : null}</p><time dateTime={row.created_at} className="mt-0.5 block text-xs text-muted-foreground">{format(parseISO(row.created_at), 'd MMM yyyy, h:mm a')}</time></div>
          </li>;
        })}</ol>
      </div>}
    <div className="mt-4 flex items-center justify-between"><Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</Button><span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><UserRound className="h-3.5 w-3.5" /> Page {page + 1}</span><Button size="sm" variant="outline" disabled={rows.length < 30} onClick={() => setPage((p) => p + 1)}>Next</Button></div>
  </div>;
}
