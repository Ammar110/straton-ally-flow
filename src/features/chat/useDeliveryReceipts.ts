import { useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';
import { acknowledgeDelivery, receiptsAvailable, receiptsUnavailable } from './receipts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

const BATCH_MS = 250;

/**
 * Runs on every page of the app: a message counts as delivered once this app has
 * received it, whether or not chat is open. Anything that arrived while the app
 * was closed or offline is acknowledged as soon as it connects again.
 */
export function useDeliveryReceipts() {
  const { user } = useAuth();
  const userId = user?.id;

  useEffect(() => {
    if (!userId || !receiptsAvailable()) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = new Set<string>();
    // Only direct messages track delivery; this avoids a call per channel message.
    let channels: Set<string> | undefined;

    const flush = async () => {
      timer = undefined;
      const ids = [...pending];
      pending = new Set();
      if (!(await acknowledgeDelivery(ids)) && active) ids.forEach((id) => pending.add(id));
    };

    const catchUp = async () => {
      const [rooms, missed] = await Promise.all([
        db.from('channels').select('id').neq('kind', 'dm'),
        db.rpc('get_undelivered_chat_messages'),
      ]);
      if (!active) return;
      if (rooms.data) channels = new Set((rooms.data as { id: string }[]).map((row) => row.id));
      if (missed.error) {
        receiptsUnavailable(missed.error);
        return;
      }
      ((missed.data ?? []) as { message_id: string }[]).forEach((row) => pending.add(row.message_id));
      await flush();
    };

    const channel = supabase
      .channel(`chat-delivery:${userId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (payload) => {
        const row = payload.new as { id: string; channel_id: string; user_id: string | null };
        if (row.user_id === userId || channels?.has(row.channel_id) || !receiptsAvailable()) return;
        pending.add(row.id);
        timer ??= setTimeout(() => void flush(), BATCH_MS);
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') void catchUp();
      });

    return () => {
      active = false;
      clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [userId]);
}
