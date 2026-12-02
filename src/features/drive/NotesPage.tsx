import { useDeferredValue, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { MessageCircle, Pencil, Plus, Search, StickyNote, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { useDirectory } from '@/features/chat/api';
import { useAuth } from '@/hooks/useAuth';
import { useDrive, useNoteCommentMutations, useNoteComments, useNoteMutations, useNotePreviews, useNoteSearch, useNotes } from './api';
import { useNotesRealtime } from './useNotesRealtime';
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

function NoteComments({ driveId, note, onClose }: { driveId: string; note: DriveNote; onClose: () => void }) {
  const { user } = useAuth();
  const { byId } = useDirectory();
  const { data: comments = [], isLoading } = useNoteComments(note.id);
  const { save, remove } = useNoteCommentMutations(driveId, note.id);
  const [body, setBody] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim() || save.isPending) return;
    try {
      await save.mutateAsync({ id: editingId ?? undefined, body: body.trim() });
      setBody(''); setEditingId(null);
    } catch (error) { toast.error(errorText(error)); }
  };
  return <Dialog open onOpenChange={(open) => !open && onClose()}>
    <DialogContent className="flex max-h-[min(80vh,760px)] flex-col sm:max-w-[540px]">
      <DialogHeader><DialogTitle className="break-words">{note.title}</DialogTitle><DialogDescription>Comments are visible to everyone with access to this drive.</DialogDescription></DialogHeader>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto py-2">
        {isLoading ? <p className="text-sm text-muted-foreground">Loading comments…</p> : comments.length === 0 ? <p className="rounded-lg border border-dashed p-5 text-center text-sm text-muted-foreground">No comments yet. Start the conversation.</p> : comments.map((comment) => <div key={comment.id} className="rounded-lg border bg-muted/20 p-3">
          <div className="flex items-center justify-between gap-2"><p className="text-xs font-semibold">{byId.get(comment.author_id)?.full_name ?? 'Former member'} <span className="font-normal text-muted-foreground">· {format(parseISO(comment.created_at), 'd MMM, h:mm a')}</span></p>
          {comment.author_id === user?.id ? <div className="flex gap-1"><button type="button" aria-label="Edit comment" onClick={() => { setEditingId(comment.id); setBody(comment.body); }} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"><Pencil className="h-3.5 w-3.5" /></button><button type="button" aria-label="Delete comment" onClick={() => remove.mutate(comment.id, { onError: (error) => toast.error(errorText(error)) })} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"><Trash2 className="h-3.5 w-3.5" /></button></div> : null}</div>
          <p className="mt-1 whitespace-pre-wrap break-words text-sm">{comment.body}</p>
        </div>)}
      </div>
      <form onSubmit={(event) => void submit(event)} className="space-y-2 border-t pt-3"><Label htmlFor="note-comment">{editingId ? 'Edit your comment' : 'Add a comment'}</Label><Textarea id="note-comment" value={body} onChange={(event) => setBody(event.target.value)} rows={3} maxLength={2000} placeholder="Share your thoughts…" /><div className="flex justify-end gap-2">{editingId ? <Button type="button" variant="ghost" size="sm" onClick={() => { setEditingId(null); setBody(''); }}>Cancel edit</Button> : null}<Button type="submit" size="sm" disabled={!body.trim() || save.isPending}>{editingId ? 'Save comment' : 'Post comment'}</Button></div></form>
    </DialogContent>
  </Dialog>;
}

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
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search.trim());
  const searching = deferredSearch.length >= 2;
  const noteSearch = useNoteSearch(driveId, deferredSearch, Boolean(drive?.my_role));
  const visibleNotes = searching ? noteSearch.data ?? [] : search.trim() ? notes.filter((note) => `${note.title} ${note.body}`.toLowerCase().includes(search.trim().toLowerCase())) : notes;
  const { data: previews = [] } = useNotePreviews(driveId, visibleNotes.map((note) => note.id), Boolean(drive?.my_role));
  const previewById = useMemo(() => new Map(previews.map((preview) => [preview.note_id, preview])), [previews]);
  const { remove } = useNoteMutations(driveId);
  const { user } = useAuth();
  const { byId } = useDirectory();
  const [editing, setEditing] = useState<DriveNote | 'new' | null>(null);
  const [deleting, setDeleting] = useState<DriveNote | null>(null);
  const [commenting, setCommenting] = useState<DriveNote | null>(null);
  const canEdit = roleCanEdit(drive?.my_role);
  useNotesRealtime(driveId, Boolean(drive?.my_role));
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
      <div className="relative mb-4 max-w-md"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden /><Input value={search} onChange={(event) => setSearch(event.target.value)} maxLength={100} placeholder="Search notes by title or content" aria-label="Search notes" className="pl-9 pr-9" />{search ? <button type="button" onClick={() => setSearch('')} aria-label="Clear note search" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted"><X className="h-4 w-4" /></button> : null}</div>
      {isError ? (
        <EmptyState icon={StickyNote} title="Notes couldn't be loaded" action={<Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button>} />
      ) : noteSearch.isError && searching ? <EmptyState icon={Search} title="Search failed" action={<Button variant="outline" size="sm" onClick={() => void noteSearch.refetch()}>Try again</Button>} />
      : (isLoading || (searching && noteSearch.isLoading)) ? <RowSkeleton />
      : visibleNotes.length === 0 ? (
        <EmptyState icon={search ? Search : StickyNote} title={search ? 'No matching notes' : 'No notes yet'} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {visibleNotes.map((n) => (
            <li
              key={n.id}
              id={`note-${n.id}`}
              className={cn('flex scroll-mt-24 flex-col rounded-lg border p-4', CARD[n.color], linkedNoteId === n.id && 'ring-2 ring-primary')}
            >
              <div className="flex items-start gap-1">
                <h3 className="min-w-0 flex-1 break-words text-[14px] font-semibold">{n.title}</h3>
                {canEdit && n.created_by === user?.id ? (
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
              <div className="mt-3 border-t border-current/10 pt-3">
                {previewById.get(n.id)?.comments.map((comment) => <div key={comment.id} className="mb-2 rounded-md bg-background/50 px-2.5 py-2 text-xs"><p className="font-semibold">{byId.get(comment.author_id)?.full_name ?? 'Former member'} <span className="font-normal text-muted-foreground">· {format(parseISO(comment.created_at), 'd MMM, h:mm a')}</span></p><p className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-foreground/80">{comment.body}</p></div>)}
                <button type="button" onClick={() => setCommenting(n)} className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-foreground/10 hover:text-foreground"><MessageCircle className="h-3.5 w-3.5" /> {previewById.get(n.id)?.comment_count ? `View all ${previewById.get(n.id)?.comment_count} comments` : 'Add a comment'}</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing ? <NoteDialog driveId={driveId} note={editing === 'new' ? null : editing} onClose={() => setEditing(null)} /> : null}
      {commenting ? <NoteComments driveId={driveId} note={commenting} onClose={() => setCommenting(null)} /> : null}
      {deleting ? (
        <ConfirmDialog title={`Delete ${deleting.title}?`} action="Delete note" onClose={() => setDeleting(null)} onConfirm={() => remove.mutateAsync(deleting.id)}>
          Notes don't go to the trash. This can't be undone.
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
