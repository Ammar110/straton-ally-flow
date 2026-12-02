import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { MESSAGE_COLUMNS } from './api';
import type { ChatMessage } from './types';

// These tables are created by the chat message tools migration.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;
const actionKey = (channelId: string) => ['chat', 'message-actions', channelId] as const;

interface ActionState {
  saved: Set<string>;
  pinned: Set<string>;
  muted: Set<string>;
  reminders: Map<string, { id: string; remind_at: string }>;
}

async function rows<T>(request: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
  const result = await request;
  if (result.error) throw new Error(result.error.message);
  return result.data as T;
}

export function useMessageActions(channelId: string) {
  const { user } = useAuth();
  return useQuery({
    queryKey: actionKey(channelId),
    enabled: Boolean(user),
    staleTime: 30_000,
    queryFn: async (): Promise<ActionState> => {
      const [saved, pinned, muted, reminders] = await Promise.all([
        rows<{ message_id: string }[]>(db.from('chat_saved_messages').select('message_id').eq('channel_id', channelId)),
        rows<{ message_id: string }[]>(db.from('chat_pinned_messages').select('message_id').eq('channel_id', channelId)),
        rows<{ parent_message_id: string }[]>(db.from('chat_thread_mutes').select('parent_message_id').eq('channel_id', channelId)),
        rows<{ id: string; message_id: string; remind_at: string }[]>(db.from('chat_message_reminders').select('id, message_id, remind_at').eq('channel_id', channelId).is('sent_at', null)),
      ]);
      return {
        saved: new Set(saved.map((row) => row.message_id)),
        pinned: new Set(pinned.map((row) => row.message_id)),
        muted: new Set(muted.map((row) => row.parent_message_id)),
        reminders: new Map(reminders.map((row) => [row.message_id, { id: row.id, remind_at: row.remind_at }])),
      };
    },
  });
}

export function useToggleMessageAction() {
  const client = useQueryClient();
  const { user } = useAuth();
  return useMutation({
    mutationFn: async ({ message, kind, active }: { message: ChatMessage; kind: 'saved' | 'pinned' | 'muted'; active: boolean }) => {
      if (!user) throw new Error('Sign in to use message actions');
      const table = kind === 'saved' ? 'chat_saved_messages' : kind === 'pinned' ? 'chat_pinned_messages' : 'chat_thread_mutes';
      const key = kind === 'muted' ? 'parent_message_id' : 'message_id';
      const id = kind === 'muted' ? message.parent_id ?? message.id : message.id;
      if (active) {
        await rows(db.from(table).delete().eq(key, id).eq(kind === 'pinned' ? 'channel_id' : 'user_id', kind === 'pinned' ? message.channel_id : user.id));
      } else {
        await rows(db.from(table).insert({ channel_id: message.channel_id, [key]: id, [kind === 'pinned' ? 'pinned_by' : 'user_id']: user.id }));
      }
      return message.channel_id;
    },
    onSuccess: (channelId) => {
      void client.invalidateQueries({ queryKey: actionKey(channelId) });
      void client.invalidateQueries({ queryKey: ['chat', 'saved-list'] });
    },
  });
}

export function useSetMessageReminder() {
  const client = useQueryClient();
  const { user } = useAuth();
  return useMutation({
    mutationFn: async ({ message, remindAt, currentId }: { message: ChatMessage; remindAt?: string; currentId?: string }) => {
      if (!user) throw new Error('Sign in to set a reminder');
      if (currentId) await rows(db.from('chat_message_reminders').delete().eq('id', currentId));
      if (remindAt) await rows(db.from('chat_message_reminders').insert({ user_id: user.id, message_id: message.id, channel_id: message.channel_id, remind_at: remindAt }));
      return message.channel_id;
    },
    onSuccess: (channelId) => void client.invalidateQueries({ queryKey: actionKey(channelId) }),
  });
}

export function useSavedMessages() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['chat', 'saved-list', user?.id],
    enabled: Boolean(user),
    queryFn: async () => {
      const saves = await rows<{ message_id: string; channel_id: string; created_at: string }[]>(
        db.from('chat_saved_messages').select('message_id, channel_id, created_at').order('created_at', { ascending: false }).limit(100),
      );
      if (!saves.length) return [];
      const messages = await rows<ChatMessage[]>(db.from('messages').select(MESSAGE_COLUMNS).in('id', saves.map((item) => item.message_id)));
      const byId = new Map(messages.map((message) => [message.id, message]));
      return saves.map((save) => ({ ...save, message: byId.get(save.message_id) })).filter((item) => item.message && !item.message.deleted_at);
    },
  });
}

export function usePinnedMessages(channelId: string) {
  const state = useMessageActions(channelId);
  return useQuery({
    queryKey: ['chat', 'pinned-list', channelId, [...(state.data?.pinned ?? [])].join(',')],
    enabled: Boolean(state.data?.pinned.size),
    queryFn: async () => rows<ChatMessage[]>(db.from('messages').select(MESSAGE_COLUMNS).in('id', [...state.data!.pinned])),
  });
}

export async function markMessageUnread(message: ChatMessage) {
  await rows(db.rpc('mark_chat_message_unread', { _message_id: message.parent_id ?? message.id }));
}
