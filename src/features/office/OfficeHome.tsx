import { useDeferredValue, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  ArrowDownUp, Building2, Copy, FilePlus2, FolderInput, HardDrive, Loader2, Lock, MoreHorizontal, Pencil, RotateCcw,
  Search, Share2, FileSpreadsheet, Trash2, Upload, Users,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useAuth } from '@/hooks/useAuth';
import { useDirectory } from '@/features/chat/api';
import { EmptyState, RowSkeleton } from '@/features/drive/components/bits';
import { officeApi, useOfficeDocuments, useOfficeMutation } from './api';
import { KindIcon, KindTile } from './components/bits';
import { MoveDialog, ShareDialog, TitleDialog } from './components/dialogs';
import { canEdit, canManage, officeHref, relativeTime } from './lib';
import { importSpreadsheet, useCreateOfficeDocument } from './actions';
import type { OfficeDocument } from './types';

type View = 'recent' | 'docs' | 'sheets' | 'shared' | 'trash';
const VIEWS: Record<View, { title: string; subtitle: string }> = {
  recent: { title: 'Office', subtitle: 'Docs and Sheets for the whole team, saved as you type.' },
  docs: { title: 'Docs', subtitle: 'Every document you can open.' },
  sheets: { title: 'Sheets', subtitle: 'Every spreadsheet you can open.' },
  shared: { title: 'Shared with me', subtitle: 'Documents other people shared with you or filed in your drives.' },
  trash: { title: 'Trash', subtitle: 'Documents you deleted. Restore them, or delete them for good.' },
};

function locationLabel(doc: OfficeDocument, myId: string | undefined) {
  if (doc.drive_id) return { icon: HardDrive, text: doc.drive_name ?? 'Drive' };
  if (doc.everyone_role !== 'none') return { icon: Building2, text: 'Everyone' };
  if (doc.owner_id !== myId) return { icon: Users, text: 'Shared with you' };
  if (doc.shared) return { icon: Users, text: 'Shared' };
  return { icon: Lock, text: 'Only you' };
}

