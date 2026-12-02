import { useEffect, useState } from 'react';
import { Inbox } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useAccounts, useOverview } from './api';
import { AccountDialog } from './components/AccountDialog';
import { ComposeHost } from './components/Compose';
import { MailSettings } from './components/MailSettings';
import { ShortcutsDialog } from './components/Shortcuts';
import { MessageList } from './components/MessageList';
import { MessageView } from './components/MessageView';
import { openCompose } from './compose-store';
import { useMailView } from './location';
import { openShortcuts } from './ui-store';

/** Mail: each person's own mailboxes, read and written through Flow's server. */
export default function MailPage() {
  const accounts = useAccounts();
  const overview = useOverview((accounts.data?.length ?? 0) > 0);
  const { view, go } = useMailView();
  const [adding, setAdding] = useState(false);

  // c writes, / searches, ? shows the shortcuts; only outside a text field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const node = event.target as HTMLElement | null;
      if (node?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === '?') {
        event.preventDefault();
        openShortcuts();
      } else if (event.key.toLowerCase() === 'c') {
        event.preventDefault();
        openCompose({ accountId: view.accountId ?? accounts.data?.[0]?.id, kind: 'new' });
      } else if (event.key === '/') {
        event.preventDefault();
        window.dispatchEvent(new Event('mail:focus-search'));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [accounts.data, view.accountId]);

  if (accounts.isLoading) return <div className="h-full" />;

  if (accounts.error) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-[14px] font-medium">Mail isn't available right now</p>
        <p className="max-w-sm text-[13px] text-muted-foreground">{(accounts.error as Error).message}</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => void accounts.refetch()}>Try again</Button>
      </div>
    );
  }

  const list = accounts.data ?? [];
  if (list.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-border text-muted-foreground"><Inbox className="h-5 w-5" aria-hidden /></span>
        <div>
          <p className="text-[14px] font-medium">Read your work email next to your team</p>
          <p className="mt-1 max-w-sm text-[13px] text-muted-foreground">Connect a Hostinger, GoDaddy or Gmail mailbox, or any IMAP server. Only you can see it.</p>
        </div>
        <Button size="sm" onClick={() => setAdding(true)}>Add mailbox</Button>
        {adding ? <AccountDialog onClose={() => setAdding(false)} onAdded={(a) => go({ accountId: a.id, folder: 'INBOX', open: null, query: '', filter: 'all' })} /> : null}
      </div>
    );
  }

  const account = view.accountId ? list.find((a) => a.id === view.accountId) : undefined;
  if (view.accountId && !account) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-[14px] font-medium">This mailbox isn't connected</p>
        <p className="text-[13px] text-muted-foreground">It may have been removed from Flow.</p>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => go({ accountId: null, open: null })}>Go to all inboxes</Button>
      </div>
    );
  }

  const folders = (id: string | undefined) => overview.data?.find((o) => o.id === id)?.folders ?? null;
  const openAccount = view.open ? list.find((a) => a.id === view.open!.accountId) : undefined;
  const close = () => go({ open: null });

  return (
    <div className="flex h-full min-h-0">
      <section
        aria-label="Messages"
        className={cn('min-h-0 min-w-0 flex-col border-r border-border md:flex md:w-[340px] md:shrink-0 lg:w-[380px]', view.open ? 'hidden' : 'flex w-full')}
      >
        <MessageList view={view} go={go} accounts={list} folders={folders(view.accountId ?? undefined)} />
      </section>
      <section aria-label="Message" className={cn('min-h-0 min-w-0 flex-1', view.open ? 'flex' : 'hidden md:flex')}>
        {view.open ? (
          <MessageView
            key={`${view.open.accountId}:${view.open.folder}:${view.open.uid}`}
            messageRef={view.open}
            account={openAccount}
            folders={folders(view.open.accountId)}
            onBack={close}
            onGone={() => go({ open: null }, { replace: true })}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-[13px] text-muted-foreground">Choose a message to read it</div>
        )}
      </section>
      <ComposeHost />
      <MailSettings />
      <ShortcutsDialog />
    </div>
  );
}
