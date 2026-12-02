import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Paperclip, Send, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { useAccounts, useDeleteMessages, useSaveDraft, useSend, type Outgoing, type OutgoingAttachment } from '../api';
import { closeCompose, useCompose, type ComposeSeed } from '../compose-store';
import { accountName, fileSize } from '../format';
import { AccountTile } from './AccountTile';

const MAX_BYTES = 25 * 1024 * 1024;
const AUTOSAVE_MS = 5000;

function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error(`${file.name} could not be read.`));
    reader.readAsDataURL(file);
  });
}

/** The composer, wherever it was opened from. Lives in the Mail page. */
export function ComposeHost() {
  const compose = useCompose();
  if (!compose) return null;
  return <Composer key={compose.key} seed={compose.seed} />;
}

function Composer({ seed }: { seed: ComposeSeed }) {
  const accounts = useAccounts();
  const list = useMemo(() => accounts.data ?? [], [accounts.data]);
  const [accountId, setAccountId] = useState(seed.accountId ?? list[0]?.id ?? '');
  const [to, setTo] = useState(seed.to ?? '');
  const [cc, setCc] = useState(seed.cc ?? '');
  const [bcc, setBcc] = useState(seed.bcc ?? '');
  const [showCc, setShowCc] = useState(Boolean(seed.cc || seed.bcc));
  const [subject, setSubject] = useState(seed.subject ?? '');
  const [text, setText] = useState(seed.text ?? '');
  const [attachments, setAttachments] = useState<OutgoingAttachment[]>(seed.attachments ?? []);
  const [draft, setDraft] = useState(seed.draft ?? null);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [error, setError] = useState('');
  const send = useSend();
  const save = useSaveDraft();
  const discard = useDeleteMessages();
  const fileInput = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const saving = useRef<Promise<unknown> | null>(null);

  const account = list.find((a) => a.id === accountId) ?? list[0];
  useEffect(() => {
    if (!accountId && list[0]) setAccountId(list[0].id);
  }, [accountId, list]);

  const toField = useRef<HTMLInputElement>(null);
  /** A reply starts in the text, above the quote; a new message in To. */
  const focusFirst = (event: Event) => {
    event.preventDefault();
    if (seed.focusBody && body.current) {
      body.current.focus();
      body.current.setSelectionRange(0, 0);
      body.current.scrollTop = 0;
    } else {
      toField.current?.focus();
    }
  };

  const change = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setDirty(true);
  };

  const mail = useCallback((): Outgoing => ({
    to, cc, bcc, subject, text, attachments, draft,
    inReplyTo: seed.inReplyTo, references: seed.references, answering: seed.answering,
  }), [to, cc, bcc, subject, text, attachments, draft, seed.inReplyTo, seed.references, seed.answering]);

  const hasContent = Boolean(to.trim() || cc.trim() || bcc.trim() || subject.trim() || text.trim() || attachments.length);

  const saveDraft = useCallback(async () => {
    if (!account || !hasContent) return;
    if (saving.current) await saving.current.catch(() => {});
    const run = save.mutateAsync({ accountId: account.id, mail: mail() }).then((saved) => {
      if (saved.draft.uid) {
        const where = { folder: saved.draft.folder, uid: saved.draft.uid };
        setDraft(where);
        // The saved copy holds the files now; point at them instead of uploading again.
        setAttachments(saved.attachments.map((a) => ({ name: a.filename, type: a.type, size: a.size, ref: { ...where, part: a.part } })));
      }
      setSavedAt(new Date());
      setDirty(false);
    });
    saving.current = run;
    try {
      await run;
    } finally {
      if (saving.current === run) saving.current = null;
    }
  }, [account, hasContent, save, mail]);

  // Saves to Drafts a few seconds after typing stops.
  useEffect(() => {
    if (!dirty || !hasContent || send.isPending) return undefined;
    const timer = window.setTimeout(() => { saveDraft().catch(() => {}); }, AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [dirty, hasContent, saveDraft, send.isPending, to, cc, bcc, subject, text, attachments]);

  const close = async () => {
    if (dirty && hasContent && !send.isPending) {
      try {
        await saveDraft();
        toast('Saved to Drafts');
      } catch (e) {
        toast.error(`The draft could not be saved: ${(e as Error).message}`);
      }
    }
    closeCompose();
  };

  const throwAway = () => {
    if (draft && account) discard.mutate({ accountId: account.id, folder: draft.folder, uids: [draft.uid] });
    closeCompose();
  };

  const submit = async () => {
    if (!account) return;
    setError('');
    if (!to.trim() && !cc.trim() && !bcc.trim()) {
      setError('Add at least one recipient.');
      return;
    }
    if (saving.current) await saving.current.catch(() => {});
    try {
      const result = await send.mutateAsync({ accountId: account.id, mail: mail() });
      closeCompose();
      toast.success('Sent');
      result.warnings.forEach((w) => toast(w));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const total = attachments.reduce((sum, a) => sum + a.size, 0) + [...files].reduce((sum, f) => sum + f.size, 0);
    if (total > MAX_BYTES) {
      setError('Attachments can be up to 25 MB in all.');
      return;
    }
    try {
      const added = await Promise.all([...files].map(async (file) => ({
        name: file.name, type: file.type || 'application/octet-stream', size: file.size, data: await readBase64(file),
      })));
      setAttachments((list) => [...list, ...added]);
      setDirty(true);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void submit();
    }
  };

  const fieldRow = 'flex min-h-10 items-center gap-2 border-b border-border px-4';
  const fieldInput = 'h-10 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground';

  return (
    <Dialog open onOpenChange={(open) => { if (!open) void close(); }} modal={false}>
      <DialogContent
        onKeyDown={onKeyDown}
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={focusFirst}
        className="flex h-[100dvh] max-w-none flex-col gap-0 rounded-none p-0 sm:h-[min(640px,calc(100dvh-4rem))] sm:max-w-2xl sm:rounded-lg lg:bottom-6 lg:left-auto lg:right-6 lg:top-auto lg:translate-x-0 lg:translate-y-0 [&>button:last-child]:hidden"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); void addFiles(e.dataTransfer.files); }}
      >
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
          <DialogTitle className="min-w-0 flex-1 truncate text-[14px] font-semibold">{subject.trim() || 'New message'}</DialogTitle>
          <DialogDescription className="sr-only">Write an email. Press Ctrl and Enter to send.</DialogDescription>
          <button type="button" onClick={() => void close()} aria-label="Close and keep as draft" className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        {list.length > 1 ? (
          <label className={fieldRow}>
            <span className="w-12 shrink-0 text-[13px] text-muted-foreground">From</span>
            {account ? <AccountTile account={account} /> : null}
            <select
              value={account?.id ?? ''}
              onChange={(e) => change(setAccountId)(e.target.value)}
              disabled={Boolean(draft)}
              className={cn(fieldInput, 'cursor-pointer appearance-none disabled:cursor-default')}
              aria-label="Send from"
            >
              {list.map((a) => <option key={a.id} value={a.id}>{accountName(a)} · {a.email}</option>)}
            </select>
          </label>
        ) : null}
        <div className={fieldRow}>
          <label htmlFor="compose-to" className="w-12 shrink-0 text-[13px] text-muted-foreground">To</label>
          <input id="compose-to" className={fieldInput} ref={toField} value={to} onChange={(e) => change(setTo)(e.target.value)} autoComplete="off" spellCheck={false} placeholder="name@example.com" />
          {!showCc ? <button type="button" onClick={() => setShowCc(true)} className="shrink-0 text-[12px] text-muted-foreground hover:text-foreground">Cc Bcc</button> : null}
        </div>
        {showCc ? (
          <>
            <div className={fieldRow}>
              <label htmlFor="compose-cc" className="w-12 shrink-0 text-[13px] text-muted-foreground">Cc</label>
              <input id="compose-cc" className={fieldInput} value={cc} onChange={(e) => change(setCc)(e.target.value)} autoComplete="off" spellCheck={false} />
            </div>
            <div className={fieldRow}>
              <label htmlFor="compose-bcc" className="w-12 shrink-0 text-[13px] text-muted-foreground">Bcc</label>
              <input id="compose-bcc" className={fieldInput} value={bcc} onChange={(e) => change(setBcc)(e.target.value)} autoComplete="off" spellCheck={false} />
            </div>
          </>
        ) : null}
        <div className={fieldRow}>
          <label htmlFor="compose-subject" className="w-12 shrink-0 text-[13px] text-muted-foreground">Subject</label>
          <input id="compose-subject" className={fieldInput} value={subject} onChange={(e) => change(setSubject)(e.target.value)} maxLength={900} />
        </div>

        <textarea
          ref={body}
          value={text}
          onChange={(e) => change(setText)(e.target.value)}
          aria-label="Message"
          className="min-h-0 flex-1 resize-none bg-transparent px-4 py-3 text-[14px] leading-relaxed outline-none"
        />

        {attachments.length > 0 ? (
          <ul className="flex shrink-0 flex-wrap gap-2 px-4 pb-2" aria-label="Attachments">
            {attachments.map((a, i) => (
              <li key={`${a.name}-${i}`} className="flex max-w-[240px] items-center gap-2 rounded-md border border-border py-1 pl-2.5 pr-1 text-[12px]">
                <Paperclip className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 truncate">{a.name}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">{fileSize(a.size)}</span>
                <button type="button" aria-label={`Remove ${a.name}`} onClick={() => { setAttachments((list) => list.filter((_, j) => j !== i)); setDirty(true); }} className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
                  <X className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {error ? <p role="alert" className="mx-4 mb-2 shrink-0 rounded-md bg-destructive/10 px-3 py-2 text-[13px] text-destructive">{error}</p> : null}

        <div className="flex h-14 shrink-0 items-center gap-1 border-t border-border px-3">
          <Button onClick={() => void submit()} disabled={send.isPending || !account} size="sm" className="gap-1.5">
            <Send className="h-3.5 w-3.5" />
            {send.isPending ? 'Sending…' : 'Send'}
          </Button>
          <button type="button" onClick={() => fileInput.current?.click()} aria-label="Attach files" className="ml-1 flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
            <Paperclip className="h-4 w-4" />
          </button>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => { void addFiles(e.target.files); e.target.value = ''; }} />
          <span className="ml-2 min-w-0 truncate text-[12px] text-muted-foreground" aria-live="polite">
            {save.isPending ? 'Saving…' : savedAt ? `Draft saved ${savedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
          </span>
          <button type="button" onClick={throwAway} aria-label="Discard" className="ml-auto flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-destructive">
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
