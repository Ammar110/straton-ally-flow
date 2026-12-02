import { useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { AlertCircle, ChevronDown, Clock, FolderPlus, Inbox, KeyRound, MoreHorizontal, Pencil, Plus, Settings, SquarePen, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { useAccounts, useFolderActions, useOverview, useRemoveAccount, useUpdateAccount } from '../api';
import { useScheduled } from '../prefs-api';
import { openCompose } from '../compose-store';
import { accountName, folderIcon } from '../format';
import { mailHref } from '../location';
import { openSettings } from '../ui-store';
import type { MailAccount, MailFolder } from '../types';
import { AccountDialog } from './AccountDialog';
import { AccountTile } from './AccountTile';
import { ConfirmDialog, NameDialog } from './MailDialogs';

const rowClass = (active: boolean) => cn(
  'flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
  active ? 'sidebar-item-active' : 'text-sidebar-foreground hover:bg-sidebar-accent/60',
);

function Count({ value, strong }: { value: number; strong?: boolean }) {
  if (value <= 0) return null;
  const text = value > 999 ? '999+' : String(value);
  return strong ? (
    <span className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold tabular-nums text-primary-foreground">{text}</span>
  ) : (
    <span className="shrink-0 text-[12px] tabular-nums text-muted-foreground">{text}</span>
  );
}

type Dialog =
  | { kind: 'add' }
  | { kind: 'login'; account: MailAccount }
  | { kind: 'rename'; account: MailAccount }
  | { kind: 'remove'; account: MailAccount }
  | { kind: 'new-folder'; account: MailAccount }
  | { kind: 'rename-folder'; account: MailAccount; folder: MailFolder }
  | { kind: 'delete-folder'; account: MailAccount; folder: MailFolder };

/** Mailboxes and their folders, in the shell's sidebar. */
export default function MailSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const accounts = useAccounts();
  const overview = useOverview((accounts.data?.length ?? 0) > 0);
  const { pathname } = useLocation();
  const [search] = useSearchParams();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const update = useUpdateAccount();
  const remove = useRemoveAccount();
  const folders = useFolderActions();
  const scheduled = useScheduled((accounts.data?.length ?? 0) > 0);
  const scheduledCount = scheduled.data?.length ?? 0;

  const activeAccount = pathname.split('/')[2] ?? null;
  const activeFolder = activeAccount ? search.get('folder') || 'INBOX' : null;
  const byId = useMemo(() => new Map((overview.data ?? []).map((o) => [o.id, o])), [overview.data]);
  const totalUnread = (overview.data ?? []).reduce((sum, o) => sum + (o.folders?.find((f) => f.role === 'inbox')?.unread ?? 0), 0);
  const list = accounts.data ?? [];

  return (
    <nav aria-label="Mailboxes" className="w-full min-w-0 overflow-hidden pb-4 pl-2 pr-3 pt-2">
      <button
        type="button"
        onClick={() => { openCompose({ accountId: activeAccount ?? list[0]?.id, kind: 'new' }); onNavigate?.(); }}
        disabled={list.length === 0}
        className="flex h-8 w-full items-center gap-2 rounded-md border border-sidebar-border bg-background px-2 text-[13px] text-foreground transition-colors hover:bg-muted/60 disabled:opacity-50"
      >
        <SquarePen className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
        New message
      </button>

      <div className="mt-1 flex items-center gap-1">
        <button
          type="button"
          onClick={() => { openSettings('signatures'); onNavigate?.(); }}
          className={cn(rowClass(false), 'min-w-0 flex-1 text-left')}
        >
          <Settings className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">Settings</span>
        </button>
        <button
          type="button"
          onClick={() => { openSettings('later'); onNavigate?.(); }}
          disabled={list.length === 0}
          aria-label={scheduledCount > 0 ? `${scheduledCount} scheduled` : 'Scheduled mail'}
          className={cn(rowClass(false), 'relative w-9 justify-center px-0')}
        >
          <Clock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          {scheduledCount > 0 ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary" aria-hidden /> : null}
        </button>
      </div>

      {accounts.isLoading ? (
        <div className="mt-4 space-y-2 px-2" aria-busy="true">
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-4 animate-pulse rounded bg-muted" style={{ width: `${55 + i * 9}%` }} />)}
        </div>
      ) : null}

      {list.length > 1 ? (
        <Link to="/mail" onClick={onNavigate} aria-current={!activeAccount && pathname.startsWith('/mail') ? 'page' : undefined} className={cn(rowClass(!activeAccount && pathname.startsWith('/mail')), 'mt-2')}>
          <Inbox className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">All inboxes</span>
          <Count value={totalUnread} strong />
        </Link>
      ) : null}

      {list.map((account) => {
        const info = byId.get(account.id);
        const isOpen = !collapsed[account.id];
        return (
          <div key={account.id} className="mt-4 min-w-0">
            <div className="group/head flex h-7 min-w-0 items-center gap-1 px-2">
              <button
                type="button"
                onClick={() => setCollapsed((c) => ({ ...c, [account.id]: !c[account.id] }))}
                aria-expanded={isOpen}
                className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-[12px] font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                title={account.email}
              >
                <ChevronDown className={cn('h-3 w-3 shrink-0 transition-transform', !isOpen && '-rotate-90')} aria-hidden />
                <AccountTile account={account} className="h-4 w-4 text-[10px]" />
                <span className="truncate">{accountName(account)}</span>
              </button>
              {info?.error ? <AlertCircle className="h-3.5 w-3.5 shrink-0 text-destructive" aria-label="Can't connect" /> : null}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" aria-label={`Options for ${accountName(account)}`} className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 group-hover/head:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100">
                    <MoreHorizontal className="h-3.5 w-3.5" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuItem onSelect={() => setDialog({ kind: 'new-folder', account })}><FolderPlus className="mr-2 h-4 w-4" />New folder</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setDialog({ kind: 'rename', account })}><Pencil className="mr-2 h-4 w-4" />Rename</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => setDialog({ kind: 'login', account })}><KeyRound className="mr-2 h-4 w-4" />Sign in again</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => setDialog({ kind: 'remove', account })} className="text-destructive focus:text-destructive"><Trash2 className="mr-2 h-4 w-4" />Remove from Flow</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            {isOpen ? (
              <ul className="space-y-px">
                {info?.error ? (
                  <li>
                    <button type="button" onClick={() => setDialog({ kind: 'login', account })} className="w-full rounded-md px-2 py-1.5 text-left text-[12px] text-muted-foreground hover:bg-sidebar-accent/60">
                      <span className="block text-destructive">{info.error.code === 'auth_failed' || info.error.code === 'app_password_required' || info.error.code === 'needs_login' ? 'Password no longer accepted' : "Can't reach the mail server"}</span>
                      <span className="block">Sign in again</span>
                    </button>
                  </li>
                ) : null}
                {(info?.folders ?? (info ? [] : [{ path: 'INBOX', name: 'Inbox', role: 'inbox', unread: 0, total: 0, delimiter: '/', uidNext: null } as MailFolder])).map((folder) => {
                  const Icon = folderIcon(folder.role);
                  const active = activeAccount === account.id && activeFolder === folder.path;
                  const depth = folder.role ? 0 : Math.min(folder.path.split(folder.delimiter).length - 1, 3);
                  return (
                    <li key={folder.path} className="group/row relative">
                      <Link
                        to={mailHref({ accountId: account.id, folder: folder.path })}
                        onClick={onNavigate}
                        aria-current={active ? 'page' : undefined}
                        className={cn(rowClass(active), !folder.role && 'group-hover/row:pr-8 [@media(hover:none)]:pr-8')}
                        style={depth ? { paddingLeft: 8 + depth * 12 } : undefined}
                      >
                        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                        <span className={cn('min-w-0 flex-1 truncate', folder.role === 'inbox' && folder.unread > 0 && 'font-semibold text-foreground')}>{folder.name}</span>
                        {folder.role === 'inbox' ? <Count value={folder.unread} strong />
                          : folder.role === 'drafts' ? <Count value={folder.total} />
                            : folder.role === 'sent' || folder.role === 'trash' || folder.role === 'archive' ? null
                              : <Count value={folder.unread} />}
                      </Link>
                      {!folder.role ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button type="button" aria-label={`Options for ${folder.name}`} className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100">
                              <MoreHorizontal className="h-3.5 w-3.5" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-44">
                            <DropdownMenuItem onSelect={() => setDialog({ kind: 'rename-folder', account, folder })}><Pencil className="mr-2 h-4 w-4" />Rename</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => setDialog({ kind: 'delete-folder', account, folder })} className="text-destructive focus:text-destructive"><Trash2 className="mr-2 h-4 w-4" />Delete folder</DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        );
      })}

      {!accounts.isLoading ? (
        <button type="button" onClick={() => setDialog({ kind: 'add' })} className={cn(rowClass(false), 'mt-4 w-full text-muted-foreground')}>
          <Plus className="h-4 w-4 shrink-0" aria-hidden />
          Add mailbox
        </button>
      ) : null}

      {dialog?.kind === 'add' ? <AccountDialog onClose={() => setDialog(null)} onAdded={(a) => toast.success(`${a.email} is connected`)} /> : null}
      {dialog?.kind === 'login' ? <AccountDialog account={dialog.account} onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'rename' ? (
        <NameDialog title="Rename mailbox" label="Name in Flow" initial={accountName(dialog.account)} action="Save"
          onSubmit={(label) => update.mutateAsync({ id: dialog.account.id, label })} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'remove' ? (
        <ConfirmDialog
          title={`Remove ${dialog.account.email}?`}
          description="Flow forgets this mailbox and its password. Nothing is deleted from the mailbox itself, and you can add it again later."
          action="Remove"
          onConfirm={() => remove.mutateAsync(dialog.account.id)}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'new-folder' ? (
        <NameDialog title="New folder" label={`Folder in ${accountName(dialog.account)}`} action="Create"
          onSubmit={(name) => folders.create.mutateAsync({ accountId: dialog.account.id, name })} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'rename-folder' ? (
        <NameDialog title="Rename folder" label="Folder name" initial={dialog.folder.name} action="Save"
          onSubmit={(name) => folders.rename.mutateAsync({ accountId: dialog.account.id, path: dialog.folder.path, name })} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'delete-folder' ? (
        <ConfirmDialog
          title={`Delete ${dialog.folder.name}?`}
          description="The folder and every message in it are deleted from the mailbox. This can't be undone."
          action="Delete folder"
          onConfirm={() => folders.remove.mutateAsync({ accountId: dialog.account.id, path: dialog.folder.path })}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </nav>
  );
}
