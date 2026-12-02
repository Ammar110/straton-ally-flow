import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { call, mailKeys, patchSummaries, type BatchTarget, type MoveTarget, type Outgoing } from './api';
import type {
  BlockedSender, MailCategory, MailContact, MailContactGroup, MailRule, MailSignature, MailTemplate, RecentRecipient, ScheduledMail,
} from './types';

// Everything a person keeps beside a mailbox: signatures, templates, categories,
// contacts, rules, scheduled mail, and what they marked on messages.

const keys = {
  signatures: ['mail', 'signatures'] as const,
  templates: ['mail', 'templates'] as const,
  categories: ['mail', 'categories'] as const,
  contacts: (query: string) => ['mail', 'contacts', query] as const,
  rules: ['mail', 'rules'] as const,
  blocked: ['mail', 'blocked'] as const,
  recent: ['mail', 'recent'] as const,
};

const listKeys = () => ({ queryKey: mailKeys.lists });

function touched(client: QueryClient) {
  void client.invalidateQueries(listKeys());
  void client.invalidateQueries({ queryKey: mailKeys.overview });
}

// ---- Signatures ----

export function useSignatures(enabled = true) {
  return useQuery({
    queryKey: keys.signatures,
    enabled,
    queryFn: () => call<{ signatures: MailSignature[] }>('/signatures').then((r) => r.signatures),
  });
}

export interface SignatureInput {
  id?: string;
  name: string;
  html: string;
  is_default: boolean;
  auto_new: boolean;
  auto_reply: boolean;
  auto_forward: boolean;
}

export function useSaveSignature() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...json }: SignatureInput) => call(id ? `/signatures/${id}` : '/signatures', {
      method: id ? 'PATCH' : 'POST', json,
    }),
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.signatures }),
  });
}

export function useDeleteSignature() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call(`/signatures/${id}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.signatures }),
  });
}

// ---- Templates ----

export function useTemplates(enabled = true) {
  return useQuery({
    queryKey: keys.templates,
    enabled,
    queryFn: () => call<{ templates: MailTemplate[] }>('/templates').then((r) => r.templates),
  });
}

export interface TemplateInput { id?: string; name: string; subject: string; html: string }

export function useSaveTemplate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...json }: TemplateInput) => call(id ? `/templates/${id}` : '/templates', {
      method: id ? 'PATCH' : 'POST', json,
    }),
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.templates }),
  });
}

export function useDeleteTemplate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call(`/templates/${id}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.templates }),
  });
}

// ---- Categories ----

export function useCategories(enabled = true) {
  return useQuery({
    queryKey: keys.categories,
    enabled,
    queryFn: () => call<{ categories: MailCategory[] }>('/categories').then((r) => r.categories),
  });
}

export interface CategoryInput { id?: string; name: string; color: MailCategory['color'] }

export function useSaveCategory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...json }: CategoryInput) => call(id ? `/categories/${id}` : '/categories', {
      method: id ? 'PATCH' : 'POST', json,
    }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.categories });
      touched(client);
    },
  });
}

export function useDeleteCategory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call(`/categories/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.categories });
      touched(client);
    },
  });
}

// ---- Contacts and groups ----

export function useContacts(search = '', enabled = true) {
  return useQuery({
    queryKey: keys.contacts(search),
    enabled,
    staleTime: 60_000,
    queryFn: () => call<{ contacts: MailContact[]; groups: MailContactGroup[] }>(
      `/contacts${search.trim() ? `?q=${encodeURIComponent(search.trim())}` : ''}`,
    ),
  });
}

export interface ContactInput { id?: string; name: string; email: string; company: string; title: string; phone: string }

export function useSaveContact() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...json }: ContactInput) => call(id ? `/contacts/${id}` : '/contacts', {
      method: id ? 'PATCH' : 'POST', json,
    }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['mail', 'contacts'] }),
  });
}

export function useDeleteContact() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call(`/contacts/${id}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['mail', 'contacts'] }),
  });
}

export function useImportContacts() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (contacts: Omit<ContactInput, 'id'>[]) => call<{ added: number }>('/contacts/import', { method: 'POST', json: { contacts } }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['mail', 'contacts'] }),
  });
}

export interface GroupInput { id?: string; name: string; contactIds: string[] }

export function useSaveGroup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name, contactIds }: GroupInput) => (id
      ? call(`/contact-groups/${id}`, { method: 'PUT', json: { contactIds } })
      : call('/contact-groups', { method: 'POST', json: { name, contactIds } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['mail', 'contacts'] }),
  });
}

