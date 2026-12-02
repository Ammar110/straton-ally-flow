import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Archive, ArrowDownUp, Check, Flag, Mail, MailOpen, MoreHorizontal, Paperclip, Pin, RefreshCw, RotateCcw, Search, ShieldAlert, SlidersHorizontal,
  Star, Trash2, X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useDeleteMessages, useMessages, useMoveMessages, useSetFlags, useUnified } from '../api';
import { accountName, categoryDot, displayName, folderIcon, listDate } from '../format';
import { searchOf, type MailView } from '../location';
import { useCategories, useRestoreMessages, useSweep } from '../prefs-api';
import type { ListFilter, MailAccount, MailFolder, MailSort, MessageSummary } from '../types';
import { AccountTile, SenderAvatar } from './AccountTile';
import { BlockSenderItem, CategoryDialog, CopyMenu, FollowUpMenu, SnoozeMenu } from './MessageActions';

const FILTERS: { id: ListFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'starred', label: 'Starred' },
];

const SORTS: { id: MailSort; label: string }[] = [
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'unread', label: 'Unread first' },
  { id: 'sender', label: 'Sender' },
  { id: 'subject', label: 'Subject' },
];

type Row = MessageSummary & { accountId: string; folder: string };

function IconAction({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip delayDuration={400}>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={(event) => { event.preventDefault(); event.stopPropagation(); onClick(); }}
          className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

function sortRows(rows: Row[], sort: MailSort, showRecipient: boolean) {
  const copy = [...rows];
  if (sort === 'oldest') return copy.reverse();
  if (sort === 'unread') return copy.sort((a, b) => Number(a.seen) - Number(b.seen) || String(b.date).localeCompare(String(a.date)));
  if (sort === 'sender') {
    return copy.sort((a, b) => {
      const left = showRecipient ? a.to[0] : a.from;
      const right = showRecipient ? b.to[0] : b.from;
      return displayName(left).localeCompare(displayName(right));
    });
  }
  if (sort === 'subject') return copy.sort((a, b) => a.subject.localeCompare(b.subject));
  return copy;
}

export function MessageList({
  view, go, accounts, folders,
}: {
  view: MailView;
  go: (next: Partial<MailView>, options?: { replace?: boolean }) => void;
  accounts: MailAccount[];
  /** The open account's folders, when known. */
  folders: MailFolder[] | null;
}) {
  const unifiedView = !view.accountId;
  const [limit, setLimit] = useState(50);
  const [draftQuery, setDraftQuery] = useState(view.query);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [fields, setFields] = useState({ from: view.from, to: view.to, subject: view.subject, since: view.since, before: view.before });
  const [categoryFor, setCategoryFor] = useState<Row | null>(null);
  const searchField = useRef<HTMLInputElement>(null);

  useEffect(() => setDraftQuery(view.query), [view.query]);
  useEffect(() => setFields({ from: view.from, to: view.to, subject: view.subject, since: view.since, before: view.before }),
    [view.from, view.to, view.subject, view.since, view.before]);
  useEffect(() => setLimit(50), [view.query, view.filter]);
  useEffect(() => {
    const focus = () => searchField.current?.focus();
    window.addEventListener('mail:focus-search', focus);
    return () => window.removeEventListener('mail:focus-search', focus);
  }, []);

  const search = useMemo(() => searchOf(view), [view]);
  const single = useMessages(view.accountId, view.folder, search, view.filter);
  const unified = useUnified(search, view.filter, limit, unifiedView);
  const categories = useCategories();
  const flags = useSetFlags();
  const move = useMoveMessages();
  const remove = useDeleteMessages();
  const restore = useRestoreMessages();
  const sweep = useSweep();

  const folder = folders?.find((entry) => entry.path === view.folder) ?? null;
  const role = unifiedView ? 'inbox' : folder?.role ?? (view.folder === 'INBOX' ? 'inbox' : null);
  const showRecipient = role === 'sent' || role === 'drafts';
  const account = accounts.find((a) => a.id === view.accountId) ?? null;
  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const rows: Row[] = useMemo(() => {
    if (unifiedView) return unified.data?.messages ?? [];
    return (single.data?.pages ?? []).flatMap((page) => page.messages.map((m) => ({ ...m, accountId: view.accountId!, folder: view.folder })));
  }, [unifiedView, unified.data, single.data, view.accountId, view.folder]);

  const sorted = useMemo(() => sortRows(rows, view.sort, showRecipient), [rows, view.sort, showRecipient]);

  const loading = unifiedView ? unified.isLoading : single.isLoading;
  const error = unifiedView ? unified.error : single.error;
  const fetching = unifiedView ? unified.isFetching : single.isFetching;
  const hasMore = unifiedView ? Boolean(unified.data?.hasMore) : Boolean(single.hasNextPage);
  const loadMore = () => (unifiedView ? setLimit((l) => Math.min(l + 50, 300)) : void single.fetchNextPage());
  const refresh = () => (unifiedView ? unified.refetch() : single.refetch());

  const title = unifiedView ? 'All inboxes' : folder?.name ?? (view.folder === 'INBOX' ? 'Inbox' : view.folder);
  const TitleIcon = folderIcon(role);
  const advancedCount = [fields.from, fields.to, fields.subject, fields.since, fields.before].filter(Boolean).length;
  const filtering = advancedCount > 0;

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    go({ query: draftQuery.trim(), open: null });
  };

  const applyAdvanced = (event: FormEvent) => {
    event.preventDefault();
    go({ ...fields, open: null });
  };

  const clearAdvanced = () => {
    setFields({ from: '', to: '', subject: '', since: '', before: '' });
    go({ from: '', to: '', subject: '', since: '', before: '', open: null });
  };

  const fail = (e: unknown) => toast.error((e as Error).message);
  const target = (row: Row) => ({ accountId: row.accountId, folder: row.folder, uids: [row.uid] });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <TitleIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <h2 className="truncate text-[14px] font-semibold">{title}</h2>
        {account ? <span className="hidden min-w-0 truncate text-[13px] text-muted-foreground sm:inline">{accountName(account)}</span> : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="Sort messages" title="Sort" className="ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
              <ArrowDownUp className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuLabel className="text-[12px] font-medium text-muted-foreground">Sort by</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {SORTS.map((sort) => (
              <DropdownMenuItem key={sort.id} onSelect={() => go({ sort: sort.id, open: null })}>
                {view.sort === sort.id ? <Check className="mr-2 h-4 w-4" /> : <span className="mr-2 h-4 w-4" aria-hidden />}
                {sort.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <button
          type="button"
          onClick={() => void refresh()}
          aria-label="Check for new mail"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <RefreshCw className={cn('h-4 w-4', fetching && !loading && 'animate-spin')} />
        </button>
      </div>

      <div className="shrink-0 space-y-2 border-b border-border px-3 py-2">
        <form onSubmit={submitSearch} role="search" className="flex items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" aria-hidden />
            <input
              ref={searchField}
              value={draftQuery}
              onChange={(event) => setDraftQuery(event.target.value)}
              placeholder={unifiedView ? 'Search all inboxes' : `Search ${title}`}
              aria-label="Search mail"
              className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-8 text-[13px] outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
            />
            {view.query ? (
              <button type="button" aria-label="Clear search" onClick={() => go({ query: '', open: null })} className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            aria-label="Advanced search"
            aria-pressed={advancedOpen}
            onClick={() => setAdvancedOpen((open) => !open)}
            className={cn(
              'relative flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors',
              advancedOpen || filtering ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            <SlidersHorizontal className="h-4 w-4" />
            {filtering ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary" aria-hidden /> : null}
          </button>
        </form>

        {advancedOpen ? (
          <form onSubmit={applyAdvanced} className="space-y-2 rounded-md border border-border p-2">
            <div className="grid grid-cols-2 gap-2">
              {([
                ['from', 'From', 'text'], ['to', 'To', 'text'], ['subject', 'Subject', 'text'],
                ['since', 'Since', 'date'], ['before', 'Before', 'date'],
              ] as const).map(([key, label, type]) => (
                <label key={key} className={cn('min-w-0 space-y-1', key === 'subject' && 'col-span-2')}>
                  <span className="block text-[11px] text-muted-foreground">{label}</span>
                  <Input
                    type={type}
                    value={fields[key]}
                    onChange={(event) => setFields({ ...fields, [key]: event.target.value })}
                    className="h-7 px-2 text-[12px]"
                    maxLength={key === 'since' || key === 'before' ? undefined : 254}
                  />
                </label>
              ))}
            </div>
            <div className="flex items-center justify-between gap-2">
              <button type="button" onClick={clearAdvanced} className="text-[12px] text-muted-foreground hover:text-foreground">Clear</button>
              <Button type="submit" size="sm" className="h-7">Search</Button>
            </div>
          </form>
        ) : null}

        <div className="flex items-center gap-1" role="tablist" aria-label="Show">
          {FILTERS.map((filter) => (
            <button
              key={filter.id}
              type="button"
              role="tab"
              aria-selected={view.filter === filter.id}
              onClick={() => go({ filter: filter.id, open: null })}
              className={cn('h-6 rounded px-2 text-[12px] transition-colors', view.filter === filter.id ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')}
            >
              {filter.label}
            </button>
          ))}
          {filtering ? <span className="ml-auto truncate text-[11px] text-muted-foreground">{advancedCount} field{advancedCount === 1 ? '' : 's'}</span> : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <ul aria-busy="true" className="divide-y divide-border">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <li key={i} className="flex gap-3 px-4 py-3">
                <div className="h-8 w-8 shrink-0 animate-pulse rounded-md bg-muted" />
                <div className="flex-1 space-y-2 pt-1">
                  <div className="h-3 w-1/3 animate-pulse rounded bg-muted" />
                  <div className="h-3 w-2/3 animate-pulse rounded bg-muted" />
                </div>
              </li>
            ))}
          </ul>
        ) : error ? (
          <div className="p-6 text-center">
            <p className="text-[13px] font-medium">Couldn't load this folder</p>
            <p className="mt-1 text-[13px] text-muted-foreground">{(error as Error).message}</p>
          </div>
        ) : sorted.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-16 text-center">
            <p className="text-[13px] font-medium">
              {view.query ? `Nothing matches "${view.query}"` : filtering ? 'Nothing matches these search fields'
                : view.filter === 'unread' ? 'No unread mail' : view.filter === 'starred' ? 'No starred mail' : 'No messages'}
            </p>
            {!view.query && !filtering && view.filter === 'all' && role === 'inbox' ? (
              <p className="mt-1 text-[13px] text-muted-foreground">New mail shows up here by itself.</p>
            ) : null}
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {sorted.map((row) => {
              const active = view.open?.accountId === row.accountId && view.open?.uid === row.uid && (unifiedView || view.open?.folder === row.folder);
              const person = showRecipient ? row.to[0] ?? null : row.from;
              const rowAccount = byId.get(row.accountId);
              const labels = (row.categories ?? []).slice(0, 2);
              const extra = (row.categories?.length ?? 0) - labels.length;
              const sender = row.from?.address ?? '';
              return (
                <li key={`${row.accountId}:${row.folder}:${row.uid}`} className="group/row relative">
                  <button
                    type="button"
                    onClick={() => go({ open: { accountId: row.accountId, folder: row.folder, uid: row.uid } })}
                    aria-current={active ? 'true' : undefined}
                    className={cn(
                      'flex w-full gap-3 px-4 py-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                      active ? 'bg-muted' : 'hover:bg-muted/50',
                    )}
                  >
                    <SenderAvatar name={person?.name ?? ''} address={person?.address ?? ''} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        {!row.seen ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-label="Unread" /> : null}
                        {row.pinned ? <Pin className="h-3 w-3 shrink-0 fill-current text-muted-foreground" aria-label="Pinned" /> : null}
                        <span className={cn('min-w-0 flex-1 truncate text-[13px]', row.seen ? 'text-foreground/80' : 'font-semibold text-foreground')}>
                          {showRecipient ? `To ${displayName(person)}` : displayName(person)}
                        </span>
                        {unifiedView && rowAccount ? <AccountTile account={rowAccount} className="h-4 w-4 text-[10px]" /> : null}
                        <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground [@media(hover:hover)]:group-hover/row:invisible">{listDate(row.date)}</span>
                      </span>
                      <span className="mt-0.5 flex items-center gap-1.5">
                        <span className={cn('min-w-0 flex-1 truncate text-[13px]', row.seen ? 'text-muted-foreground' : 'font-medium text-foreground')}>
                          {row.subject || '(no subject)'}
                        </span>
                        {labels.map((name) => {
                          const category = (categories.data ?? []).find((entry) => entry.name === name);
                          return <span key={name} title={name} className={cn('h-2 w-2 shrink-0 rounded-full', categoryDot(category?.color ?? 'slate'))} />;
                        })}
                        {extra > 0 ? <span className="shrink-0 text-[11px] text-muted-foreground">+{extra}</span> : null}
                        {row.followUpAt ? <Flag className="h-3.5 w-3.5 shrink-0 fill-warning text-warning" aria-label="Follow-up" /> : null}
                        {row.attachments ? <Paperclip className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Has attachments" /> : null}
                        {row.flagged ? <Star className="h-3.5 w-3.5 shrink-0 fill-warning text-warning" aria-label="Starred" /> : null}
                      </span>
                    </span>
                  </button>

                  {/* Quick actions take the date's place on hover. */}
                  <div className="absolute right-2 top-2 hidden items-center rounded-md bg-muted [@media(hover:hover)]:group-hover/row:flex">
                    <IconAction label={row.seen ? 'Mark unread' : 'Mark read'} onClick={() => flags.mutate({ ...target(row), seen: !row.seen }, { onError: fail })}>
                      {row.seen ? <Mail className="h-3.5 w-3.5" /> : <MailOpen className="h-3.5 w-3.5" />}
                    </IconAction>
                    <IconAction label={row.flagged ? 'Remove star' : 'Star'} onClick={() => flags.mutate({ ...target(row), flagged: !row.flagged }, { onError: fail })}>
                      <Star className={cn('h-3.5 w-3.5', row.flagged && 'fill-warning text-warning')} />
                    </IconAction>
                    {role !== 'archive' ? (
                      <IconAction label="Archive" onClick={() => move.mutate({ ...target(row), target: { role: 'archive' } }, { onError: fail })}>
                        <Archive className="h-3.5 w-3.5" />
                      </IconAction>
                    ) : null}
                    <IconAction label="Delete" onClick={() => remove.mutate(target(row), { onError: fail })}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </IconAction>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button type="button" aria-label="More actions" onClick={(event) => event.stopPropagation()} className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground">
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="max-h-96 w-56 overflow-y-auto" onClick={(event) => event.stopPropagation()}>
                        <SnoozeMenu accountId={row.accountId} folder={row.folder} uids={[row.uid]} />
                        <FollowUpMenu accountId={row.accountId} folder={row.folder} uid={row.uid} />
                        <DropdownMenuItem onSelect={() => setCategoryFor(row)}>
                          <Check className="mr-2 h-4 w-4 text-muted-foreground" />
                          Categories…
                        </DropdownMenuItem>
                        <CopyMenu accountId={row.accountId} folder={row.folder} uids={[row.uid]} folders={folders} />
                        <DropdownMenuSeparator />
                        {sender && !showRecipient ? (
                          <>
                            <BlockSenderItem accountId={row.accountId} folder={row.folder} address={sender} />
                            <DropdownMenuItem onSelect={() => sweep.mutate(
                              { accountId: row.accountId, folder: row.folder, address: sender, action: 'archive' },
                              {
                                onError: fail,
                                onSuccess: (result) => toast(`Moved ${result.moved} message${result.moved === 1 ? '' : 's'} to Archive`),
                              },
                            )}>
                              <Archive className="mr-2 h-4 w-4 text-muted-foreground" />
                              Sweep from this sender
                            </DropdownMenuItem>
                          </>
                        ) : null}
                        <DropdownMenuItem onSelect={() => move.mutate({ ...target(row), target: { role: 'spam' } }, {
                          onError: fail,
                          onSuccess: () => toast('Moved to Junk'),
                        })}>
                          <ShieldAlert className="mr-2 h-4 w-4 text-muted-foreground" />
                          Report junk
                        </DropdownMenuItem>
                        {role === 'trash' || role === 'spam' ? (
                          <DropdownMenuItem onSelect={() => restore.mutate(target(row), {
                            onError: fail,
                            onSuccess: () => toast('Moved to Inbox'),
                          })}>
                            <RotateCcw className="mr-2 h-4 w-4 text-muted-foreground" />
                            Move back to Inbox
                          </DropdownMenuItem>
                        ) : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {hasMore && sorted.length > 0 ? (
          <div className="p-3">
            <button type="button" onClick={loadMore} disabled={single.isFetchingNextPage} className="h-8 w-full rounded-md text-[13px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
              {single.isFetchingNextPage ? 'Loading…' : 'Load more'}
            </button>
          </div>
        ) : null}
        {unifiedView && (unified.data?.failed.length ?? 0) > 0 ? (
          <p className="px-4 py-3 text-[12px] text-muted-foreground">
            Not shown: {unified.data!.failed.map((failure) => (byId.get(failure.id) ? accountName(byId.get(failure.id)!) : 'a mailbox')).join(', ')}. The mail server didn't answer.
          </p>
        ) : null}
      </div>

      {categoryFor ? (
        <CategoryDialog
          accountId={categoryFor.accountId}
          folder={categoryFor.folder}
          uids={[categoryFor.uid]}
          current={categoryFor.categories ?? []}
          onClose={() => setCategoryFor(null)}
        />
      ) : null}
    </div>
  );
}
