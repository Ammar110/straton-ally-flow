import { useParams } from 'react-router-dom';
import { formatDistanceToNow, parseISO } from 'date-fns';
import { RotateCcw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { useDirectory } from '@/features/chat/api';
import { useDrive, useEmptyTrash, useItemMutations, useTrash } from './api';
import { EmptyState, ItemIcon, RowSkeleton } from './components/bits';
import { LockedDrive } from './components/DriveLock';
import { errorText } from './components/dialogs';
import { canEdit, canManage, formatSize } from './lib';
import { usePermissions } from '@/hooks/usePermissions';

export default function DriveTrashPage() {
  const { driveId = '' } = useParams();
  const { user } = useAuth();
  const { role } = usePermissions();
  const { byId } = useDirectory();
  const { drive, isLoading: driveLoading } = useDrive(driveId);
  const allowed = canEdit(drive?.my_role);
  const { data: items = [], isLoading, isError, refetch } = useTrash(driveId, allowed);
  const { restore } = useItemMutations(driveId);
  const emptyTrash = useEmptyTrash(driveId);

  if (driveLoading || (allowed && isLoading)) return <div className="page"><RowSkeleton /></div>;
  if (drive?.locked && drive.password_scope === 'open') return <LockedDrive drive={drive} />;
  if (drive?.locked && drive.password_scope === 'edit') {
    return <LockedDrive drive={drive} message="Enter the department password to unlock editing and view or restore items in trash." />;
  }
  if (!allowed) return <div className="page"><EmptyState icon={Trash2} title="This trash isn't available">Only people who can edit the drive see its trash.</EmptyState></div>;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h2 className="page-title">Trash</h2>
          <p className="page-subtitle">Deleted from {drive?.name}. Items are removed permanently after the trash period.</p>
        </div>
        {role === 'admin' && items.length > 0 ? (
          <Button
            variant="outline"
            size="sm"
            className="text-destructive"
            disabled={emptyTrash.isPending}
            onClick={() => {
              if (!confirm(`Permanently remove everything in ${drive?.name ?? 'this drive'} trash? This cannot be undone.`)) return;
              emptyTrash.mutate(undefined, {
                onSuccess: ({ queued }) => toast.success(queued > 0 ? `${queued} ${queued === 1 ? 'item is' : 'items are'} being removed permanently` : 'The trash is already empty'),
                onError: (error) => toast.error(errorText(error)),
              });
            }}
          >
            {emptyTrash.isPending ? 'Emptying…' : 'Empty trash'}
          </Button>
        ) : null}
      </div>
      {isError ? (
        <EmptyState icon={Trash2} title="The trash couldn't be loaded" action={<Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button>} />
      ) : items.length === 0 ? (
        <EmptyState icon={Trash2} title="The trash is empty" />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {items.map((item) => (
            <li key={`${item.kind}:${item.id}`} className="flex items-center gap-3 px-3 py-2">
              <ItemIcon kind={item.kind} name={item.name} mime={item.mime_type} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px]">{item.name}</span>
                <span className="block truncate text-[12px] text-muted-foreground">
                  {byId.get(item.deleted_by ?? '')?.full_name ?? 'Former member'}, {formatDistanceToNow(parseISO(item.deleted_at), { addSuffix: true })}
                  {item.size_bytes ? ` · ${formatSize(item.size_bytes)}` : ''}
                </span>
              </span>
              {canManage(drive?.my_role) || item.deleted_by === user?.id ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  disabled={restore.isPending}
                  onClick={() =>
                    restore.mutate(
                      { kind: item.kind, id: item.id },
                      { onError: (e) => toast.error(errorText(e)), onSuccess: () => toast.success(`${item.name} restored`) },
                    )
                  }
                >
                  <RotateCcw className="h-4 w-4" /> Restore
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