export function useDeleteGroup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call(`/contact-groups/${id}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['mail', 'contacts'] }),
  });
}

export function useRecentRecipients(enabled = true) {
  return useQuery({
    queryKey: keys.recent,
    enabled,
    staleTime: 60_000,
    queryFn: () => call<{ recipients: RecentRecipient[] }>('/recent').then((r) => r.recipients),
  });
}

// ---- Rules ----

export function useRules(enabled = true) {
  return useQuery({
    queryKey: keys.rules,
    enabled,
    queryFn: () => call<{ rules: MailRule[] }>('/rules').then((r) => r.rules),
  });
}

export interface RuleInputDraft {
  id?: string;
  name: string;
  enabled: boolean;
  account_id: string | null;
  match_from: string;
  match_subject: string;
  match_to: string;
  has_attachment: boolean;
  action_move_role: MailRule['action_move_role'];
  action_move_path: string;
  action_mark_read: boolean;
  action_star: boolean;
  action_category: string;
  action_delete: boolean;
}

export function useSaveRule() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...json }: Partial<MailRule>) => call(id ? `/rules/${id}` : '/rules', {
      method: id ? 'PATCH' : 'POST', json,
    }),
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.rules }),
  });
}

export function useDeleteRule() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call(`/rules/${id}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.rules }),
  });
}

export function useRunRules() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, folder }: { accountId: string; folder: string }) =>
      call<{ scanned: number; changed: number }>(`/accounts/${accountId}/rules/run`, { method: 'POST', json: { folder } }),
    onSettled: () => touched(client),
  });
}

// ---- Scheduled mail ----

export function useScheduled(enabled = true) {
  return useQuery({
    queryKey: mailKeys.scheduled,
    enabled,
    refetchInterval: 60_000,
    queryFn: () => call<{ scheduled: ScheduledMail[] }>('/scheduled')
      .then((r) => r.scheduled.filter((mail) => mail.status === 'pending')),
  });
}

export function useCancelScheduled() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call(`/scheduled/${id}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: mailKeys.scheduled }),
  });
}

// ---- Blocked senders ----

export function useBlocked(enabled = true) {
  return useQuery({
    queryKey: keys.blocked,
    enabled,
    staleTime: 60_000,
    queryFn: () => call<{ blocked: BlockedSender[] }>('/blocks').then((r) => r.blocked),
  });
}

export function useBlockSender() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, folder, address, phishing }: { accountId: string; folder: string; address: string; phishing?: boolean }) =>
      call<{ moved: number }>(`/accounts/${accountId}/messages/block`, { method: 'POST', json: { folder, address, phishing } }),
    onSettled: () => {
      touched(client);
      void client.invalidateQueries({ queryKey: keys.blocked });
    },
  });
}

export function useUnblockSender() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call(`/blocks/${id}`, { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.blocked }),
  });
}

export function useSweep() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, folder, address, action }: { accountId: string; folder: string; address: string; action: 'archive' | 'delete' }) =>
      call<{ moved: number }>(`/accounts/${accountId}/messages/sweep`, { method: 'POST', json: { folder, address, action } }),
    onSettled: () => touched(client),
  });
}

// ---- Moving, copying and restoring ----

export function useCopyMessages() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, folder, uids, to }: BatchTarget & { to: string }) =>
      call<{ to: string }>(`/accounts/${accountId}/messages/copy`, { method: 'POST', json: { folder, uids, to } }),
    onSettled: () => touched(client),
  });
}

export function useRestoreMessages() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, folder, uids }: BatchTarget) =>
      call(`/accounts/${accountId}/messages/restore`, { method: 'POST', json: { folder, uids } }),
    onSettled: () => touched(client),
  });
}

// ---- What a person marked on a message ----

export interface MetaPatch {
  pinned?: boolean;
  categories?: string[];
  follow_up_at?: string | null;
}

export function useSetMeta() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, folder, uids, ...patch }: BatchTarget & MetaPatch) =>
      call(`/accounts/${accountId}/messages/meta`, { method: 'POST', json: { folder, uids, ...patch } }),
    onMutate: ({ accountId, folder, uids, ...patch }) => {
      const summary: Partial<{ pinned: boolean; categories: string[]; followUpAt: string | null }> = {};
      if (patch.pinned !== undefined) summary.pinned = patch.pinned;
      if (patch.categories !== undefined) summary.categories = patch.categories;
      if (patch.follow_up_at !== undefined) summary.followUpAt = patch.follow_up_at;
      patchSummaries(client, { accountId, folder, uids }, summary);
      for (const uid of uids) {
        client.setQueryData(mailKeys.message({ accountId, folder, uid }), (message: unknown) => (
          message ? { ...(message as object), ...summary } : message
        ));
      }
    },
    onSettled: () => touched(client),
  });
}

export function useSnooze() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, folder, uids, until }: BatchTarget & { until: Date | null }) =>
      call(`/accounts/${accountId}/messages/snooze`, { method: 'POST', json: { folder, uids, until: until?.toISOString() ?? null } }),
    onSettled: () => touched(client),
  });
}

/** Where a bulk action put messages, for a toast. */
export const UNDO_NOTE = 'You can undo this from Trash until the mailbox is emptied.';

export type { MoveTarget, Outgoing };
