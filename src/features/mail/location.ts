import { useCallback, useMemo } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { ListFilter, MailSort, MessageRef } from './types';

/**
 * Where the person is in Mail, kept in the address so Back works and a view
 * can be reloaded:
 *   /mail                          every inbox together
 *   /mail/<account>?folder=Sent    one folder of one mailbox
 *   ...&q=invoice&filter=unread    search and filter
 *   ...&from=ana&subject=quote     advanced search
 *   ...&sort=sender                the order of the list
 *   ...&open=<uid>                 the open message (<account>:<uid> combined)
 */
export interface MailView {
  /** null: every inbox together. */
  accountId: string | null;
  folder: string;
  query: string;
  from: string;
  to: string;
  subject: string;
  since: string;
  before: string;
  sort: MailSort;
  filter: ListFilter;
  open: MessageRef | null;
}

const SORTS: MailSort[] = ['newest', 'oldest', 'unread', 'sender', 'subject'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function mailHref(view: Partial<MailView>) {
  const params = new URLSearchParams();
  if (view.accountId && view.folder && view.folder !== 'INBOX') params.set('folder', view.folder);
  if (view.query) params.set('q', view.query);
  for (const key of ['from', 'to', 'subject'] as const) if (view[key]) params.set(key, view[key]!);
  for (const key of ['since', 'before'] as const) if (view[key] && DATE.test(view[key]!)) params.set(key, view[key]!);
  if (view.sort && view.sort !== 'newest') params.set('sort', view.sort);
  if (view.filter && view.filter !== 'all') params.set('filter', view.filter);
  if (view.open) params.set('open', view.accountId ? String(view.open.uid) : `${view.open.accountId}:${view.open.uid}`);
  const search = params.toString();
  return `/mail${view.accountId ? `/${view.accountId}` : ''}${search ? `?${search}` : ''}`;
}

const dateOf = (value: string | null) => (value && DATE.test(value) ? value : '');

export function useMailView() {
  const { accountId: param } = useParams();
  const [search] = useSearchParams();
  const navigate = useNavigate();

  const view = useMemo<MailView>(() => {
    const accountId = param ?? null;
    const folder = accountId ? search.get('folder') || 'INBOX' : 'INBOX';
    const filterParam = search.get('filter');
    const filter: ListFilter = filterParam === 'unread' || filterParam === 'starred' ? filterParam : 'all';
    const sortParam = search.get('sort') as MailSort | null;
    const sort: MailSort = sortParam && SORTS.includes(sortParam) ? sortParam : 'newest';
    const openParam = search.get('open') ?? '';
    let open: MessageRef | null = null;
    if (accountId && /^\d+$/.test(openParam)) open = { accountId, folder, uid: Number(openParam) };
    const unified = /^([0-9a-f-]{36}):(\d+)$/i.exec(openParam);
    if (!accountId && unified) open = { accountId: unified[1], folder: 'INBOX', uid: Number(unified[2]) };
    return {
      accountId,
      folder,
      query: search.get('q') ?? '',
      from: search.get('from') ?? '',
      to: search.get('to') ?? '',
      subject: search.get('subject') ?? '',
      since: dateOf(search.get('since')),
      before: dateOf(search.get('before')),
      sort,
      filter,
      open,
    };
  }, [param, search]);

  const go = useCallback((next: Partial<MailView>, options?: { replace?: boolean }) => {
    navigate(mailHref({ ...view, ...next }), options);
  }, [navigate, view]);

  return { view, go };
}

/** The text and advanced fields the list asks the server for. */
export function searchOf(view: MailView) {
  return {
    query: view.query,
    from: view.from,
    to: view.to,
    subject: view.subject,
    since: view.since,
    before: view.before,
  };
}
