import { useState, type ReactNode } from 'react';
import {
  Archive, ArrowLeft, ChevronDown, Copy as CopyIcon, Download, FileText, Flag, Forward, FolderInput, Inbox, Mail, MoreHorizontal, Pencil,
  Printer, Reply, ReplyAll, RotateCcw, ShieldAlert, Star, Tag, Trash2, Volume2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { downloadAttachment, useDeleteMessages, useMessage, useMoveMessages, useSetFlags, useThread, type MoveTarget } from '../api';
import { openCompose } from '../compose-store';
import {
  categoryDot, displayName, fileSize, folderIcon, formatAddress, formatAddresses, forwardHeader, forwardSubject, fullDate, listDate, plainBody, quote, replySubject,
} from '../format';
import type { Address, FullMessage, MailAccount, MailFolder, MessageRef, MessageSummary } from '../types';
import { useCategories, useRestoreMessages, useSetMeta } from '../prefs-api';
import { printMessage, readAloud, readingText } from '../print';
import { escapeHtml, htmlToText, textToHtml } from '../rich';
import { BlockSenderItem, CategoryDialog, CopyMenu, FollowUpMenu, SnoozeMenu } from './MessageActions';
import { MailBody } from './MailBody';
import { SenderAvatar } from './AccountTile';

function ToolButton({ label, onClick, children, className }: { label: string; onClick?: () => void; children: ReactNode; className?: string }) {
  return (
    <Tooltip delayDuration={300}>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label} onClick={onClick} className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground', className)}>
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

const sameAddress = (a: Address, email: string) => a.address.toLowerCase() === email.toLowerCase();

function replySeed(message: FullMessage, ref: MessageRef, account: MailAccount, all: boolean) {
  const sender = message.replyTo.length ? message.replyTo : message.from ? [message.from] : [];
  const fromMe = message.from ? sameAddress(message.from, account.email) : false;
  // Answering your own sent message goes to the people it was sent to.
  const primary = fromMe ? message.to : sender;
  const to = all ? [...primary, ...(fromMe ? [] : message.to)] : primary;
  const cc = all ? message.cc : [];
  const unique = (list: Address[], skip: Address[] = []) => list.filter((a, i) =>
    !sameAddress(a, account.email) && list.findIndex((b) => sameAddress(b, a.address)) === i && !skip.some((s) => sameAddress(s, a.address)));
  const toList = unique(to);
  return {
    accountId: ref.accountId,
    to: formatAddresses(toList),
    cc: formatAddresses(unique(cc, toList)),
    subject: replySubject(message.subject),
    text: quote(message),
    inReplyTo: message.messageId ?? undefined,
    references: [...message.references, ...(message.messageId ? [message.messageId] : [])],
    answering: { folder: ref.folder, uid: ref.uid },
    kind: 'reply' as const,
    focusBody: true,
  };
}

function AddressLine({ label, list }: { label: string; list: Address[] }) {
  if (list.length === 0) return null;
  return (
    <p className="truncate">
      <span className="text-muted-foreground">{label} </span>
      {list.map((a) => a.name || a.address).join(', ')}
    </p>
  );
}

function ThreadItem({ item, accountId }: { item: MessageSummary; accountId: string }) {
  const [open, setOpen] = useState(false);
  const ref = { accountId, folder: item.folder ?? 'INBOX', uid: item.uid };
  const full = useMessage(open ? ref : null);
  return (
    <li className="rounded-lg border border-border">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/50">
        <SenderAvatar name={item.from?.name ?? ''} address={item.from?.address ?? ''} className="h-6 w-6 rounded text-[10px]" />
        <span className="min-w-0 flex-1 truncate text-[13px]">
          <span className="font-medium">{displayName(item.from)}</span>
          <span className="text-muted-foreground"> · {item.subject || '(no subject)'}</span>
        </span>
        <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">{listDate(item.date)}</span>
        <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open ? (
        <div className="border-t border-border p-3">
          {full.isLoading ? <div className="h-16 animate-pulse rounded bg-muted" /> : full.error ? (
            <p className="text-[13px] text-muted-foreground">{(full.error as Error).message}</p>
          ) : full.data ? <MailBody key={`${ref.folder}:${ref.uid}`} html={full.data.html} text={full.data.text} /> : null}
        </div>
      ) : null}
    </li>
  );
}

export function MessageView({
  messageRef, account, folders, onBack, onGone,
}: {
  messageRef: MessageRef;
  account: MailAccount | undefined;
  folders: MailFolder[] | null;
  onBack: () => void;
  /** The message left this folder (moved or deleted). */
  onGone: () => void;
}) {
  const message = useMessage(messageRef);
  const thread = useThread(messageRef, message.data);
  const flags = useSetFlags();
  const move = useMoveMessages();
  const remove = useDeleteMessages();
  const restore = useRestoreMessages();
  const meta = useSetMeta();
  const categories = useCategories();
  const [showDetails, setShowDetails] = useState(false);
  const [categoryOpen, setCategoryOpen] = useState(false);

  const target = { accountId: messageRef.accountId, folder: messageRef.folder, uids: [messageRef.uid] };
  const folder = folders?.find((f) => f.path === messageRef.folder);
  const role = folder?.role ?? (messageRef.folder === 'INBOX' ? 'inbox' : null);
  const fail = (e: unknown) => toast.error((e as Error).message);

  const moveTo = (to: MoveTarget, done: string) => {
    onGone();
    move.mutate({ ...target, target: to }, { onError: fail, onSuccess: () => toast(done) });
  };

  const del = () => {
    onGone();
    remove.mutate(target, { onError: fail, onSuccess: (r) => toast(r.permanent ? 'Deleted for good' : 'Moved to Trash') });
  };

  if (message.isLoading) {
    return (
      <div className="flex-1 space-y-4 p-6" aria-busy="true">
        <div className="h-5 w-1/2 animate-pulse rounded bg-muted" />
        <div className="h-4 w-1/3 animate-pulse rounded bg-muted" />
        <div className="h-48 animate-pulse rounded-lg bg-muted" />
      </div>
    );
  }
  if (message.error || !message.data) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-[14px] font-medium">This message can't be opened</p>
        <p className="text-[13px] text-muted-foreground">{(message.error as Error | null)?.message}</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={onBack}>Back to the list</Button>
      </div>
    );
  }

  const m = message.data;
  const isDraft = m.draft || role === 'drafts';
  const editDraft = () => openCompose({
    accountId: messageRef.accountId,
    to: formatAddresses(m.to),
    cc: formatAddresses(m.cc),
    bcc: formatAddresses(m.bcc),
    subject: m.subject,
    html: m.html ?? undefined,
    text: plainBody(m),
    kind: 'draft',
    inReplyTo: m.inReplyTo ?? undefined,
    references: m.references,
    draft: { folder: messageRef.folder, uid: messageRef.uid },
    attachments: m.attachments.map((a) => ({ name: a.filename, type: a.type, size: a.size, ref: { folder: messageRef.folder, uid: messageRef.uid, part: a.part } })),
  });
  const reply = (all: boolean) => account && openCompose(replySeed(m, messageRef, account, all));
  const forward = () => openCompose({
    accountId: messageRef.accountId,
    kind: 'forward',
    subject: forwardSubject(m.subject),
    text: forwardHeader(m),
    references: [...m.references, ...(m.messageId ? [m.messageId] : [])],
    attachments: m.attachments.map((a) => ({ name: a.filename, type: a.type, size: a.size, ref: { folder: messageRef.folder, uid: messageRef.uid, part: a.part } })),
  });
  const fromMe = Boolean(m.from && account && sameAddress(m.from, account.email));
  const labels = m.categories ?? [];
  const printThis = () => {
    if (!printMessage({ subject: m.subject, from: m.from, to: m.to, date: m.date, html: m.html, text: m.text })) {
      toast.error('Your browser blocked the print window.');
    }
  };
  const speak = () => {
    const spoken = m.text ?? htmlToText(m.html ?? '');
    if (!readAloud(readingText(m.subject, displayName(m.from), spoken))) toast.error('This browser cannot read aloud.');
  };
  const forwardAttachment = () => openCompose({
    accountId: messageRef.accountId,
    kind: 'forward',
    subject: forwardSubject(m.subject),
    text: forwardHeader(m),
    references: [...m.references, ...(m.messageId ? [m.messageId] : [])],
    attachments: [{
      name: `${(m.subject || 'message').replace(/[\\/:*?"<>|]/g, '-').slice(0, 80)}.eml`,
      type: 'message/rfc822',
      size: m.size,
      ref: { folder: messageRef.folder, uid: messageRef.uid, part: 'raw', raw: true },
    }],
  });
  const toggleCategory = (name: string) => meta.mutate(
    { ...target, categories: labels.includes(name) ? labels.filter((c) => c !== name) : [...labels, name] },
    { onError: fail },
  );
  const moveBack = () => restore.mutate(target, {
    onError: fail,
    onSuccess: () => { toast('Moved to Inbox'); onGone(); },
  });

  const customFolders = (folders ?? []).filter((f) => f.path !== messageRef.folder);
  const others = (thread.data ?? []).filter((t) => !(t.folder === messageRef.folder && t.uid === messageRef.uid));
  const earlier = others.filter((t) => String(t.date) <= String(m.date));
  const later = others.filter((t) => String(t.date) > String(m.date));

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-0.5 border-b border-border px-2 md:px-3">
        <ToolButton label="Back" onClick={onBack} className="md:hidden"><ArrowLeft className="h-4 w-4" /></ToolButton>
        {isDraft ? null : (
          <>
            <ToolButton label="Reply" onClick={() => reply(false)}><Reply className="h-4 w-4" /></ToolButton>
            <ToolButton label="Reply all" onClick={() => reply(true)}><ReplyAll className="h-4 w-4" /></ToolButton>
            <ToolButton label="Forward" onClick={forward}><Forward className="h-4 w-4" /></ToolButton>
            <span className="mx-1 h-5 w-px bg-border" aria-hidden />
          </>
        )}
        {role !== 'archive' && !isDraft ? <ToolButton label="Archive" onClick={() => moveTo({ role: 'archive' }, 'Archived')}><Archive className="h-4 w-4" /></ToolButton> : null}
        <ToolButton label={role === 'trash' ? 'Delete for good' : 'Delete'} onClick={del}><Trash2 className="h-4 w-4" /></ToolButton>
        {!isDraft ? (
          role === 'spam'
            ? <ToolButton label="Not spam" onClick={() => moveTo({ role: 'inbox' }, 'Moved to Inbox')}><Inbox className="h-4 w-4" /></ToolButton>
            : <ToolButton label="Report spam" onClick={() => moveTo({ role: 'spam' }, 'Moved to Spam')}><ShieldAlert className="h-4 w-4" /></ToolButton>
        ) : null}
        <DropdownMenu>
          <Tooltip delayDuration={300}>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label="Move to" className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
                  <FolderInput className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="bottom">Move to</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="start" className="max-h-80 w-56 overflow-y-auto">
            <DropdownMenuLabel className="text-[12px] font-medium text-muted-foreground">Move to</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {customFolders.map((f) => {
              const Icon = folderIcon(f.role);
              return (
                <DropdownMenuItem key={f.path} onSelect={() => moveTo({ to: f.path }, `Moved to ${f.name}`)}>
                  <Icon className="mr-2 h-4 w-4 text-muted-foreground" />
                  <span className="truncate">{f.name}</span>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <Tooltip delayDuration={300}>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label="More actions" className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="bottom">More</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="start" className="max-h-96 w-64 overflow-y-auto">
            <DropdownMenuItem onSelect={printThis}>
              <Printer className="mr-2 h-4 w-4 text-muted-foreground" />Print / Save as PDF
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={speak}>
              <Volume2 className="mr-2 h-4 w-4 text-muted-foreground" />Read aloud
            </DropdownMenuItem>
            {!isDraft ? (
              <DropdownMenuItem onSelect={forwardAttachment}>
                <CopyIcon className="mr-2 h-4 w-4 text-muted-foreground" />Forward as attachment
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            {!isDraft ? <SnoozeMenu accountId={messageRef.accountId} folder={messageRef.folder} uids={[messageRef.uid]} onDone={onGone} /> : null}
            <FollowUpMenu accountId={messageRef.accountId} folder={messageRef.folder} uid={messageRef.uid} />
            <DropdownMenuItem onSelect={() => setCategoryOpen(true)}>
              <Tag className="mr-2 h-4 w-4 text-muted-foreground" />Categories…
            </DropdownMenuItem>
            <CopyMenu accountId={messageRef.accountId} folder={messageRef.folder} uids={[messageRef.uid]} folders={folders} />
            <DropdownMenuSeparator />
            {m.from?.address ? <BlockSenderItem accountId={messageRef.accountId} folder={messageRef.folder} address={m.from.address} onDone={onGone} /> : null}
            <DropdownMenuItem onSelect={() => moveTo({ role: 'spam' }, 'Moved to Junk')}>
              <ShieldAlert className="mr-2 h-4 w-4 text-muted-foreground" />Report junk
            </DropdownMenuItem>
            {role === 'trash' || role === 'spam' ? (
              <DropdownMenuItem onSelect={moveBack}>
                <RotateCcw className="mr-2 h-4 w-4 text-muted-foreground" />Move back to Inbox
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="ml-auto flex items-center gap-0.5">
          {!isDraft ? (
            <ToolButton label="Mark unread" onClick={() => { flags.mutate({ ...target, seen: false }, { onError: fail }); onBack(); }}>
              <Mail className="h-4 w-4" />
            </ToolButton>
          ) : null}
          <ToolButton label={m.flagged ? 'Remove star' : 'Star'} onClick={() => flags.mutate({ ...target, flagged: !m.flagged }, { onError: fail })}>
            <Star className={cn('h-4 w-4', m.flagged && 'fill-warning text-warning')} />
          </ToolButton>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <article className="mx-auto w-full max-w-[880px] px-4 pb-10 pt-5 md:px-6">
          <h1 className="text-[18px] font-semibold leading-snug">{m.subject || '(no subject)'}</h1>

          {labels.length > 0 || m.followUpAt ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {labels.map((name) => {
                const category = (categories.data ?? []).find((entry) => entry.name === name);
                return (
                  <span key={name} className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                    <span className={cn('h-2 w-2 rounded-full', categoryDot(category?.color ?? 'slate'))} aria-hidden />
                    {name}
                  </span>
                );
              })}
              {m.followUpAt ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px] text-warning-foreground">
                  <Flag className="h-2.5 w-2.5" aria-hidden />
                  Following up {new Date(m.followUpAt).toLocaleDateString()}
                </span>
              ) : null}
            </div>
          ) : null}

          {earlier.length > 0 ? (
            <ul className="mt-4 space-y-2" aria-label="Earlier in this conversation">
              {earlier.map((item) => <ThreadItem key={`${item.folder}:${item.uid}`} item={item} accountId={messageRef.accountId} />)}
            </ul>
          ) : null}

          <div className="mt-5 flex items-start gap-3">
            <SenderAvatar name={m.from?.name ?? ''} address={m.from?.address ?? ''} />
            <div className="min-w-0 flex-1 text-[13px]">
              <div className="flex items-baseline gap-2">
                <span className="truncate font-medium">{displayName(m.from)}</span>
                {m.from?.name ? <span className="hidden truncate text-muted-foreground sm:inline">{m.from.address}</span> : null}
                <span className="ml-auto shrink-0 text-[12px] tabular-nums text-muted-foreground" title={fullDate(m.date)}>{listDate(m.date)}</span>
              </div>
              <button type="button" onClick={() => setShowDetails((s) => !s)} aria-expanded={showDetails} className="mt-0.5 flex max-w-full items-center gap-1 text-left text-[12px] text-muted-foreground hover:text-foreground">
                <span className="truncate">To {m.to.map((a) => (account && sameAddress(a, account.email) ? 'me' : a.name || a.address)).join(', ') || 'undisclosed recipients'}{m.cc.length ? `, cc ${m.cc.length}` : ''}</span>
                <ChevronDown className={cn('h-3 w-3 shrink-0 transition-transform', showDetails && 'rotate-180')} aria-hidden />
              </button>
              {showDetails ? (
                <div className="mt-2 space-y-0.5 rounded-md border border-border px-3 py-2 text-[12px]">
                  {m.from ? <p className="truncate"><span className="text-muted-foreground">From </span>{formatAddress(m.from)}</p> : null}
                  <AddressLine label="To" list={m.to} />
                  <AddressLine label="Cc" list={m.cc} />
                  <AddressLine label="Bcc" list={m.bcc} />
                  <AddressLine label="Reply to" list={m.replyTo} />
                  <p><span className="text-muted-foreground">Date </span>{fullDate(m.date)}</p>
                </div>
              ) : null}
            </div>
          </div>

          <div className="mt-5">
            {m.tooLarge ? <p className="mb-3 text-[12px] text-muted-foreground">Part of this message is too large to show here.</p> : null}
            <MailBody key={`${messageRef.accountId}:${messageRef.folder}:${messageRef.uid}`} html={m.html} text={m.text} />
          </div>

          {m.attachments.length > 0 ? (
            <ul className="mt-5 flex flex-wrap gap-2" aria-label="Attachments">
              {m.attachments.map((a) => (
                <li key={a.part}>
                  <button
                    type="button"
                    onClick={() => downloadAttachment(messageRef, a.part, a.filename).catch(fail)}
                    className="group flex max-w-[260px] items-center gap-2 rounded-md border border-border px-3 py-2 text-left transition-colors hover:bg-muted/60"
                    title={`Download ${a.filename}`}
                  >
                    <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0">
                      <span className="block truncate text-[13px]">{a.filename}</span>
                      <span className="block text-[12px] tabular-nums text-muted-foreground">{fileSize(a.size)}</span>
                    </span>
                    <Download className="h-3.5 w-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {!isDraft && !fromMe && account ? (
            <div className="mt-5">
              <p className="text-[12px] text-muted-foreground">Quick replies</p>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {['Thanks!', 'Sounds good, thanks.', 'Will do.', 'Got it, thanks.'].map((words) => (
                  <button
                    key={words}
                    type="button"
                    onClick={() => {
                      const seed = replySeed(m, messageRef, account, false);
                      openCompose({
                        ...seed,
                        text: `${words}\n\n${seed.text ?? ''}`,
                        html: `${escapeHtml(words)}<br><br>${textToHtml(seed.text ?? '')}`,
                      });
                    }}
                    className="rounded-full border border-border px-3 py-1 text-[12px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    {words}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {later.length > 0 ? (
            <ul className="mt-5 space-y-2" aria-label="Later in this conversation">
              {later.map((item) => <ThreadItem key={`${item.folder}:${item.uid}`} item={item} accountId={messageRef.accountId} />)}
            </ul>
          ) : null}

          <div className="mt-6 flex flex-wrap gap-2">
            {isDraft ? (
              <Button size="sm" onClick={editDraft}><Pencil className="mr-1.5 h-3.5 w-3.5" />Continue editing</Button>
            ) : (
              <>
                <Button size="sm" variant="outline" onClick={() => reply(false)}><Reply className="mr-1.5 h-3.5 w-3.5" />Reply</Button>
                <Button size="sm" variant="outline" onClick={() => reply(true)}><ReplyAll className="mr-1.5 h-3.5 w-3.5" />Reply all</Button>
                <Button size="sm" variant="outline" onClick={forward}><Forward className="mr-1.5 h-3.5 w-3.5" />Forward</Button>
              </>
            )}
          </div>
        </article>
      </div>
      {categoryOpen ? (
        <CategoryDialog
          accountId={messageRef.accountId}
          folder={messageRef.folder}
          uids={[messageRef.uid]}
          current={labels}
          onClose={() => setCategoryOpen(false)}
        />
      ) : null}
    </div>
  );
}
