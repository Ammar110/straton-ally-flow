import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import {
  AlertTriangle, ArrowDown, ArrowUp, ChevronRight, Download, Eye, FolderOpen, FolderPlus, LayoutGrid, Link2, List, LockKeyhole, MoreHorizontal, MoveRight, Pencil, Search, Settings2, Trash2, Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useDirectory } from '@/features/chat/api';
import { cn } from '@/lib/utils';
import { useDrive, useDriveStatus, useFiles, useFolders, useFolderSizes, useItemMutations, useLockDrive } from './api';
import { EmptyState, ItemIcon, RowSkeleton } from './components/bits';
import { DriveOfficeSection } from '@/features/office/components/DriveOfficeSection';
import { EditLockBanner, LockedDrive } from './components/DriveLock';
import { DriveSettingsDialog, MoveDialog, NameDialog, ShareDialog, errorText } from './components/dialogs';
import { PreviewDialog, startDownload } from './components/PreviewDialog';
import { buildEntries, canEdit as roleCanEdit, canManage, driveHref, folderPath, formatSize, type Entry, type Sort, type SortKey } from './lib';
import type { Drive } from './types';
import { uploads } from './uploads';

const VIEW_KEY = 'flow.drive.view';
type View = 'list' | 'grid';
type Dialog = { type: 'folder' } | { type: 'settings' } | { type: 'preview' | 'rename' | 'move' | 'share'; entry: Entry };

export default function DrivePage() {
  const { driveId = '', folderId } = useParams();
  const { drive, isLoading, isError, refetch } = useDrive(driveId);
  const navigate = useNavigate();
  if (isLoading) return <div className="page"><RowSkeleton /></div>;
  if (!drive) {
    return (
      <div className="page">
        <EmptyState
          icon={FolderOpen}
          title={isError ? "The drive couldn't be loaded" : "This drive isn't available"}
          action={
            <Button size="sm" variant="outline" onClick={() => (isError ? void refetch() : navigate('/drive'))}>
              {isError ? 'Try again' : 'All drives'}
            </Button>
          }
        >
          {isError ? 'Check your connection.' : 'You may not have access, or it no longer exists.'}
        </EmptyState>
      </div>
    );
  }
  if (drive.locked && drive.password_scope === 'open') return <LockedDrive drive={drive} />;
  return <Browser key={`${driveId}:${folderId ?? ''}`} drive={drive} folderId={folderId ?? null} />;
}

