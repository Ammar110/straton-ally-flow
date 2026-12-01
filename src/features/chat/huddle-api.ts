import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/hooks/useAuth';

export interface HuddleTarget { channelId: string; title: string; expectedRoomSid?: string; announceOnConnect?: boolean }
export interface HuddleCredentials { url: string; token: string; maxParticipants: number }
interface HuddleStatus { active: boolean; participants: number; roomSid: string | null; maxParticipants: number }

export class HuddleRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function huddleRequest<T>(channelId: string, accessToken: string, method: 'GET' | 'POST' = 'GET', body?: Record<string, unknown>, suffix = ''): Promise<T> {
  const base = (import.meta.env.VITE_SOCKET_URL as string | undefined)?.trim().replace(/\/$/, '') || window.location.origin;
  const response = await fetch(`${base}/api/chat/huddle/${encodeURIComponent(channelId)}${suffix}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const responseBody = await response.json().catch(() => ({}));
  if (!response.ok) throw new HuddleRequestError(responseBody.error || 'Huddle unavailable', response.status);
  return responseBody as T;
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
