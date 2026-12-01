import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/hooks/useAuth';

export interface HuddleTarget { channelId: string; title: string }
export interface HuddleCredentials { url: string; token: string; maxParticipants: number }
interface HuddleStatus { active: boolean; participants: number; maxParticipants: number }

export async function huddleRequest<T>(channelId: string, accessToken: string, method: 'GET' | 'POST' = 'GET'): Promise<T> {
  const base = (import.meta.env.VITE_SOCKET_URL as string | undefined)?.trim().replace(/\/$/, '') || window.location.origin;
  const response = await fetch(`${base}/api/chat/huddle/${encodeURIComponent(channelId)}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: 'no-store',
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || 'Huddle unavailable');
  return body as T;
}

export function useHuddleStatus(channelId: string, enabled: boolean) {
  const { session } = useAuth();
  return useQuery({
    queryKey: ['chat', 'huddle', channelId],
    enabled: enabled && Boolean(session?.access_token),
    queryFn: () => huddleRequest<HuddleStatus>(channelId, session!.access_token),
    retry: false,
    staleTime: 10_000,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  });
}