function DocumentRow({ doc, view, onShare, onRename, onMove }: {
  doc: OfficeDocument;
  view: View;
  onShare: (doc: OfficeDocument) => void;
  onRename: (doc: OfficeDocument) => void;
  onMove: (doc: OfficeDocument) => void;
}) {
  const { user } = useAuth();
  const directory = useDirectory();
  const navigate = useNavigate();
  const trash = useOfficeMutation(officeApi.trash);
  const restore = useOfficeMutation(officeApi.restore);
  const remove = useOfficeMutation(officeApi.deleteForever);
  const copy = useOfficeMutation((d: OfficeDocument) => officeApi.copy(d.id, `Copy of ${d.title}`));
  const where = locationLabel(doc, user?.id);
  const owner = doc.owner_id === user?.id ? 'You' : (doc.owner_id && directory.byId.get(doc.owner_id)?.full_name) || '—';
  const inTrash = Boolean(doc.deleted_at);
  const when = inTrash ? doc.deleted_at : view === 'recent' ? (doc.last_opened_at ?? doc.updated_at) : doc.updated_at;

  const act = async (fn: () => Promise<unknown>, done: string) => {
    try { await fn(); toast.success(done); } catch (e) { toast.error(e instanceof Error ? e.message : 'That didn\'t work'); }
  };

  const content = (
    <>
      <KindTile kind={doc.kind} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{doc.title}</span>
        <span className="flex items-center gap-1 truncate text-[12px] text-muted-foreground sm:hidden">
          <where.icon className="h-3 w-3 shrink-0" aria-hidden />{where.text} · {relativeTime(when)}
        </span>
      </span>
      <span className="hidden w-40 items-center gap-1.5 truncate text-[12px] text-muted-foreground sm:flex">
        <where.icon className="h-3.5 w-3.5 shrink-0" aria-hidden /><span className="truncate">{where.text}</span>
      </span>
      <span className="hidden w-32 truncate text-[12px] text-muted-foreground lg:block">{owner}</span>
      <span className="hidden w-24 text-right text-[12px] tabular-nums text-muted-foreground sm:block">{relativeTime(when)}</span>
    </>
  );
  const rowClass = 'flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left focus-visible:outline-none';

  return (
    <li className="group flex items-center hover:bg-muted/40 focus-within:bg-muted/40">
      {inTrash ? <div className={rowClass}>{content}</div> : <Link to={officeHref(doc.kind, doc.id)} className={rowClass}>{content}</Link>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="mr-2 h-8 w-8 shrink-0 text-muted-foreground" aria-label={`Actions for ${doc.title}`}>
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {inTrash ? (
            <>
              <DropdownMenuItem onSelect={() => void act(() => restore.mutateAsync(doc.id), 'Restored')}><RotateCcw className="mr-2 h-4 w-4" />Restore</DropdownMenuItem>
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={async () => {
                  const ok = await confirmDialog({ title: `Delete "${doc.title}" for good?`, description: 'Its content and version history are removed for everyone. This can\'t be undone.', confirmLabel: 'Delete for good', destructive: true });
                  if (ok) void act(() => remove.mutateAsync(doc.id), 'Deleted');
                }}
              >
                <Trash2 className="mr-2 h-4 w-4" />Delete for good
              </DropdownMenuItem>
            </>
          ) : (
            <>
              <DropdownMenuItem onSelect={() => navigate(officeHref(doc.kind, doc.id))}><KindIcon kind={doc.kind} className="mr-2" />Open</DropdownMenuItem>
              {canEdit(doc.my_role) ? <DropdownMenuItem onSelect={() => onRename(doc)}><Pencil className="mr-2 h-4 w-4" />Rename</DropdownMenuItem> : null}
              <DropdownMenuItem onSelect={() => onShare(doc)}><Share2 className="mr-2 h-4 w-4" />Share</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void act(() => copy.mutateAsync(doc), 'Copy made')}><Copy className="mr-2 h-4 w-4" />Make a copy</DropdownMenuItem>
              {canManage(doc.my_role) ? <DropdownMenuItem onSelect={() => onMove(doc)}><FolderInput className="mr-2 h-4 w-4" />File in a drive</DropdownMenuItem> : null}
              {canManage(doc.my_role) ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => void act(() => trash.mutateAsync(doc.id), 'Moved to the trash')}>
                    <Trash2 className="mr-2 h-4 w-4" />Move to trash
                  </DropdownMenuItem>
                </>
              ) : null}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

export default function OfficeHome() {
  const params = useParams<{ view?: string }>();
  const view: View = (['docs', 'sheets', 'shared', 'trash'] as const).find((v) => v === params.view) ?? 'recent';
  const { user } = useAuth();
  const navigate = useNavigate();
  const { data = [], isLoading, isError, refetch } = useOfficeDocuments();
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query.trim().toLowerCase());
  const [sortByName, setSortByName] = useState(false);
  const [shareDoc, setShareDoc] = useState<OfficeDocument | null>(null);
  const [renameDoc, setRenameDoc] = useState<OfficeDocument | null>(null);
  const [moveDoc, setMoveDoc] = useState<OfficeDocument | null>(null);
  const [importing, setImporting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const { create, pending } = useCreateOfficeDocument();
  const rename = useOfficeMutation((args: { id: string; title: string }) => officeApi.rename(args.id, args.title));

  const docs = useMemo(() => {
    let list = data.filter((d) => (view === 'trash' ? d.deleted_at : !d.deleted_at));
    if (view === 'docs') list = list.filter((d) => d.kind === 'doc');
    if (view === 'sheets') list = list.filter((d) => d.kind === 'sheet');
    if (view === 'shared') list = list.filter((d) => d.owner_id !== user?.id);
    if (search) list = list.filter((d) => d.title.toLowerCase().includes(search));
    const time = (d: OfficeDocument) => Date.parse((view === 'trash' ? d.deleted_at : view === 'recent' ? (d.last_opened_at ?? d.updated_at) : d.updated_at) ?? d.updated_at);
    return [...list].sort(sortByName
      ? (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' })
      : (a, b) => time(b) - time(a));
  }, [data, view, search, sortByName, user?.id]);

  const onImport = async (file: File | undefined) => {
    if (!file) return;
    setImporting(true);
    try {
      const id = await importSpreadsheet(file);
      void refetch();
      navigate(officeHref('sheet', id));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'That file couldn\'t be imported');
    } finally {
      setImporting(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const { title, subtitle } = VIEWS[view];
  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h2 className="page-title">{title}</h2>
          <p className="page-subtitle">{subtitle}</p>
        </div>
        {view !== 'trash' ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" className="gap-1.5" disabled={importing} onClick={() => fileInput.current?.click()}>
              {importing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Import
            </Button>
            <Button size="sm" variant="outline" className="gap-1.5" disabled={pending} onClick={() => void create('sheet')}>
              <FileSpreadsheet className="h-4 w-4" /> New sheet
            </Button>
            <Button size="sm" className="gap-1.5" disabled={pending} onClick={() => void create('doc')}>
              <FilePlus2 className="h-4 w-4" /> New doc
            </Button>
            <input ref={fileInput} type="file" hidden accept=".xlsx,.csv,.tsv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => void onImport(e.target.files?.[0])} />
          </div>
        ) : null}
      </div>

      <div className="mb-4 flex items-center gap-2">
        <div className="relative max-w-md flex-1">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${view === 'trash' ? 'the trash' : 'by name'}`} aria-label="Search documents" className="h-9 pl-8" />
        </div>
        <Button variant="ghost" size="sm" className="gap-1.5 text-muted-foreground" onClick={() => setSortByName((v) => !v)} aria-pressed={sortByName}>
          <ArrowDownUp className="h-4 w-4" /> {sortByName ? 'Name' : view === 'recent' ? 'Last opened' : 'Last changed'}
        </Button>
      </div>

      {isLoading ? (
        <RowSkeleton />
      ) : isError ? (
        <EmptyState icon={HardDrive} title="Documents couldn't be loaded" action={<Button size="sm" variant="outline" onClick={() => void refetch()}>Try again</Button>} />
      ) : docs.length === 0 ? (
        search ? (
          <EmptyState icon={Search} title="Nothing found">No document name contains "{query.trim()}".</EmptyState>
        ) : view === 'trash' ? (
          <EmptyState icon={Trash2} title="The trash is empty" />
        ) : view === 'shared' ? (
          <EmptyState icon={Users} title="Nothing shared with you yet">When someone shares a doc or sheet with you, it shows up here.</EmptyState>
        ) : (
          <EmptyState
            icon={FilePlus2}
            title="No documents yet"
            action={<div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => void create('sheet')}>New sheet</Button><Button size="sm" onClick={() => void create('doc')}>New doc</Button></div>}
          >
            Write documents and build spreadsheets right here. They save as you type.
          </EmptyState>
        )
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <div className="hidden items-center gap-3 border-b border-border px-3 py-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground sm:flex">
            <span className="w-9" />
            <span className="flex-1">Name</span>
            <span className="w-40">Access</span>
            <span className="hidden w-32 lg:block">Owner</span>
            <span className="w-24 text-right">{view === 'trash' ? 'Deleted' : view === 'recent' ? 'Opened' : 'Changed'}</span>
            <span className="w-10" />
          </div>
          <ul className="divide-y divide-border">
            {docs.map((d) => (
              <DocumentRow key={d.id} doc={d} view={view} onShare={setShareDoc} onRename={setRenameDoc} onMove={setMoveDoc} />
            ))}
          </ul>
        </div>
      )}

      {shareDoc ? <ShareDialog target={shareDoc} open onOpenChange={(o) => !o && setShareDoc(null)} onChanged={() => void refetch()} /> : null}
      {moveDoc ? <MoveDialog target={moveDoc} open onOpenChange={(o) => !o && setMoveDoc(null)} /> : null}
      <TitleDialog
        open={Boolean(renameDoc)}
        onOpenChange={(o) => !o && setRenameDoc(null)}
        heading="Rename"
        initial={renameDoc?.title ?? ''}
        submitLabel="Rename"
        onSubmit={(t) => rename.mutateAsync({ id: renameDoc!.id, title: t })}
      />
    </div>
  );
}
