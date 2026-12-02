import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme } from 'next-themes';
import { toast } from 'sonner';
import {
  AlertTriangle, ArrowLeft, Check, CloudOff, Copy, Download, Eye, FileSpreadsheet, FolderInput, History, Loader2,
  MoreHorizontal, Pencil, Printer, Share2, Smartphone, Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useAuth } from '@/hooks/useAuth';
import { useDirectory } from '@/features/chat/api';
import { officeApi, officeKeys } from './api';
import { KindIcon } from './components/bits';
import { HistoryDialog, MoveDialog, ShareDialog, TitleDialog } from './components/dialogs';
import { KIND_PATH, canEdit, canManage, downloadBlob, fileName, officeHref, relativeTime, usePhone } from './lib';
import { useOfficeSession } from './useOfficeSession';
import type { OfficeKind, OpenedDocument } from './types';

const UniverHost = lazy(() => import('./univer/UniverHost'));

function EditorLoading({ label = 'Opening…' }: { label?: string }) {
  return (
    <div className="flex h-full items-center justify-center gap-2 text-[13px] text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {label}
    </div>
  );
}

function Banner({ tone = 'muted', icon: Icon, children, actions }: {
  tone?: 'muted' | 'warning' | 'danger';
  icon: typeof Eye;
  children: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div
      role={tone === 'muted' ? 'status' : 'alert'}
      className={
        'flex flex-wrap items-center gap-2 border-b px-3 py-2 text-[13px] md:px-4 ' +
        (tone === 'danger' ? 'border-destructive/30 bg-destructive/10' : tone === 'warning' ? 'border-warning/30 bg-warning/10' : 'border-border bg-muted/40')
      }
    >
      <Icon className={'h-4 w-4 shrink-0 ' + (tone === 'danger' ? 'text-destructive' : tone === 'warning' ? 'text-warning' : 'text-muted-foreground')} aria-hidden />
      <span className="min-w-0 flex-1">{children}</span>
      {actions ? <span className="flex flex-wrap gap-2">{actions}</span> : null}
    </div>
  );
}