function Browser({ drive, folderId }: { drive: Drive; folderId: string | null }) {
  const navigate = useNavigate();
  const { byId } = useDirectory();
  const folders = useFolders(drive.id);
  const files = useFiles(drive.id, folderId);
  const { data: sizes } = useFolderSizes(drive.id);
  const status = useDriveStatus();
  const lockDrive = useLockDrive(drive.id);
  const { createFolder, rename, trash, restore } = useItemMutations(drive.id);
  const [view, setView] = useState<View>(() => (globalThis.localStorage?.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list'));
  const [sort, setSort] = useState<Sort>({ key: 'name', desc: false });
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const [searchParams] = useSearchParams();
  const linkedFileId = searchParams.get('file');
  const openedLinked = useRef(false);
  const close = () => setDialog(null);

  const canEdit = roleCanEdit(drive.my_role);
  const canUpload = canEdit && status.data?.connected === true;
  const path = useMemo(() => folderPath(folders.data ?? [], folderId), [folders.data, folderId]);
  const folderMissing = folderId !== null && folders.isSuccess && !folders.isFetching && path.length === 0;

  const entries = useMemo(() => {
    const q = query.trim().toLowerCase();
    const here = (folders.data ?? []).filter((f) => f.parent_id === folderId);
    const all = buildEntries(here, files.data ?? [], sizes, sort);
    return q ? all.filter((e) => e.name.toLowerCase().includes(q)) : all;
  }, [folders.data, files.data, sizes, sort, query, folderId]);

  // A "?file=" link from chat opens that file's preview once; closing it stays closed.
  useEffect(() => {
    if (!linkedFileId || openedLinked.current) return;
    const entry = entries.find((e) => e.kind === 'file' && e.id === linkedFileId);
    if (!entry) return;
    openedLinked.current = true;
    setDialog({ type: 'preview', entry });
  }, [linkedFileId, entries]);

  // A file dropped outside the drop area would otherwise replace the app in this tab.
  useEffect(() => {
    const block = (e: globalThis.DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);

  const addFiles = (list: File[]) => {
    const limit = status.data?.maxFileBytes ?? Infinity;
    const tooLarge = list.filter((f) => f.size > limit);
    const empty = list.filter((f) => f.size === 0);
    const good = list.filter((f) => f.size > 0 && f.size <= limit);
    if (tooLarge.length > 0) toast.error(`${tooLarge[0].name}${tooLarge.length > 1 ? ` and ${tooLarge.length - 1} more` : ''}: larger than ${formatSize(limit)}`);
    if (empty.length > 0) toast.error(`${empty[0].name}${empty.length > 1 ? ` and ${empty.length - 1} more` : ''}: empty files and folders can't be uploaded`);
    if (good.length > 0) uploads.add(good, { driveId: drive.id, folderId });
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (canUpload) addFiles(Array.from(e.dataTransfer.files));
  };
  const hasFiles = (e: DragEvent) => canUpload && e.dataTransfer.types.includes('Files');

  const open = (entry: Entry) => {
    if (entry.kind === 'folder') navigate(driveHref(drive.id, entry.id));
    else setDialog({ type: 'preview', entry });
  };

  const moveToTrash = (entry: Entry) =>
    trash.mutate(
      { kind: entry.kind, id: entry.id },
      {
        onError: (e) => toast.error(errorText(e)),
        onSuccess: () =>
          toast.success(`${entry.name} moved to trash`, {
            action: {
              label: 'Undo',
              onClick: () => restore.mutate({ kind: entry.kind, id: entry.id }, { onError: (e) => toast.error(errorText(e)) }),
            },
          }),
      },
    );

  const uploader = (e: Entry) =>
    e.file ? byId.get(e.file.uploaded_by ?? '')?.full_name ?? e.file.uploaded_by_name ?? 'Former member' : '';
  const detail = (e: Entry) => `${formatSize(e.size)} · ${format(parseISO(e.date), 'd MMM yyyy')}`;

  const menu = (entry: Entry, className?: string) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Actions for ${entry.name}`}
          className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => open(entry)}>
          <Eye className="mr-2 h-4 w-4" /> {entry.kind === 'folder' ? 'Open' : 'Preview'}
        </DropdownMenuItem>
        {entry.kind === 'file' ? (
          <DropdownMenuItem onSelect={() => void startDownload(entry.id)}>
            <Download className="mr-2 h-4 w-4" /> Download
          </DropdownMenuItem>
        ) : null}
        {canEdit ? (
          <>
            {entry.kind === 'file' ? (
              <DropdownMenuItem onSelect={() => setDialog({ type: 'share', entry })}>
                <Link2 className="mr-2 h-4 w-4" /> Share link
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={() => setDialog({ type: 'rename', entry })}>
              <Pencil className="mr-2 h-4 w-4" /> Rename
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setDialog({ type: 'move', entry })}>
              <MoveRight className="mr-2 h-4 w-4" /> Move
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => moveToTrash(entry)}>
              <Trash2 className="mr-2 h-4 w-4" /> Move to trash
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const header = (key: SortKey, label: string, className?: string) => (
    <th scope="col" aria-sort={sort.key === key ? (sort.desc ? 'descending' : 'ascending') : 'none'} className={cn('px-3 py-2 font-medium', className)}>
      <button
        type="button"
        onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== 'name' }))}
        className="inline-flex items-center gap-1 hover:text-foreground"
      >
        {label}
        {sort.key === key ? sort.desc ? <ArrowDown className="h-3 w-3" aria-hidden /> : <ArrowUp className="h-3 w-3" aria-hidden /> : null}
      </button>
    </th>
  );

  const crumb = (href: string, label: ReactNode, current: boolean) =>
    current ? (
      <span aria-current="page" className="truncate text-[14px] font-semibold">
        {label}
      </span>
    ) : (
      <Link to={href} className="truncate text-[13px] text-muted-foreground hover:text-foreground hover:underline">
        {label}
      </Link>
    );

  const loading = folders.isLoading || files.isLoading;
  const failed = folders.isError || files.isError;
  const total = folderId ? sizes?.get(folderId) : Number(drive.size_bytes);

  return (
    <div
      className="relative flex min-h-full flex-col"
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current = Math.max(dragDepth.current - 1, 0);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDragOver={(e) => hasFiles(e) && e.preventDefault()}
      onDrop={onDrop}
    >
      <div className="sticky top-0 z-10 flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-border bg-background px-4 py-2">
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1">
          {crumb(driveHref(drive.id), drive.name, path.length === 0)}
          {path.map((f, i) => (
            <span key={f.id} className="flex min-w-0 items-center gap-1">
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
              {crumb(driveHref(drive.id, f.id), f.name, i === path.length - 1)}
            </span>
          ))}
          {total ? <span className="ml-2 hidden shrink-0 text-[12px] text-muted-foreground lg:inline">{formatSize(total)}</span> : null}
          {!canEdit ? <span className="ml-2 shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">View only</span> : null}
        </nav>
        <div className="flex items-center gap-1">
          <div className="flex rounded-md border border-border p-0.5" role="group" aria-label="View">
            {(['list', 'grid'] as View[]).map((v) => (
              <button
                key={v}
                type="button"
                aria-label={v === 'list' ? 'List view' : 'Grid view'}
                aria-pressed={view === v}
                onClick={() => {
                  setView(v);
                  globalThis.localStorage?.setItem(VIEW_KEY, v);
                }}
                className={cn('flex h-6 w-7 items-center justify-center rounded', view === v ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground')}
              >
                {v === 'list' ? <List className="h-3.5 w-3.5" /> : <LayoutGrid className="h-3.5 w-3.5" />}
              </button>
            ))}
          </div>
          {drive.unlocked_until && !drive.locked && drive.password_scope ? (
            <button
              type="button"
              aria-label="Lock drive"
              title="Lock drive now"
              disabled={lockDrive.isPending}
              onClick={() =>
                lockDrive.mutate(undefined, {
                  onSuccess: () => toast.success('Drive locked'),
                  onError: (e) => toast.error(errorText(e)),
                })
              }
              className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <LockKeyhole className="h-4 w-4" />
            </button>
          ) : null}
          {canManage(drive.my_role) ? (
            <button
              type="button"
              aria-label="Drive settings and members"
              title="Drive settings and members"
              onClick={() => setDialog({ type: 'settings' })}
              className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <Settings2 className="h-4 w-4" />
            </button>
          ) : null}
          {canEdit && !folderMissing ? (
            <>
              <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => setDialog({ type: 'folder' })}>
                <FolderPlus className="h-4 w-4" /> <span className="hidden sm:inline">New folder</span>
              </Button>
              <Button size="sm" className="h-8 gap-1.5" disabled={!canUpload} onClick={() => fileInput.current?.click()}>
                <Upload className="h-4 w-4" /> Upload
              </Button>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                aria-label="Choose files to upload"
                onChange={(e) => {
                  addFiles(Array.from(e.target.files ?? []));
                  e.target.value = '';
                }}
              />
            </>
          ) : null}
        </div>
      </div>

      <div className="flex-1 p-4">
        <EditLockBanner drive={drive} />
        {status.isError || status.data?.connected === false ? (
          <div role="alert" className="mb-3 flex items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-[13px]">
            <AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden />
            <span className="min-w-0 flex-1">
              {status.isError ? errorText(status.error) : "File storage isn't connected right now."} You can browse, but not upload or download.
            </span>
            <Button variant="ghost" size="sm" className="h-7" onClick={() => void status.refetch()}>
              Check again
            </Button>
          </div>
        ) : null}

        {folderMissing ? (
          <EmptyState icon={FolderOpen} title="This folder isn't available" action={<Button size="sm" variant="outline" onClick={() => navigate(driveHref(drive.id))}>Open {drive.name}</Button>}>
            It may have been moved to the trash.
          </EmptyState>
        ) : loading ? (
          <RowSkeleton />
        ) : failed ? (
          <EmptyState
            icon={FolderOpen}
            title="The files couldn't be loaded"
            action={
              <Button size="sm" variant="outline" onClick={() => void Promise.all([folders.refetch(), files.refetch()])}>
                Try again
              </Button>
            }
          />
        ) : (
          <>
            <div className="relative mb-3 max-w-xs">
              <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter this folder" aria-label="Filter this folder" className="h-8 pl-7 text-[13px]" />
            </div>
            <DriveOfficeSection driveId={drive.id} folderId={folderId ?? null} canCreate={canEdit} filter={query} />
            {entries.length === 0 ? (
              query.trim() ? (
                <EmptyState icon={Search} title="No matches in this folder" />
              ) : (
                <EmptyState icon={FolderOpen} title="This folder is empty">
                  {canUpload ? 'Drop files here or use Upload.' : canEdit ? 'Create a folder to get started.' : 'Nothing has been added yet.'}
                </EmptyState>
              )
            ) : view === 'list' ? (
              <div className="overflow-hidden rounded-lg border border-border bg-card">
                <table className="w-full table-fixed text-left text-[13px]">
                  <thead className="border-b border-border text-[12px] text-muted-foreground">
                    <tr>
                      {header('name', 'Name')}
                      <th scope="col" className="hidden w-44 px-3 py-2 font-medium lg:table-cell">Uploaded by</th>
                      {header('date', 'Added', 'hidden w-32 md:table-cell')}
                      {header('size', 'Size', 'w-24')}
                      <th scope="col" className="w-12"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {entries.map((e) => (
                      <tr key={`${e.kind}:${e.id}`} className="hover:bg-muted/40">
                        <td className="px-3 py-1">
                          <button type="button" onClick={() => open(e)} className="flex h-8 w-full min-w-0 items-center gap-2.5 text-left focus-visible:outline-none focus-visible:underline">
                            <ItemIcon kind={e.kind} name={e.name} mime={e.file?.mime_type} />
                            <span className="truncate" title={e.name}>{e.name}</span>
                          </button>
                        </td>
                        <td className="hidden truncate px-3 py-1 text-muted-foreground lg:table-cell">{uploader(e)}</td>
                        <td className="hidden px-3 py-1 text-muted-foreground md:table-cell">{format(parseISO(e.date), 'd MMM yyyy')}</td>
                        <td className="whitespace-nowrap px-3 py-1 tabular-nums text-muted-foreground">{formatSize(e.size)}</td>
                        <td className="px-2 py-1">{menu(e)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                {entries.map((e) => (
                  <li key={`${e.kind}:${e.id}`} className="relative rounded-lg border border-border bg-card transition-colors hover:border-foreground/20">
                    <button type="button" onClick={() => open(e)} className="flex w-full flex-col gap-3 rounded-lg p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <ItemIcon kind={e.kind} name={e.name} mime={e.file?.mime_type} className="h-8 w-8" />
                      <span className="w-full min-w-0">
                        <span className="block truncate text-[13px] font-medium" title={e.name}>{e.name}</span>
                        <span className="block truncate text-[11px] text-muted-foreground">{detail(e)}</span>
                      </span>
                    </button>
                    {menu(e, 'absolute right-2 top-2')}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      {dragging ? (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-lg border-2 border-dashed border-primary bg-background/80">
          <p className="text-[14px] font-medium">Drop files to upload to {path[path.length - 1]?.name ?? drive.name}</p>
        </div>
      ) : null}

      {dialog?.type === 'folder' ? (
        <NameDialog
          title="New folder"
          description={`In ${path[path.length - 1]?.name ?? drive.name}`}
          action="Create"
          onSubmit={(name) => createFolder.mutateAsync({ parentId: folderId, name })}
          onClose={close}
        />
      ) : dialog?.type === 'settings' ? (
        <DriveSettingsDialog drive={drive} onClose={close} />
      ) : dialog?.type === 'rename' ? (
        <NameDialog
          title={dialog.entry.kind === 'folder' ? 'Rename folder' : 'Rename file'}
          description="Everyone with access sees the new name."
          initial={dialog.entry.name}
          action="Rename"
          onSubmit={(name) => rename.mutateAsync({ kind: dialog.entry.kind, id: dialog.entry.id, name })}
          onClose={close}
        />
      ) : dialog?.type === 'move' ? (
        <MoveDialog
          driveId={drive.id}
          driveName={drive.name}
          folders={folders.data ?? []}
          item={{ kind: dialog.entry.kind, id: dialog.entry.id, name: dialog.entry.name, parentId: folderId }}
          onClose={close}
        />
      ) : dialog?.type === 'share' ? (
        <ShareDialog file={dialog.entry} onClose={close} />
      ) : dialog?.type === 'preview' ? (
        <PreviewDialog
          file={{ id: dialog.entry.id, name: dialog.entry.name, mime_type: dialog.entry.file?.mime_type ?? null, size_bytes: dialog.entry.size }}
          onClose={close}
        />
      ) : null}
    </div>
  );
}
