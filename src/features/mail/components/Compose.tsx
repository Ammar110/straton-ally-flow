import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertTriangle, ChevronDown, Clock, FilePlus2, MailWarning, Maximize2, Minimize2, MoreHorizontal, Paperclip, PenLine, Send, Trash2, X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import {
  useAccounts, useDeleteMessages, useSaveDraft, useScheduleSend, useSend, type Outgoing, type OutgoingAttachment,
} from '../api';
import { closeCompose, setComposeExpanded, setComposeMinimized, useCompose, type ComposeWindow } from '../compose-store';
import { accountName, fileSize } from '../format';
import { useBlocked, useContacts, useRecentRecipients, useSaveTemplate, useSignatures, useTemplates } from '../prefs-api';
import { htmlToText, isBlankHtml, parseAddressList, resolveNames, textToHtml } from '../rich';
import { anHourFromNow } from '../times';
import type { Importance, MailContact, MailContactGroup, MailSignature, MailTemplate, Sensitivity } from '../types';
import { AccountTile } from './AccountTile';
import { NameDialog } from './MailDialogs';
import { RichEditor, type RichEditorHandle } from './RichEditor';

const MAX_BYTES = 25 * 1024 * 1024;
const AUTOSAVE_MS = 5000;
const UNDO_SECONDS = 5;

function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error(`${file.name} could not be read.`));
    reader.readAsDataURL(file);
  });
}

/** The composers, wherever they were opened from. Lives in the Mail page. */
export function ComposeHost() {
  const windows = useCompose();
  return (
    <>
      {windows.map((window) => <Composer key={window.id} window={window} />)}
    </>
  );
}

