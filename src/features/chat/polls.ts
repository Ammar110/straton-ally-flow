import { useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useChatSocket } from './useChatSocket';
import { chatKeys } from './api';

// Poll tables are added by the accompanying migration.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export interface PollOption { id: string; poll_id: string; label: string; position: number }
export interface PollResult { option_id: string; vote_count: number; selected: boolean; total_voters: number }
export interface Poll {
  id: string; channel_id: string; message_id: string; question: string;
  multiple_choice: boolean; closes_at: string | null; created_at: string;
}
export interface PollData { poll: Poll; options: PollOption[]; results: PollResult[] }

function value<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  return result.data as T;
}

export function usePoll(pollId: string, channelId: string) {
  const socket = useChatSocket();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!socket) return;
    const changed = (event: { pollId?: string; channelId?: string }) => {
      if (event.pollId === pollId && event.channelId === channelId) void queryClient.invalidateQueries({ queryKey: ['chat', 'poll', pollId] });
    };
    socket.on('chat:poll:changed', changed);
    return () => { socket.off('chat:poll:changed', changed); };
  }, [socket, pollId, channelId, queryClient]);
  return useQuery({
    queryKey: ['chat', 'poll', pollId],
    queryFn: async (): Promise<PollData> => {
      const [poll, options, results] = await Promise.all([
        db.from('chat_polls').select('id, channel_id, message_id, question, multiple_choice, closes_at, created_at').eq('id', pollId).eq('channel_id', channelId).single(),
        db.from('chat_poll_options').select('id, poll_id, label, position').eq('poll_id', pollId).order('position'),
        db.rpc('get_chat_poll_results', { _poll_id: pollId }),
      ]);
      return { poll: value<Poll>(poll), options: value<PollOption[]>(options), results: value<PollResult[]>(results) };
    },
  });
}

export function useCreatePoll(channelId: string) {
  const socket = useChatSocket();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { question: string; options: string[]; multipleChoice: boolean; closesAt: string | null }) => {
      const rows = value<{ poll_id: string; message_id: string }[]>(await db.rpc('create_chat_poll', {
        _channel_id: channelId, _question: input.question, _options: input.options,
        _multiple_choice: input.multipleChoice, _closes_at: input.closesAt,
      }));
      if (!rows[0]) throw new Error('Poll was not created');
      return rows[0];
    },
    onSuccess: (row) => {
      void queryClient.invalidateQueries({ queryKey: chatKeys.messages(channelId) });
      socket?.emit('chat:message:sent', { channelId, parentId: null, messageId: row.message_id });
    },
  });
}

export function useVotePoll(pollId: string, channelId: string) {
  const socket = useChatSocket();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (optionId: string) => value<boolean>(await db.rpc('vote_chat_poll', { _poll_id: pollId, _option_id: optionId })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['chat', 'poll', pollId] });
      socket?.emit('chat:poll:changed', { channelId, pollId });
    },
  });
}
