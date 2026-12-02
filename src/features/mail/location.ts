import { useCallback, useMemo } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { ListFilter, MessageRef } from './types';

/**
 * Where the person is in Mail, kept in the address so Back works and a view
 * can be reloaded:
 *   /mail                          every inbox together
 *   /mail/<account>?folder=Sent    one folder of one mailbox
 *   ...&q=invoice&filter=unread    search and filter
 *   ...&open=<uid>                 the open message (<account>:<uid> in the combined view)
 */
export interface MailView {
  /** null: every inbox together. */
  accountId: string | null;
  folder: string;
  query: string;
  filter: ListFilter;
  open: MessageRef | null;
}

export function mailHref(view: Partial<MailView>) {
  const params = new URLSearchParams();
  if (view.accountId && view.folder && view.folder !== 'INBOX') params.set('folder', view.folder);
  if (view.query) params.set('q', view.query);
  if (view.filter && view.filter !== 'all') params.set('filter', view.filter);
  if (view.open) params.set('open', view.accountId ? String(view.open.uid) : `${view.open.accountId}:${view.open.uid}`);
  const search = params.toString();
  return `/mail${view.accountId ? `/${view.accountId}` : ''}${search ? `?${search}` : ''}`;
}

export function useMailView() {
  const { accountId: param } = useParams();
  const [search] = useSearchParams();
  const navigate = useNavigate();

  const view = useMemo<MailView>(() => {
    const accountId = param ?? null;
    const folder = accountId ? search.get('folder') || 'INBOX' : 'INBOX';
    const filterParam = search.get('filter');
    const filter: ListFilter = filterParam === 'unread' || filterParam === 'starred' ? filterParam : 'all';
    const openParam = search.get('open') ?? '';
    let open: MessageRef | null = null;
    if (accountId && /^\d+$/.test(openParam)) open = { accountId, folder, uid: Number(openParam) };
    const unified = /^([0-9a-f-]{36}):(\d+)$/i.exec(openParam);
    if (!accountId && unified) open = { accountId: unified[1], folder: 'INBOX', uid: Number(unified[2]) };
    return { accountId, folder, query: search.get('q') ?? '', filter, open };
  }, [param, search]);

  const go = useCallback((next: Partial<MailView>, options?: { replace?: boolean }) => {
    navigate(mailHref({ ...view, ...next }), options);
  }, [navigate, view]);

  return { view, go };
}
