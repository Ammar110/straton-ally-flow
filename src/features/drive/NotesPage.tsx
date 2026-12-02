import { useEffect, useState, type FormEvent } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { Pencil, Plus, StickyNote, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { useDirectory } from '@/features/chat/api';
import { useDrive, useNoteMutations, useNotes } from './api';
import { EmptyState, RowSkeleton } from './components/bits';
import { EditLockBanner, LockedDrive } from './components/DriveLock';
import { ConfirmDialog, errorText } from './components/dialogs';
import { NOTE_COLORS, canEdit as roleCanEdit } from './lib';
import type { DriveNote, NoteColor } from './types';

const CARD: Record<NoteColor, string> = {
  yellow: 'border-amber-500/30 bg-amber-500/10',
  blue: 'border-blue-500/30 bg-blue-500/10',
  green: 'border-green-500/30 bg-green-500/10',
  pink: 'border-rose-500/30 bg-rose-500/10',
  violet: 'border-violet-500/30 bg-violet-500/10',
};
const DOT: Record<NoteColor, string> = { yellow: 'bg-amber-400', blue: 'bg-blue-500', green: 'bg-green-500', pink: 'bg-rose-500', violet: 'bg-violet-500' };

function NoteDialog({ driveId, note, onClose }: { driveId: string; note: DriveNote | null; onClose: () => void }) {
  const { save } = useNoteMutations(driveId);
  const [title, setTitle] = useState(note?.title ?? '');
  const [body, setBody] = useState(note?.body ?? '');
  const [color, setColor] = useState<NoteColor>(note?.color ?? 'yellow');
  const finalTitle = title.trim() || body.trim().slice(0, 40).trim();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!finalTitle || save.isPending) return;
    save.mutate({ id: note?.id, title: finalTitle, body: body.trim(), color }, { onSuccess: onClose, onError: (err) => toast.error(errorText(err)) });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{note ? 'Edit note' : 'New note'}</DialogTitle>
          <DialogDescription>Everyone with access to this drive can read it.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="note-title">Title</Label>
            <Input id="note-title" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="note-body">Note</Label>
            <Textarea id="note-body" rows={8} value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} />
          </div>
          <div className="flex gap-1.5" role="radiogroup" aria-label="Color">
            {NOTE_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                aria-label={c}
                onClick={() => setColor(c)}
                className={cn('h-6 w-6 rounded-md ring-offset-2 ring-offset-background', DOT[c], color === c && 'ring-2 ring-ring')}
              />
            ))}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>Cancel</Button>
            <Button type="submit" size="sm" disabled={!finalTitle || save.isPending}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function DriveNotesPage() {
  const { driveId = '' } = useParams();
  const { drive, isLoading: driveLoading } = useDrive(driveId);
  // Locked notes read as none at all: don't keep that answer.
  const { data: notes = [], isLoading, isError, refetch } = useNotes(driveId, Boolean(drive?.my_role));
  const { remove } = useNoteMutations(driveId);
  const { byId } = useDirectory();
  const [editing, setEditing] = useState<DriveNote | 'new' | null>(null);
  const [deleting, setDeleting] = useState<DriveNote | null>(null);
  const canEdit = roleCanEdit(drive?.my_role);
  const [searchParams] = useSearchParams();
  const linkedNoteId = searchParams.get('note');

  // A "?note=" link from chat brings that note into view and marks it.
  useEffect(() => {
    if (!linkedNoteId) return;
    document.getElementById(`note-${linkedNoteId}`)?.scrollIntoView({ block: 'center' });
  }, [linkedNoteId, notes.length]);

  if (driveLoading || isLoading) return <div className="page"><RowSkeleton /></div>;
  if (!drive) return <div className="page"><EmptyState icon={StickyNote} title="This drive isn't available">You may not have access, or it no longer exists.</EmptyState></div>;
  if (drive.locked && drive.password_scope === 'open') return <LockedDrive drive={drive} />;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h2 className="page-title">Notes</h2>
          <p className="page-subtitle">Shared with everyone in {drive.name}.</p>
        </div>
        {canEdit ? (
          <Button size="sm" className="gap-1.5" onClick={() => setEditing('new')}>
            <Plus className="h-4 w-4" /> New note
          </Button>
        ) : null}
      </div>
      <EditLockBanner drive={drive} />
      {isError ? (
        <EmptyState icon={StickyNote} title="Notes couldn't be loaded" action={<Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button>} />
      ) : notes.length === 0 ? (
        <EmptyState icon={StickyNote} title="No notes yet" />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {notes.map((n) => (
            <li
              key={n.id}
              id={`note-${n.id}`}
              className={cn('flex scroll-mt-24 flex-col rounded-lg border p-4', CARD[n.color], linkedNoteId === n.id && 'ring-2 ring-primary')}
            >
              <div className="flex items-start gap-1">
                <h3 className="min-w-0 flex-1 break-words text-[14px] font-semibold">{n.title}</h3>
                {canEdit ? (
                  <>
                    <button type="button" aria-label={`Edit ${n.title}`} onClick={() => setEditing(n)} className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-foreground/10">
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label={`Delete ${n.title}`} onClick={() => setDeleting(n)} className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-foreground/10">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </>
                ) : null}
              </div>
              <p className="mt-1 flex-1 whitespace-pre-wrap break-words text-[13px]">{n.body}</p>
              <p className="mt-3 text-[11px] text-muted-foreground">
                {byId.get(n.created_by ?? '')?.full_name ?? n.created_by_name ?? 'Former member'} · {format(parseISO(n.updated_at), 'd MMM yyyy')}
              </p>
            </li>
          ))}
        </ul>
      )}
      {editing ? <NoteDialog driveId={driveId} note={editing === 'new' ? null : editing} onClose={() => setEditing(null)} /> : null}
      {deleting ? (
        <ConfirmDialog title={`Delete ${deleting.title}?`} action="Delete note" onClose={() => setDeleting(null)} onConfirm={() => remove.mutateAsync(deleting.id)}>
          Notes don't go to the trash. This can't be undone.
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
