import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Archive, Mail, MailOpen, Paperclip, RefreshCw, Search, Star, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useDeleteMessages, useMessages, useMoveMessages, useSetFlags, useUnified } from '../api';
import { accountName, displayName, folderIcon, listDate } from '../format';
import type { MailView } from '../location';
import type { ListFilter, MailAccount, MailFolder, MessageSummary } from '../types';
import { AccountTile, SenderAvatar } from './AccountTile';

const FILTERS: { id: ListFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'starred', label: 'Starred' },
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
  useEffect(() => setDraftQuery(view.query), [view.query]);
  useEffect(() => setLimit(50), [view.query, view.filter]);

  const single = useMessages(view.accountId, view.folder, view.query, view.filter);
  const unified = useUnified(view.query, view.filter, limit, unifiedView);
  const flags = useSetFlags();
  const move = useMoveMessages();
  const remove = useDeleteMessages();

  const folder = folders?.find((f) => f.path === view.folder) ?? null;
  const role = unifiedView ? 'inbox' : folder?.role ?? (view.folder === 'INBOX' ? 'inbox' : null);
  const showRecipient = role === 'sent' || role === 'drafts';
  const account = accounts.find((a) => a.id === view.accountId) ?? null;
  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const rows: Row[] = useMemo(() => {
    if (unifiedView) return unified.data?.messages ?? [];
    return (single.data?.pages ?? []).flatMap((page) => page.messages.map((m) => ({ ...m, accountId: view.accountId!, folder: view.folder })));
  }, [unifiedView, unified.data, single.data, view.accountId, view.folder]);

  const loading = unifiedView ? unified.isLoading : single.isLoading;
  const error = unifiedView ? unified.error : single.error;
  const fetching = unifiedView ? unified.isFetching : single.isFetching;
  const hasMore = unifiedView ? Boolean(unified.data?.hasMore) : Boolean(single.hasNextPage);
  const loadMore = () => (unifiedView ? setLimit((l) => Math.min(l + 50, 300)) : void single.fetchNextPage());
  const refresh = () => (unifiedView ? unified.refetch() : single.refetch());

  const title = unifiedView ? 'All inboxes' : folder?.name ?? (view.folder === 'INBOX' ? 'Inbox' : view.folder);
  const TitleIcon = folderIcon(role);

  const submitSearch = (event: FormEvent) => {
    event.preventDefault();
    go({ query: draftQuery.trim(), open: null });
  };

  const fail = (e: unknown) => toast.error((e as Error).message);
  const target = (row: Row) => ({ accountId: row.accountId, folder: row.folder, uids: [row.uid] });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <TitleIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <h2 className="truncate text-[14px] font-semibold">{title}</h2>
        {account ? <span className="hidden min-w-0 truncate text-[13px] text-muted-foreground sm:inline">{accountName(account)}</span> : null}
        <button
          type="button"
          onClick={() => void refresh()}
          aria-label="Check for new mail"
          className="ml-auto flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <RefreshCw className={cn('h-4 w-4', fetching && !loading && 'animate-spin')} />
        </button>
      </div>

      <div className="shrink-0 space-y-2 border-b border-border px-3 py-2">
        <form onSubmit={submitSearch} role="search" className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" aria-hidden />
          <input
            value={draftQuery}
            onChange={(e) => setDraftQuery(e.target.value)}
            placeholder={unifiedView ? 'Search all inboxes' : `Search ${title}`}
            aria-label="Search mail"
            className="h-8 w-full rounded-md border border-border bg-background pl-8 pr-8 text-[13px] outline-none transition-colors placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          />
          {view.query ? (
            <button type="button" aria-label="Clear search" onClick={() => go({ query: '', open: null })} className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </form>
        <div className="flex items-center gap-1" role="tablist" aria-label="Show">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={view.filter === f.id}
              onClick={() => go({ filter: f.id, open: null })}
              className={cn('h-6 rounded px-2 text-[12px] transition-colors', view.filter === f.id ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')}
            >
              {f.label}
            </button>
          ))}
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
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-16 text-center">
            <p className="text-[13px] font-medium">{view.query ? `Nothing matches "${view.query}"` : view.filter === 'unread' ? 'No unread mail' : view.filter === 'starred' ? 'No starred mail' : 'No messages'}</p>
            {!view.query && view.filter === 'all' && role === 'inbox' ? <p className="mt-1 text-[13px] text-muted-foreground">New mail shows up here by itself.</p> : null}
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((row) => {
              const active = view.open?.accountId === row.accountId && view.open?.uid === row.uid && (unifiedView || view.open?.folder === row.folder);
              const person = showRecipient ? row.to[0] ?? null : row.from;
              const rowAccount = byId.get(row.accountId);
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
                      <span className="flex items-center gap-2">
                        {!row.seen ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-label="Unread" /> : null}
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
                        {row.attachments ? <Paperclip className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Has attachments" /> : null}
                        {row.flagged ? <Star className="h-3.5 w-3.5 shrink-0 fill-warning text-warning" aria-label="Starred" /> : null}
                      </span>
                    </span>
                  </button>
                  {/* Quick actions take the date's place on hover. */}
                  <div className="absolute right-3 top-2 hidden items-center rounded-md bg-muted [@media(hover:hover)]:group-hover/row:flex">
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
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {hasMore && rows.length > 0 ? (
          <div className="p-3">
            <button type="button" onClick={loadMore} disabled={single.isFetchingNextPage} className="h-8 w-full rounded-md text-[13px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
              {single.isFetchingNextPage ? 'Loading…' : 'Load more'}
            </button>
          </div>
        ) : null}
        {unifiedView && (unified.data?.failed.length ?? 0) > 0 ? (
          <p className="px-4 py-3 text-[12px] text-muted-foreground">
            Not shown: {unified.data!.failed.map((f) => (byId.get(f.id) ? accountName(byId.get(f.id)!) : 'a mailbox')).join(', ')}. The mail server didn't answer.
          </p>
        ) : null}
      </div>
    </div>
  );
}
