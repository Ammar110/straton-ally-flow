import { useMemo, useState } from 'react';
import { ChevronRight, FileText, Folder, FolderOpen, HardDrive, Loader2, StickyNote } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useDrives, useFiles, useFolders, useNotes } from '@/features/drive/api';
import { formatBytes } from '../format';

type DriveLinkTarget = { label: string; url: string };

/**
 * Pick something already on the shared drive and drop a link to its place in
 * Flow into the message. The file is not uploaded twice: the link opens the
 * drive at that folder, so everyone reads the same copy.
 */
export function AttachFromDriveDialog({
  open,
  onOpenChange,
  onInsert,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInsert: (target: DriveLinkTarget) => void;
}) {
  const drives = useDrives();
  const driveList = drives.data ?? [];
  const [driveId, setDriveId] = useState<string | null>(null);
  const [folderId, setFolderId] = useState<string | null>(null);
  const activeDrive = driveId ?? driveList[0]?.id ?? null;

  const folders = useFolders(activeDrive ?? '');
  const files = useFiles(activeDrive ?? '', folderId);
  const notes = useNotes(activeDrive ?? '', Boolean(activeDrive));

  const trail = useMemo(() => {
    const byId = new Map((folders.data ?? []).map((folder) => [folder.id, folder]));
    const path: { id: string; name: string }[] = [];
    let cursor = folderId;
    const guard = new Set<string>();
    while (cursor && byId.has(cursor) && !guard.has(cursor)) {
      guard.add(cursor);
      const folder = byId.get(cursor)!;
      path.unshift({ id: folder.id, name: folder.name });
      cursor = folder.parent_id;
    }
    return path;
  }, [folderId, folders.data]);

  const childFolders = (folders.data ?? []).filter((folder) => folder.parent_id === folderId);
  const target = (drive: string, folder: string | null) => `/drive/${drive}${folder ? `/folder/${folder}` : ''}`;

  const insert = (value: DriveLinkTarget) => {
    onInsert(value);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-muted-foreground" aria-hidden /> Link a file from Drive
          </DialogTitle>
          <DialogDescription>
            Pick a file, folder or note that is already saved. The message links to its place in Drive, so nothing is uploaded again.
          </DialogDescription>
        </DialogHeader>

        {drives.isLoading ? (
          <p className="flex items-center gap-2 p-3 text-[13px] text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading drives…</p>
        ) : driveList.length === 0 ? (
          <p className="p-3 text-[13px] text-muted-foreground">No drives are available to you yet.</p>
        ) : (
          <div className="space-y-2">
            {driveList.length > 1 ? (
              <div className="flex flex-wrap gap-1.5">
                {driveList.map((drive) => (
                  <button
                    key={drive.id}
                    type="button"
                    onClick={() => { setDriveId(drive.id); setFolderId(null); }}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-medium',
                      activeDrive === drive.id ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:bg-muted',
                    )}
                  >
                    <HardDrive className="h-3 w-3" aria-hidden /> {drive.name}
                  </button>
                ))}
              </div>
            ) : null}

            <div className="flex items-center gap-1 overflow-x-auto text-[12px] text-muted-foreground" aria-label="Folder path">
              <button type="button" onClick={() => setFolderId(null)} className="rounded px-1.5 py-0.5 font-medium hover:bg-muted hover:text-foreground">
                {driveList.find((drive) => drive.id === activeDrive)?.name ?? 'Drive'}
              </button>
              {trail.map((folder) => (
                <span key={folder.id} className="flex items-center gap-1">
                  <ChevronRight className="h-3 w-3" aria-hidden />
                  <button type="button" onClick={() => setFolderId(folder.id)} className="rounded px-1.5 py-0.5 font-medium hover:bg-muted hover:text-foreground">
                    {folder.name}
                  </button>
                </span>
              ))}
            </div>

            <div className="max-h-[46vh] overflow-y-auto rounded-md border border-border">
              {childFolders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => setFolderId(folder.id)}
                  className="flex w-full items-center gap-2.5 border-b border-border/60 px-3 py-2 text-left hover:bg-muted/60"
                >
                  <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1 truncate text-[13px]">{folder.name}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">Add link</span>
                </button>
              ))}

              {(files.data ?? []).map((file) => (
                <div key={file.id} className="flex items-center gap-2.5 border-b border-border/60 px-3 py-2">
                  <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px]">{file.name}</span>
                    <span className="block text-[11px] text-muted-foreground">{formatBytes(file.size_bytes)}</span>
                  </span>
                  <Button size="sm" variant="outline" className="h-7 shrink-0 text-[12px]" onClick={() => insert({ label: file.name, url: `${target(activeDrive!, file.folder_id)}?file=${file.id}` })}>
                    Link
                  </Button>
                </div>
              ))}

              {(notes.data ?? []).length > 0 && folderId === null ? (
                <div className="border-t border-border bg-muted/30">
                  <p className="px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Notes</p>
                  {(notes.data ?? []).slice(0, 20).map((note) => (
                    <div key={note.id} className="flex items-center gap-2.5 px-3 py-2">
                      <StickyNote className="h-4 w-4 shrink-0 text-amber-500" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-[13px]">{note.title || 'Untitled note'}</span>
                      <Button size="sm" variant="outline" className="h-7 shrink-0 text-[12px]" onClick={() => insert({ label: note.title || 'Note', url: `/drive/${activeDrive}/notes?note=${note.id}` })}>
                        Link
                      </Button>
                    </div>
                  ))}
                </div>
              ) : null}

              {childFolders.length === 0 && (files.data ?? []).length === 0 && folderId === null && (notes.data ?? []).length === 0 ? (
                <p className="flex items-center gap-2 p-4 text-[13px] text-muted-foreground"><FolderOpen className="h-4 w-4" /> This folder is empty.</p>
              ) : null}
            </div>
            <p className="text-[11px] text-muted-foreground">The link opens that file or note in Drive for anyone who can read the drive.</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