function Composer({ window }: { window: ComposeWindow }) {
  const seed = window.seed;
  const accounts = useAccounts();
  const list = useMemo(() => accounts.data ?? [], [accounts.data]);
  const [accountId, setAccountId] = useState(seed.accountId ?? list[0]?.id ?? '');
  const [to, setTo] = useState(seed.to ?? '');
  const [cc, setCc] = useState(seed.cc ?? '');
  const [bcc, setBcc] = useState(seed.bcc ?? '');
  const [showCc, setShowCc] = useState(Boolean(seed.cc || seed.bcc));
  const [subject, setSubject] = useState(seed.subject ?? '');
  const [html, setHtml] = useState(seed.html ?? (seed.text ? textToHtml(seed.text) : ''));
  const [attachments, setAttachments] = useState<OutgoingAttachment[]>(seed.attachments ?? []);
  const [draft, setDraft] = useState(seed.draft ?? null);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [error, setError] = useState('');
  const [importance, setImportance] = useState<Importance>('normal');
  const [sensitivity, setSensitivity] = useState<Sensitivity>('normal');
  const [readReceipt, setReadReceipt] = useState(false);
  const [deliveryReceipt, setDeliveryReceipt] = useState(false);
  const [undo, setUndo] = useState<number | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleAt, setScheduleAt] = useState(anHourFromNow());
  const [templateOpen, setTemplateOpen] = useState(false);

  const send = useSend();
  const schedule = useScheduleSend();
  const save = useSaveDraft();
  const discard = useDeleteMessages();
  const saveTemplate = useSaveTemplate();
  const signatures = useSignatures();
  const templates = useTemplates();
  const contactsQuery = useContacts('');
  const recent = useRecentRecipients();
  const blocked = useBlocked();

  const editor = useRef<RichEditorHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const saving = useRef<Promise<unknown> | null>(null);
  const signed = useRef(false);
  /** Set once the person touches the message, so the signature never overwrites it. */
  const typed = useRef(false);
  /** The message as it was when Send was pressed, while Undo is offered. */
  const pending = useRef<Outgoing | null>(null);

  const account = list.find((a) => a.id === accountId) ?? list[0];
  useEffect(() => {
    if (!accountId && list[0]) setAccountId(list[0].id);
  }, [accountId, list]);

  const contacts: MailContact[] = useMemo(() => contactsQuery.data?.contacts ?? [], [contactsQuery.data]);

  const groups: MailContactGroup[] = useMemo(() => contactsQuery.data?.groups ?? [], [contactsQuery.data]);

  const change = <T,>(setter: (value: T) => void) => (value: T) => {
    typed.current = true;
    setter(value);
    setDirty(true);
  };

  // The default signature adds itself once, for a new message or a reply.
  useEffect(() => {
    if (signed.current || seed.draft || !signatures.data || !editor.current) return;
    signed.current = true;
    if (typed.current) return;
    const kind = seed.kind ?? 'new';
    const signature = signatures.data.find((s) => s.is_default && (
      kind === 'forward' ? s.auto_forward : kind === 'reply' ? s.auto_reply : s.auto_new
    ));
    if (!signature) return;
    // Keep whatever is in the editor now; the signature only goes around it.
    const body = editor.current.getHtml() || seed.html || (seed.text ? textToHtml(seed.text) : '');
    editor.current.setHtml(kind === 'reply' || kind === 'forward' ? `${signature.html}${body}` : `${body}${signature.html}`);
    setDirty(false);
  }, [seed, signatures.data]);

  useEffect(() => { if (seed.focusBody) globalThis.setTimeout(() => editor.current?.focus(), 60); }, [seed.focusBody]);

  const hasContent = Boolean(to.trim() || cc.trim() || bcc.trim() || subject.trim() || !isBlankHtml(html) || attachments.length);

  const mail = useCallback((): Outgoing => ({
    to, cc, bcc, subject,
    text: htmlToText(html),
    html,
    attachments,
    inReplyTo: seed.inReplyTo,
    references: seed.references,
    answering: seed.answering,
    draft,
    importance,
    sensitivity,
    readReceipt,
    deliveryReceipt,
  }), [to, cc, bcc, subject, html, attachments, draft, importance, sensitivity, readReceipt, deliveryReceipt, seed.answering, seed.inReplyTo, seed.references]);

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
    const timer = globalThis.setTimeout(() => { saveDraft().catch(() => {}); }, AUTOSAVE_MS);
    return () => globalThis.clearTimeout(timer);
  }, [dirty, hasContent, saveDraft, send.isPending, to, cc, bcc, subject, html, attachments]);

  const close = async () => {
    setUndo(null);
    if (dirty && hasContent && !send.isPending) {
      try {
        await saveDraft();
        toast('Saved to Drafts');
      } catch (e) {
        toast.error(`The draft could not be saved: ${(e as Error).message}`);
      }
    }
    closeCompose(window.id);
  };

  const throwAway = () => {
    if (draft && account) discard.mutate({ accountId: account.id, folder: draft.folder, uids: [draft.uid] });
    closeCompose(window.id);
  };

  const performSend = useCallback(async () => {
    if (!account || !pending.current) return;
    const sending = pending.current;
    setUndo(null);
    try {
      const result = await send.mutateAsync({ accountId: account.id, mail: sending });
      closeCompose(window.id);
      toast.success('Sent');
      result.warnings.forEach((warning) => toast(warning));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [account, send, window.id]);

  const submit = () => {
    if (!account) return;
    setError('');
    if (!to.trim() && !cc.trim() && !bcc.trim()) {
      setError('Add at least one recipient.');
      return;
    }
    if (isBlankHtml(html) && attachments.length === 0 && !subject.trim()) {
      setError('Write a message, a subject or add an attachment.');
      return;
    }
    pending.current = mail();
    setUndo(UNDO_SECONDS);
  };

  useEffect(() => {
    if (undo === null) return undefined;
    if (undo <= 0) {
      void performSend();
      return undefined;
    }
    const timer = globalThis.setTimeout(() => setUndo((value) => (value === null ? null : value - 1)), 1000);
    return () => globalThis.clearTimeout(timer);
  }, [undo, performSend]);

  const scheduleSend = async () => {
    if (!account) return;
    setError('');
    if (!to.trim() && !cc.trim() && !bcc.trim()) {
      setError('Add at least one recipient.');
      return;
    }
    const when = new Date(scheduleAt);
    if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() + 60_000) {
      setError('Choose a time at least a minute from now.');
      return;
    }
    try {
      await schedule.mutateAsync({ accountId: account.id, sendAt: when, mail: mail() });
      closeCompose(window.id);
      toast.success(`Scheduled for ${when.toLocaleString()}`);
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

  const insertSignature = (signature: MailSignature) => {
    editor.current?.insertHtml(signature.html);
    setDirty(true);
  };

  const insertTemplate = (template: MailTemplate) => {
    if (!subject.trim() && template.subject) {
      setSubject(template.subject);
    }
    editor.current?.insertHtml(template.html);
    setDirty(true);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && undo === null) {
      event.preventDefault();
      submit();
    }
  };

  const recipients = useMemo(
    () => parseAddressList([to, cc, bcc].filter(Boolean).join(', ')).filter((entry) => entry.address),
    [to, cc, bcc],
  );
  const ownDomain = account?.email.split('@')[1]?.toLowerCase() ?? '';
  const external = [...new Set(recipients
    .filter((entry) => ownDomain && !entry.address.toLowerCase().endsWith(`@${ownDomain}`))
    .map((entry) => entry.address))];
  const blockedHits = recipients.filter((entry) => (blocked.data ?? []).some((b) => b.address.toLowerCase() === entry.address.toLowerCase()));
  const tooMany = recipients.length > 20;

  const fieldRow = 'flex min-h-10 items-center gap-2 border-b border-border px-4';
  const fieldInput = 'h-10 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground';

  if (window.minimized) {
    return (
      <div className="fixed bottom-4 right-4 z-40 flex h-10 w-[min(340px,calc(100vw-2rem))] items-center gap-2 rounded-lg border border-border bg-background px-3 shadow-lg">
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{subject.trim() || 'New message'}</span>
        <button type="button" aria-label="Expand" onClick={() => setComposeMinimized(window.id, false)} className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
        <button type="button" aria-label="Discard" onClick={throwAway} className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-destructive">
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) void close(); }} modal={false}>
      <DialogContent
        onKeyDown={onKeyDown}
        onInteractOutside={(event) => event.preventDefault()}
        className={cn(
          'flex max-h-[calc(100dvh-1rem)] flex-col gap-0 overflow-visible rounded-lg p-0 sm:rounded-lg',
          'bottom-0 left-0 right-0 top-auto translate-x-0 translate-y-0 lg:bottom-4 lg:left-auto lg:right-4 lg:top-auto',
          window.expanded ? 'h-[min(780px,calc(100dvh-1rem))] sm:max-w-4xl' : 'h-[min(680px,calc(100dvh-1rem))] sm:max-w-2xl',
          '[&>button:last-child]:hidden',
        )}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => { event.preventDefault(); void addFiles(event.dataTransfer.files); }}
      >
        <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-3">
          <DialogTitle className="min-w-0 flex-1 truncate text-[14px] font-semibold">{subject.trim() || 'New message'}</DialogTitle>
          <DialogDescription className="sr-only">Write an email. Press Ctrl and Enter to send.</DialogDescription>
          <button type="button" aria-label={window.expanded ? 'Restore size' : 'Expand'} onClick={() => setComposeExpanded(window.id, !window.expanded)} className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
            {window.expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
          <button type="button" aria-label="Minimise" onClick={() => setComposeMinimized(window.id, true)} className="hidden h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:flex">
            <Minimize2 className="h-4 w-4" />
          </button>
          <button type="button" aria-label="Close and keep as draft" onClick={() => void close()} className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        {list.length > 1 ? (
          <label className={fieldRow}>
            <span className="w-12 shrink-0 text-[13px] text-muted-foreground">From</span>
            {account ? <AccountTile account={account} /> : null}
            <select
              value={account?.id ?? ''}
              onChange={(event) => change(setAccountId)(event.target.value)}
              disabled={Boolean(draft)}
              className={cn(fieldInput, 'cursor-pointer appearance-none disabled:cursor-default')}
              aria-label="Send from"
            >
              {list.map((a) => <option key={a.id} value={a.id}>{accountName(a)} · {a.email}</option>)}
            </select>
          </label>
        ) : null}

        <RecipientField
          id="compose-to"
          label="To"
          value={to}
          onChange={change(setTo)}
          contacts={contacts}
          groups={groups}
          recent={recent.data ?? []}
          trailing={!showCc ? (
            <button type="button" onClick={() => setShowCc(true)} className="shrink-0 text-[12px] text-muted-foreground hover:text-foreground">Cc Bcc</button>
          ) : null}
        />
        {showCc ? (
          <>
            <RecipientField id="compose-cc" label="Cc" value={cc} onChange={change(setCc)} contacts={contacts} groups={groups} recent={recent.data ?? []} />
            <RecipientField id="compose-bcc" label="Bcc" value={bcc} onChange={change(setBcc)} contacts={contacts} groups={groups} recent={recent.data ?? []} />
          </>
        ) : null}

        {blockedHits.length > 0 || external.length > 0 || tooMany ? (
          <div className="shrink-0 space-y-1 border-b border-border bg-warning/5 px-4 py-2 text-[12px] text-muted-foreground">
            {blockedHits.length > 0 ? (
              <p className="flex items-start gap-2 text-warning-foreground">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
                <span>You blocked {blockedHits.map((entry) => entry.address).join(', ')}. Their mail goes to Junk.</span>
              </p>
            ) : null}
            {external.length > 0 ? (
              <p className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
                <span>Outside your organisation: {external.join(', ')}.</span>
              </p>
            ) : null}
            {tooMany ? <p>This message goes to {recipients.length} people.</p> : null}
          </div>
        ) : null}

        <div className={fieldRow}>
          <label htmlFor="compose-subject" className="w-12 shrink-0 text-[13px] text-muted-foreground">Subject</label>
          <input
            id="compose-subject"
            className={fieldInput}
            value={subject}
            onChange={(event) => change(setSubject)(event.target.value)}
            maxLength={900}
          />
        </div>

        <RichEditor ref={editor} initialHtml={html} onChange={(value) => { typed.current = true; setHtml(value); setDirty(true); }} />

        {attachments.length > 0 ? (
          <ul className="flex max-h-24 shrink-0 flex-wrap gap-2 overflow-y-auto px-4 pb-2" aria-label="Attachments">
            {attachments.map((attachment, index) => (
              <li key={`${attachment.name}-${index}`} className="flex max-w-[240px] items-center gap-2 rounded-md border border-border py-1 pl-2.5 pr-1 text-[12px]">
                <Paperclip className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 truncate">{attachment.name}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">{fileSize(attachment.size)}</span>
                <button
                  type="button"
                  aria-label={`Remove ${attachment.name}`}
                  onClick={() => { setAttachments((list) => list.filter((_, i) => i !== index)); setDirty(true); }}
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {error ? <p role="alert" className="mx-4 mb-2 shrink-0 rounded-md bg-destructive/10 px-3 py-2 text-[13px] text-destructive">{error}</p> : null}

        {undo !== null ? (
          <div className="flex shrink-0 items-center gap-2 border-t border-border bg-warning/10 px-3 py-2 text-[12px]">
            <MailWarning className="h-4 w-4 shrink-0 text-warning" aria-hidden />
            <span className="min-w-0 flex-1">Sending in {undo}s.</span>
            <button type="button" onClick={() => setUndo(null)} className="rounded px-2 py-1 font-medium text-foreground hover:bg-muted">
              Undo
            </button>
          </div>
        ) : null}

        <div className="flex shrink-0 flex-wrap items-center gap-1 border-t border-border px-2 py-1.5">
          <div className="flex items-center">
            <Button
              type="button"
              onClick={submit}
              disabled={send.isPending || schedule.isPending || !account || undo !== null}
              size="sm"
              className="h-8 gap-1.5 rounded-r-none"
            >
              <Send className="h-3.5 w-3.5" />
              {send.isPending ? 'Sending…' : 'Send'}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" size="sm" aria-label="Send options" className="h-8 rounded-l-none border-l border-primary-foreground/25 px-1.5">
                  <ChevronDown className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-60">
                <DropdownMenuItem onSelect={() => { setScheduleAt(anHourFromNow()); setScheduleOpen(true); }}>
                  <Clock className="mr-2 h-4 w-4 text-muted-foreground" />
                  Schedule send…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-[12px] font-medium text-muted-foreground">Importance</DropdownMenuLabel>
                {(['high', 'normal', 'low'] as const).map((level) => (
                  <DropdownMenuCheckboxItem key={level} checked={importance === level} onCheckedChange={() => change(setImportance)(level)}>
                    {level === 'high' ? 'High importance' : level === 'low' ? 'Low importance' : 'Normal importance'}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <button type="button" onClick={() => fileInput.current?.click()} aria-label="Attach files" title="Attach files" className="ml-1 flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
            <Paperclip className="h-4 w-4" />
          </button>
          <input ref={fileInput} type="file" multiple hidden onChange={(event) => { void addFiles(event.target.files); event.target.value = ''; }} />

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="gap-1 px-2 text-[12px]" aria-label="Insert a signature or template">
                <PenLine className="h-3.5 w-3.5" />
                Insert
                <ChevronDown className="h-3 w-3" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-60">
              <DropdownMenuLabel className="text-[12px] font-medium text-muted-foreground">Signature</DropdownMenuLabel>
              {(signatures.data?.length ?? 0) === 0 ? <DropdownMenuItem disabled>No signatures yet</DropdownMenuItem> : null}
              {(signatures.data ?? []).map((signature) => (
                <DropdownMenuItem key={signature.id} onSelect={() => insertSignature(signature)}>
                  <span className="truncate">{signature.name}</span>
                  {signature.is_default ? <span className="ml-auto pl-3 text-[11px] text-muted-foreground">Default</span> : null}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[12px] font-medium text-muted-foreground">Template</DropdownMenuLabel>
              {(templates.data?.length ?? 0) === 0 ? <DropdownMenuItem disabled>No templates yet</DropdownMenuItem> : null}
              {(templates.data ?? []).map((template) => (
                <DropdownMenuItem key={template.id} onSelect={() => insertTemplate(template)}>
                  <span className="truncate">{template.name}</span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setTemplateOpen(true)}>
                <FilePlus2 className="mr-2 h-4 w-4 text-muted-foreground" />
                Save as template…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="px-2" aria-label="Message options">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64">
              <DropdownMenuLabel className="text-[12px] font-medium text-muted-foreground">Sensitivity</DropdownMenuLabel>
              {(['normal', 'personal', 'private', 'confidential'] as const).map((level) => (
                <DropdownMenuCheckboxItem key={level} checked={sensitivity === level} onCheckedChange={() => change(setSensitivity)(level)}>
                  {level === 'normal' ? 'Normal' : level.charAt(0).toUpperCase() + level.slice(1)}
                </DropdownMenuCheckboxItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem checked={readReceipt} onCheckedChange={() => change(setReadReceipt)(!readReceipt)}>
                Request a read receipt
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem checked={deliveryReceipt} onCheckedChange={() => change(setDeliveryReceipt)(!deliveryReceipt)}>
                Request a delivery receipt
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <span className="ml-2 min-w-0 truncate text-[12px] text-muted-foreground" aria-live="polite">
            {save.isPending ? 'Saving…' : savedAt ? `Draft saved ${savedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
          </span>
          <button type="button" onClick={throwAway} aria-label="Discard" title="Discard" className="ml-auto flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-destructive">
            <Trash2 className="h-4 w-4" />
          </button>
        </div>

        <Dialog open={scheduleOpen} onOpenChange={setScheduleOpen}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader>
              <DialogTitle className="text-[15px]">Schedule send</DialogTitle>
              <DialogDescription className="text-[13px]">Flow sends it at this time, even after you close Mail.</DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="compose-schedule" className="text-[13px]">Send at</Label>
              <Input id="compose-schedule" type="datetime-local" value={scheduleAt} onChange={(event) => setScheduleAt(event.target.value)} />
              {error ? <p role="alert" className="text-[12px] text-destructive">{error}</p> : null}
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setScheduleOpen(false)}>Cancel</Button>
              <Button type="button" onClick={() => void scheduleSend()} disabled={schedule.isPending}>
                {schedule.isPending ? 'Scheduling…' : 'Schedule'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {templateOpen ? (
          <NameDialog
            title="Save as template"
            label="Template name"
            action="Save"
            onSubmit={async (name) => { await saveTemplate.mutateAsync({ name, subject, html }); }}
            onClose={() => setTemplateOpen(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** To, Cc and Bcc: a contact's name becomes their address, and groups expand. */
function RecipientField({
  id, label, value, onChange, contacts, groups, recent, trailing,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  contacts: MailContact[];
  groups: MailContactGroup[];
  recent: { name: string; address: string }[];
  trailing?: React.ReactNode;
}) {
  const [focused, setFocused] = useState(false);
  const token = value.slice(value.lastIndexOf(',') + 1).trim().toLowerCase();
  const matches = useMemo(() => {
    const chosen = new Set(parseAddressList(value).map((entry) => entry.address.toLowerCase()));
    const pool = [
      ...contacts.map((contact) => ({ id: contact.id, name: contact.name, address: contact.email })),
      ...recent.map((entry) => ({ id: `recent-${entry.address}`, name: entry.name, address: entry.address })),
    ];
    const seen = new Set<string>();
    return pool.filter((entry) => {
      const address = entry.address.toLowerCase();
      if (!address || chosen.has(address) || seen.has(address)) return false;
      if (token && !entry.name.toLowerCase().includes(token) && !address.includes(token)) return false;
      seen.add(address);
      return true;
    }).slice(0, 6);
  }, [contacts, recent, token, value]);

  const groupMatches = useMemo(
    () => groups.filter((group) => !token || group.name.toLowerCase().includes(token)).slice(0, 3),
    [groups, token],
  );

  const append = (text: string) => {
    const base = value.replace(/,\s*$/, '').trim();
    onChange(base ? `${base}, ${text}` : text);
  };

  const groupText = (group: MailContactGroup) => group.contactIds
    .map((contactId) => contacts.find((contact) => contact.id === contactId))
    .filter((contact): contact is MailContact => Boolean(contact))
    .map((contact) => (contact.name ? `${contact.name} <${contact.email}>` : contact.email))
    .join(', ');

  const open = focused && (matches.length > 0 || groupMatches.length > 0);

  return (
    <div className="relative flex min-h-10 items-center gap-2 border-b border-border px-4">
      <label htmlFor={id} className="w-12 shrink-0 text-[13px] text-muted-foreground">{label}</label>
      <input
        id={id}
        className="h-10 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          const resolved = resolveNames(value, contacts);
          if (resolved !== value) onChange(resolved);
        }}
        autoComplete="off"
        spellCheck={false}
        placeholder="name@example.com"
      />
      {trailing}
      {open ? (
        <ul className="absolute left-3 right-3 top-full z-20 max-h-64 overflow-y-auto rounded-md border border-border bg-popover p-1 shadow-md" role="listbox" aria-label={`${label} suggestions`}>
          {groupMatches.map((group) => (
            <li key={group.id}>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => { const text = groupText(group); if (text) append(text); }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] hover:bg-muted"
              >
                <span className="truncate font-medium">{group.name}</span>
                <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">Group</span>
              </button>
            </li>
          ))}
          {matches.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => append(entry.name ? `${entry.name} <${entry.address}>` : entry.address)}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] hover:bg-muted"
              >
                <span className="min-w-0 truncate">{entry.name || entry.address}</span>
                {entry.name ? <span className="ml-auto min-w-0 truncate pl-2 text-[11px] text-muted-foreground">{entry.address}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
