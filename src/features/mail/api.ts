import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { authHeader, driveBase } from '@/features/drive/server';
import type {
  AccountOverview, Attachment, FullMessage, Importance, ListFilter, ListSearch, MailAccount, MessagePage, MessageRef, MessageSummary, Provider,
  Sensitivity, ServerSettings, UnifiedPage,
} from './types';

/** How often open lists and counts look for new mail. */
export const POLL_MS = 30_000;

export class MailApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

export async function call<T>(path: string, init: { method?: string; json?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${driveBase()}/api/mail${path}`, {
      method: init.method ?? 'GET',
      signal: init.signal,
      headers: { ...(await authHeader()), ...(init.json === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new MailApiError("Flow's server can't be reached. Check your connection.", 0);
  }
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // An HTML error page from a proxy.
  }
  if (!response.ok) {
    const message = typeof body.error === 'string' ? body.error : "The mail service isn't available. Try again in a moment.";
    throw new MailApiError(message, response.status, typeof body.code === 'string' ? body.code : undefined);
  }
  return body as T;
}

const q = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
};

export const mailKeys = {
  all: ['mail'] as const,
  providers: ['mail', 'providers'] as const,
  accounts: ['mail', 'accounts'] as const,
  overview: ['mail', 'overview'] as const,
  lists: ['mail', 'list'] as const,
  list: (accountId: string, folder: string, query: string, filter: ListFilter) => ['mail', 'list', accountId, folder, query, filter] as const,
  unified: (query: string, filter: ListFilter) => ['mail', 'list', 'unified', query, filter] as const,
  scheduled: ['mail', 'scheduled'] as const,
  message: (ref: MessageRef) => ['mail', 'message', ref.accountId, ref.folder, ref.uid] as const,
  thread: (ref: MessageRef) => ['mail', 'thread', ref.accountId, ref.folder, ref.uid] as const,
};

// ---- Accounts ----

export function useProviders() {
  return useQuery({ queryKey: mailKeys.providers, queryFn: () => call<{ providers: Provider[] }>('/providers').then((r) => r.providers), staleTime: Infinity });
}

export function useAccounts() {
  return useQuery({ queryKey: mailKeys.accounts, queryFn: () => call<{ accounts: MailAccount[] }>('/accounts').then((r) => r.accounts) });
}

/** Folders and unread counts of every mailbox, kept fresh. */
export function useOverview(enabled = true) {
  return useQuery({
    queryKey: mailKeys.overview,
    queryFn: ({ signal }) => call<{ accounts: AccountOverview[] }>('/overview', { signal }).then((r) => r.accounts),
    enabled,
    refetchInterval: POLL_MS,
    staleTime: 10_000,
  });
}

export interface AccountSetup {
  provider: string;
  email: string;
  password: string;
  username?: string;
  label?: string;
  display_name?: string;
  imap?: ServerSettings;
  smtp?: ServerSettings;
}

export function useAddAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (setup: AccountSetup) => call<{ account: MailAccount }>('/accounts', { method: 'POST', json: setup }).then((r) => r.account),
    onSuccess: () => invalidateAll(client),
  });
}

export function useRelogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...setup }: Omit<AccountSetup, 'provider' | 'email'> & { id: string }) =>
      call<{ account: MailAccount }>(`/accounts/${id}/login`, { method: 'PUT', json: setup }).then((r) => r.account),
    onSuccess: () => invalidateAll(client),
  });
}

export function useUpdateAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: string; label?: string; display_name?: string; position?: number; save_sent?: boolean }) =>
      call<{ account: MailAccount }>(`/accounts/${id}`, { method: 'PATCH', json: patch }).then((r) => r.account),
    onSuccess: () => client.invalidateQueries({ queryKey: mailKeys.accounts }),
  });
}

export function useRemoveAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call(`/accounts/${id}`, { method: 'DELETE' }),
    onSuccess: () => invalidateAll(client),
  });
}

function invalidateAll(client: QueryClient) {
  return client.invalidateQueries({ queryKey: mailKeys.all });
}

// ---- Lists and messages ----

const advanced = (search: ListSearch) => ({
  from: search.from, to: search.to, subject: search.subject, since: search.since, before: search.before,
});

export function useMessages(accountId: string | null, folder: string, search: ListSearch, filter: ListFilter) {
  return useInfiniteQuery({
    queryKey: [...mailKeys.list(accountId ?? '', folder, search.query, filter), advanced(search)],
    enabled: Boolean(accountId),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => call<MessagePage>(`/accounts/${accountId}/messages${q({
      folder, page: pageParam, q: search.query, filter: filter === 'all' ? undefined : filter, ...advanced(search),
    })}`, { signal }),
    getNextPageParam: (last) => (last.hasMore ? last.page + 1 : undefined),
    refetchInterval: POLL_MS,
    placeholderData: keepPreviousData,
  });
}

/** Every inbox together. More is a larger limit, since the newest of each inbox decide the order. */
export function useUnified(search: ListSearch, filter: ListFilter, limit: number, enabled = true) {
  return useQuery({
    queryKey: [...mailKeys.unified(search.query, filter), limit, advanced(search)],
    enabled,
    queryFn: ({ signal }) => call<UnifiedPage>(`/unified${q({ limit, q: search.query, filter: filter === 'all' ? undefined : filter, ...advanced(search) })}`, { signal }),
    refetchInterval: POLL_MS,
    placeholderData: keepPreviousData,
  });
}

export function useMessage(ref: MessageRef | null) {
  const client = useQueryClient();
  return useQuery({
    queryKey: ref ? mailKeys.message(ref) : ['mail', 'message', 'none'],
    enabled: Boolean(ref),
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => {
      const message = await call<{ message: FullMessage }>(`/accounts/${ref!.accountId}/message${q({ folder: ref!.folder, uid: ref!.uid })}`, { signal }).then((r) => r.message);
      // Opening marks it read on the server; show that in the lists and counts right away.
      patchSummaries(client, ref!, { seen: true });
      void client.invalidateQueries({ queryKey: mailKeys.overview });
      return message;
    },
  });
}

export function useThread(ref: MessageRef | null, message: FullMessage | undefined) {
  return useQuery({
    queryKey: ref ? mailKeys.thread(ref) : ['mail', 'thread', 'none'],
    enabled: Boolean(ref && message && (message.references.length > 0 || message.inReplyTo || message.threadId || message.messageId)),
    staleTime: 60_000,
    queryFn: ({ signal }) => call<{ messages: MessageSummary[] }>(`/accounts/${ref!.accountId}/thread`, {
      method: 'POST',
      signal,
      json: { folder: ref!.folder, uid: ref!.uid, messageId: message!.messageId, inReplyTo: message!.inReplyTo, references: message!.references, threadId: message!.threadId },
    }).then((r) => r.messages),
  });
}

/** Changes cached list rows in place, so a click shows at once. */
export function patchSummaries(client: QueryClient, ref: Pick<MessageRef, 'accountId' | 'folder'> & { uids?: number[]; uid?: number }, patch: Partial<MessageSummary>) {
  const uids = new Set(ref.uids ?? (ref.uid ? [ref.uid] : []));
  const touch = <T extends MessageSummary>(m: T, accountId: string, folder: string): T =>
    accountId === ref.accountId && folder === ref.folder && uids.has(m.uid) ? { ...m, ...patch } : m;
  client.setQueriesData<{ pages: MessagePage[]; pageParams: unknown[] }>({ queryKey: [...mailKeys.lists, ref.accountId, ref.folder] }, (data) =>
    data ? { ...data, pages: data.pages.map((page) => ({ ...page, messages: page.messages.map((m) => touch(m, ref.accountId, ref.folder)) })) } : data);
  client.setQueriesData<UnifiedPage>({ queryKey: [...mailKeys.lists, 'unified'] }, (data) =>
    data ? { ...data, messages: data.messages.map((m) => touch(m, m.accountId, m.folder)) } : data);
}

function dropSummaries(client: QueryClient, accountId: string, folder: string, uids: number[]) {
  const gone = new Set(uids);
  client.setQueriesData<{ pages: MessagePage[]; pageParams: unknown[] }>({ queryKey: [...mailKeys.lists, accountId, folder] }, (data) =>
    data ? { ...data, pages: data.pages.map((page) => ({ ...page, messages: page.messages.filter((m) => !gone.has(m.uid)) })) } : data);
  client.setQueriesData<UnifiedPage>({ queryKey: [...mailKeys.lists, 'unified'] }, (data) =>
    data ? { ...data, messages: data.messages.filter((m) => !(m.accountId === accountId && m.folder === folder && gone.has(m.uid))) } : data);
}

export interface BatchTarget {
  accountId: string;
  folder: string;
  uids: number[];
}

export function useSetFlags() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, folder, uids, ...flags }: BatchTarget & { seen?: boolean; flagged?: boolean }) =>
      call(`/accounts/${accountId}/messages/flags`, { method: 'POST', json: { folder, uids, ...flags } }),
    onMutate: ({ accountId, folder, uids, ...flags }) => {
      patchSummaries(client, { accountId, folder, uids }, flags);
      for (const uid of uids) {
        client.setQueryData<FullMessage>(mailKeys.message({ accountId, folder, uid }), (m) => (m ? { ...m, ...flags } : m));
      }
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: mailKeys.overview });
      void client.invalidateQueries({ queryKey: mailKeys.lists });
    },
  });
}

export type MoveTarget = { role: 'inbox' | 'archive' | 'spam' | 'trash' } | { to: string };

export function useMoveMessages() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, folder, uids, target }: BatchTarget & { target: MoveTarget }) =>
      call<{ to: string }>(`/accounts/${accountId}/messages/move`, { method: 'POST', json: { folder, uids, ...target } }),
    onMutate: ({ accountId, folder, uids }) => dropSummaries(client, accountId, folder, uids),
    onSettled: () => invalidateAll(client),
  });
}

export function useDeleteMessages() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, folder, uids }: BatchTarget) =>
      call<{ permanent: boolean }>(`/accounts/${accountId}/messages/delete`, { method: 'POST', json: { folder, uids } }),
    onMutate: ({ accountId, folder, uids }) => dropSummaries(client, accountId, folder, uids),
    onSettled: () => invalidateAll(client),
  });
}

// ---- Folders ----

export function useFolderActions() {
  const client = useQueryClient();
  const done = () => invalidateAll(client);
  return {
    create: useMutation({
      mutationFn: ({ accountId, name }: { accountId: string; name: string }) =>
        call<{ path: string }>(`/accounts/${accountId}/folders`, { method: 'POST', json: { name } }),
      onSuccess: done,
    }),
    rename: useMutation({
      mutationFn: ({ accountId, path, name }: { accountId: string; path: string; name: string }) =>
        call<{ path: string }>(`/accounts/${accountId}/folders`, { method: 'PATCH', json: { path, name } }),
      onSuccess: done,
    }),
    remove: useMutation({
      mutationFn: ({ accountId, path }: { accountId: string; path: string }) =>
        call(`/accounts/${accountId}/folders${q({ path })}`, { method: 'DELETE' }),
      onSuccess: done,
    }),
  };
}

// ---- Sending ----

export interface OutgoingAttachment {
  name: string;
  type: string;
  size: number;
  /** base64, for a file from this computer */
  data?: string;
  /** an attachment of a message in the same mailbox, when forwarding */
  ref?: { folder: string; uid: number; part: string; raw?: boolean };
}

export interface Outgoing {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  text: string;
  /** The formatted body; text is the fallback for mail apps that show only text. */
  html?: string;
  importance?: Importance;
  sensitivity?: Sensitivity;
  readReceipt?: boolean;
  deliveryReceipt?: boolean;
  inReplyTo?: string;
  references?: string[];
  attachments: OutgoingAttachment[];
  /** The saved draft this replaces. */
  draft?: { folder: string; uid: number } | null;
  /** The message this answers, to mark it answered. */
  answering?: { folder: string; uid: number } | null;
}

const wire = (mail: Outgoing) => ({
  ...mail,
  attachments: mail.attachments.map((a) => (a.ref ? { ref: a.ref } : { name: a.name, type: a.type, data: a.data })),
});

export function useSend() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, mail }: { accountId: string; mail: Outgoing }) =>
      call<{ ok: true; warnings: string[] }>(`/accounts/${accountId}/send`, { method: 'POST', json: wire(mail) }),
    onSuccess: () => invalidateAll(client),
  });
}

/** Sends at a later time; the server keeps it and sends it when it is due. */
export function useScheduleSend() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, sendAt, mail }: { accountId: string; sendAt: Date; mail: Outgoing }) =>
      call<{ scheduled: { id: string } }>(`/accounts/${accountId}/schedule`, { method: 'POST', json: { send_at: sendAt.toISOString(), mail: wire(mail) } }),
    onSuccess: () => client.invalidateQueries({ queryKey: mailKeys.scheduled }),
  });
}

export function useSaveDraft() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, mail }: { accountId: string; mail: Outgoing }) =>
      call<{ draft: { folder: string; uid: number | null }; attachments: Attachment[] }>(`/accounts/${accountId}/drafts`, { method: 'POST', json: wire(mail) }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: mailKeys.overview });
      void client.invalidateQueries({ queryKey: mailKeys.lists });
    },
  });
}

/** Saves an attachment. It always downloads: nothing from a message is opened inside Flow. */
export async function downloadAttachment(ref: MessageRef, part: string, filename: string) {
  let response: Response;
  try {
    response = await fetch(`${driveBase()}/api/mail/accounts/${ref.accountId}/attachment${q({ folder: ref.folder, uid: ref.uid, part })}`, { headers: await authHeader() });
  } catch {
    throw new MailApiError("Flow's server can't be reached. Check your connection.", 0);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new MailApiError(typeof body.error === 'string' ? body.error : 'The attachment could not be downloaded.', response.status);
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