function Editor({ doc }: { doc: OpenedDocument }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const directory = useDirectory();
  const { resolvedTheme } = useTheme();
  const isPhone = usePhone();
  const session = useOfficeSession({ doc, readOnlyDevice: isPhone, myId: user?.id });
  const [title, setTitle] = useState(doc.title);
  const [renaming, setRenaming] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const mine = { ...doc, title };
  const editorName = session.editorId ? directory.byId.get(session.editorId)?.full_name ?? 'Someone' : null;
  const readOnly = session.mode !== 'editing';

  // A failed save tries again by itself.
  useEffect(() => {
    if (session.saveState !== 'error') return;
    const retry = setTimeout(() => void session.saveNow(), 5000);
    return () => clearTimeout(retry);
  }, [session.saveState, session.saveNow, session]);

  useEffect(() => {
    document.title = `${title} · Flow`;
    return () => { document.title = 'Flow'; };
  }, [title]);

  const rename = async (next: string) => {
    await officeApi.rename(doc.id, next);
    setTitle(next);
    void queryClient.invalidateQueries({ queryKey: officeKeys.list() });
  };

  const saveMineAsCopy = async () => {
    const content = session.host.current?.snapshot();
    if (!content) return;
    setBusy('copy');
    try {
      const id = await officeApi.create({ kind: doc.kind, title: `${title} (my copy)`, content });
      toast.success('Your version was saved as a copy');
      navigate(officeHref(doc.kind, id));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'The copy couldn\'t be saved');
    } finally {
      setBusy(null);
    }
  };

  const makeCopy = async () => {
    setBusy('copy');
    try {
      await session.saveNow();
      const id = await officeApi.copy(doc.id, `Copy of ${title}`);
      toast.success('Copy made');
      navigate(officeHref(doc.kind, id));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Copying didn\'t work');
    } finally {
      setBusy(null);
    }
  };

  const download = async (format: 'xlsx' | 'csv') => {
    const host = session.host.current;
    const snapshot = host?.snapshot();
    if (!host || !snapshot) return;
    setBusy(format);
    try {
      if (format === 'xlsx') {
        const { workbookToXlsx } = await import('./convert/xlsx');
        downloadBlob(await workbookToXlsx(snapshot as never, host.formulas()), fileName(title, 'xlsx'));
      } else {
        const { rowsToCsv } = await import('./convert/csv');
        const sheet = host.activeSheet();
        downloadBlob(new Blob([rowsToCsv(sheet?.shown ?? [])], { type: 'text/csv;charset=utf-8' }), fileName(title, 'csv'));
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'The download didn\'t work');
    } finally {
      setBusy(null);
    }
  };

  const print = async () => {
    const host = session.host.current;
    const snapshot = host?.snapshot();
    if (!host || !snapshot) return;
    const { documentToHtml, worksheetToHtml, printableDocument, printHtml } = await import('./convert/print');
    if (doc.kind === 'doc') {
      printHtml(printableDocument(title, documentToHtml(snapshot as never), 'doc'));
    } else {
      const active = host.activeSheet();
      const workbook = snapshot as { sheets?: Record<string, unknown> };
      const sheet = active ? workbook.sheets?.[active.id] : undefined;
      if (!sheet) return;
      printHtml(printableDocument(title, worksheetToHtml(snapshot as never, sheet as never, active?.shown), 'sheet'));
    }
  };

  const trash = async () => {
    const ok = await confirmDialog({ title: `Move "${title}" to the trash?`, description: 'Nobody can open it until it is restored from the trash.', confirmLabel: 'Move to trash', destructive: true });
    if (!ok) return;
    try {
      await officeApi.trash(doc.id);
      void queryClient.invalidateQueries({ queryKey: officeKeys.all() });
      toast.success('Moved to the trash');
      navigate('/office');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'That didn\'t work');
    }
  };

  const status = (() => {
    if (session.mode === 'viewing') return { icon: Eye, text: isPhone && session.mayEdit === false && canEdit(doc.my_role) ? 'View only on phones' : 'View only' };
    if (session.mode === 'watching') return { icon: Eye, text: 'View only' };
    switch (session.saveState) {
      case 'saving': return { icon: Loader2, text: 'Saving…', spin: true };
      case 'pending': return { icon: Pencil, text: 'Unsaved changes' };
      case 'error': return { icon: CloudOff, text: 'Not saved, retrying' };
      case 'conflict': case 'lost': return { icon: AlertTriangle, text: 'Not saved' };
      default: return { icon: Check, text: session.lastSavedAt ? `Saved ${relativeTime(session.lastSavedAt).toLowerCase()}` : 'Saved' };
    }
  })();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border bg-background px-2 md:px-3">
        <Tooltip delayDuration={300}>
          <TooltipTrigger asChild>
            <Button asChild variant="ghost" size="icon" className="h-8 w-8 shrink-0">
              <Link to={`/office/${KIND_PATH[doc.kind]}`} aria-label="Back to Office"><ArrowLeft className="h-4 w-4" /></Link>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Back to Office</TooltipContent>
        </Tooltip>
        <KindIcon kind={doc.kind} className="h-[18px] w-[18px]" />
        {canEdit(doc.my_role) && !isPhone ? (
          <button
            type="button"
            onClick={() => setRenaming(true)}
            className="min-w-0 truncate rounded px-1.5 py-1 text-left text-[14px] font-semibold hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title="Rename"
          >
            {title}
          </button>
        ) : <h2 className="min-w-0 truncate px-1.5 text-[14px] font-semibold">{title}</h2>}
        <span className="ml-1 hidden shrink-0 items-center gap-1 text-[12px] text-muted-foreground sm:flex" aria-live="polite">
          <status.icon className={'h-3.5 w-3.5' + ('spin' in status && status.spin ? ' animate-spin' : '')} aria-hidden />
          {status.text}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button size="sm" variant={canManage(doc.my_role) ? 'default' : 'outline'} className="h-8 gap-1.5" onClick={() => setShareOpen(true)}>
            <Share2 className="h-4 w-4" /><span className="hidden sm:inline">Share</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="More actions">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <MoreHorizontal className="h-4 w-4" />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {canEdit(doc.my_role) ? <DropdownMenuItem onSelect={() => setHistoryOpen(true)}><History className="mr-2 h-4 w-4" />Version history</DropdownMenuItem> : null}
              <DropdownMenuItem onSelect={() => void makeCopy()}><Copy className="mr-2 h-4 w-4" />Make a copy</DropdownMenuItem>
              <DropdownMenuSeparator />
              {doc.kind === 'sheet' ? (
                <>
                  <DropdownMenuItem onSelect={() => void download('xlsx')}><FileSpreadsheet className="mr-2 h-4 w-4" />Download as Excel (.xlsx)</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void download('csv')}><Download className="mr-2 h-4 w-4" />Download this sheet as .csv</DropdownMenuItem>
                </>
              ) : null}
              <DropdownMenuItem onSelect={() => void print()}><Printer className="mr-2 h-4 w-4" />Print or save as PDF</DropdownMenuItem>
              {canManage(doc.my_role) ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setMoveOpen(true)}><FolderInput className="mr-2 h-4 w-4" />File in a drive</DropdownMenuItem>
                  <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => void trash()}><Trash2 className="mr-2 h-4 w-4" />Move to trash</DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {session.saveState === 'conflict' ? (
        <Banner tone="danger" icon={AlertTriangle} actions={<>
          <Button size="sm" variant="outline" className="h-7" onClick={() => void session.discardMine()}>Use the saved version</Button>
          <Button size="sm" variant="outline" className="h-7" disabled={busy === 'copy'} onClick={() => void saveMineAsCopy()}>Save mine as a copy</Button>
          <Button size="sm" className="h-7" onClick={() => void session.keepMine()}>Keep mine</Button>
        </>}>
          Someone saved a newer version while you were editing. Your latest changes aren't saved yet.
        </Banner>
      ) : session.saveState === 'lost' ? (
        <Banner tone="danger" icon={AlertTriangle} actions={<>
          <Button size="sm" variant="outline" className="h-7" onClick={() => void session.discardMine()}>Discard mine</Button>
          <Button size="sm" className="h-7" disabled={busy === 'copy'} onClick={() => void saveMineAsCopy()}>Save mine as a copy</Button>
        </>}>
          {editorName ? `${editorName} is editing now` : 'You can no longer edit this'}, so your latest changes weren't saved.
        </Banner>
      ) : session.mode === 'watching' ? (
        <Banner icon={Eye} actions={!session.editorId ? <Button size="sm" className="h-7" onClick={() => void session.startEditing()}>Start editing</Button> : undefined}>
          {session.editorId
            ? <><span className="font-medium">{editorName}</span> is editing. You'll see their changes here as they're saved.</>
            : 'Nobody is editing right now.'}
        </Banner>
      ) : session.mode === 'viewing' && isPhone && canEdit(doc.my_role) ? (
        <Banner icon={Smartphone}>Editing works on a computer or tablet. This is a read-only view.</Banner>
      ) : session.saveState === 'error' ? (
        <Banner tone="warning" icon={CloudOff} actions={<Button size="sm" variant="outline" className="h-7" onClick={() => void session.saveNow()}>Try now</Button>}>
          {session.error ?? 'Saving didn\'t work.'} Flow keeps trying; don't close this tab yet.
        </Banner>
      ) : null}

      <div className="relative min-h-0 flex-1">
        {failed ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            <p className="text-[14px] font-medium">The editor couldn't start</p>
            <p className="max-w-sm text-[13px] text-muted-foreground">{failed}</p>
            <Button size="sm" variant="outline" onClick={() => window.location.reload()}>Reload</Button>
          </div>
        ) : (
          <Suspense fallback={<EditorLoading label={`Loading ${doc.kind === 'doc' ? 'Docs' : 'Sheets'}…`} />}>
            <UniverHost
              key={`${session.loaded.key}:${readOnly ? 'r' : 'w'}:${isPhone ? 'p' : 'd'}`}
              kind={doc.kind}
              unitId={doc.id}
              title={title}
              content={session.loaded.content}
              readOnly={readOnly}
              compact={isPhone}
              dark={resolvedTheme === 'dark'}
              onChange={session.markDirty}
              onReady={session.onEditorReady}
              onError={(e) => setFailed(e instanceof Error ? e.message : 'Unknown error')}
            />
          </Suspense>
        )}
      </div>

      <TitleDialog open={renaming} onOpenChange={setRenaming} heading="Rename" initial={title} submitLabel="Rename" onSubmit={rename} />
      <ShareDialog target={mine} open={shareOpen} onOpenChange={setShareOpen} />
      <HistoryDialog
        docId={doc.id}
        title={title}
        open={historyOpen}
        onOpenChange={setHistoryOpen}
        canRestore={session.mode === 'editing'}
        onRestored={(newId) => {
          if (newId) navigate(officeHref(doc.kind, newId));
          else void session.reload();
        }}
      />
      <MoveDialog target={mine} open={moveOpen} onOpenChange={setMoveOpen} />
    </div>
  );
}

