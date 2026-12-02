import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';

export const unreadNotificationsKey = (userId: string | undefined) => ['notifications', 'unread', userId] as const;

export function useUnreadNotifications() {
  const { user } = useAuth();
  return useQuery({
    queryKey: unreadNotificationsKey(user?.id),
    enabled: Boolean(user?.id),
    staleTime: 30_000,
    queryFn: async () => {
      const { count, error } = await supabase
        .from('work_notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user!.id)
        .eq('is_read', false);
      if (error) throw error;
      return count ?? 0;
    },
  });
}