export default function EditorPage() {
  const params = useParams<{ kindPath: string; id: string }>();
  const kind: OfficeKind | null = params.kindPath === 'docs' ? 'doc' : params.kindPath === 'sheets' ? 'sheet' : null;
  const id = params.id ?? '';
  const opened = useQuery({
    queryKey: ['office', 'open', id],
    queryFn: () => officeApi.open(id),
    enabled: Boolean(kind && id),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });

  if (!kind) return <NotFoundState />;
  if (opened.isLoading) return <EditorLoading />;
  if (opened.isError || !opened.data) return <NotFoundState message={opened.error instanceof Error ? opened.error.message : undefined} />;
  // A link with the wrong kind in it: go to the right editor.
  if (opened.data.kind !== kind) return <WrongKind kind={opened.data.kind} id={id} />;
  return <Editor key={id} doc={opened.data} />;
}

function WrongKind({ kind, id }: { kind: OfficeKind; id: string }) {
  const navigate = useNavigate();
  useEffect(() => { navigate(officeHref(kind, id), { replace: true }); }, [kind, id, navigate]);
  return null;
}

function NotFoundState({ message }: { message?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
      <p className="text-[14px] font-medium">This document can't be opened</p>
      <p className="max-w-sm text-[13px] text-muted-foreground">
        {message && !/not found/i.test(message) ? message : 'It may have been deleted, or it hasn\'t been shared with you.'}
      </p>
      <Button asChild size="sm" variant="outline"><Link to="/office">Back to Office</Link></Button>
    </div>
  );
}
