import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/hooks/useAuth';
import { chatKeys } from './api';

interface RoomEvent {
  channelId: string;
  parentId: string | null;
}

interface TypingEvent extends RoomEvent {
  userId: string;
  sessionId: string;
  typing: boolean;
}

interface MessageEvent extends RoomEvent {
  messageId: string;
}

const TYPING_IDLE_MS = 2_500;
const TYPING_REPEAT_MS = 1_500;
const TYPING_STALE_MS = 6_000;

/** One authenticated socket for the current chat page; Supabase remains the durable message source. */
export function useChatSocket() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const [connectionState, setConnectionState] = useState<{ token: string; socket: Socket } | null>(null);
  const token = session?.access_token;

  useEffect(() => {
    if (!token) return;
    const url = (import.meta.env.VITE_SOCKET_URL as string | undefined)?.trim() || window.location.origin;
    const connection = io(url, {
      auth: { token },
      transports: ['websocket'],
      autoConnect: false,
      reconnectionDelay: 1_000,
      reconnectionDelayMax: 5_000,
    });
    const onMessage = (message: MessageEvent) => {
      if (!message?.channelId || !message.messageId) return;
      void queryClient.invalidateQueries({ queryKey: chatKeys.messages(message.channelId) });
      if (message.parentId) void queryClient.invalidateQueries({ queryKey: chatKeys.thread(message.parentId) });
      void queryClient.invalidateQueries({ queryKey: chatKeys.channels() });
    };
    connection.on('chat:message', onMessage);
    setConnectionState({ token, socket: connection });
    connection.connect();
    return () => {
      connection.off('chat:message', onMessage);
      connection.disconnect();
    };
  }, [token, queryClient]);

  return connectionState?.token === token ? connectionState.socket : null;
}

export function useTypingRoom(socket: Socket | null, channelId: string, parentId: string | null, myUserId?: string, enabled = true) {
  const [typing, setTyping] = useState<Map<string, { userId: string; expiresAt: number }>>(() => new Map());
  const joined = useRef(false);
  const typingActive = useRef(false);
  const lastSent = useRef(0);
  const idleTimer = useRef<ReturnType<typeof setTimeout>>();

  const stopTyping = useCallback(() => {
    clearTimeout(idleTimer.current);
    if (typingActive.current && socket?.connected && joined.current) socket.emit('chat:typing', { channelId, parentId, typing: false });
    typingActive.current = false;
    lastSent.current = 0;
  }, [socket, channelId, parentId]);

  const notifyTyping = useCallback((active: boolean) => {
    if (!active) return stopTyping();
    if (!socket?.connected || !joined.current || document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - lastSent.current >= TYPING_REPEAT_MS) {
      socket.emit('chat:typing', { channelId, parentId, typing: true });
      typingActive.current = true;
      lastSent.current = now;
    }
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(stopTyping, TYPING_IDLE_MS);
  }, [socket, channelId, parentId, stopTyping]);

  useEffect(() => {
    if (!socket || !enabled) return;
    const room = { channelId, parentId };
    let active = true;
    setTyping(new Map());
    const join = () => socket.emit('chat:join', room, (result: { ok?: boolean }) => {
      if (active) joined.current = Boolean(result?.ok);
    });
    const onDisconnect = () => {
      joined.current = false;
      typingActive.current = false;
      setTyping(new Map());
    };
    const onTyping = (event: TypingEvent) => {
      if (event.channelId !== channelId || (event.parentId ?? null) !== parentId || event.userId === myUserId) return;
      setTyping((current) => {
        const next = new Map(current);
        if (event.typing) next.set(event.sessionId, { userId: event.userId, expiresAt: Date.now() + TYPING_STALE_MS });
        else next.delete(event.sessionId);
        return next;
      });
    };
    socket.on('connect', join);
    socket.on('disconnect', onDisconnect);
    socket.on('chat:typing', onTyping);
    if (socket.connected) join();
    const timer = setInterval(() => {
      setTyping((current) => {
        if (![...current.values()].some((entry) => entry.expiresAt <= Date.now())) return current;
        return new Map([...current].filter(([, entry]) => entry.expiresAt > Date.now()));
      });
    }, 1_000);
    return () => {
      active = false;
      stopTyping();
      joined.current = false;
      clearInterval(timer);
      socket.emit('chat:leave', room);
      socket.off('connect', join);
      socket.off('disconnect', onDisconnect);
      socket.off('chat:typing', onTyping);
    };
  }, [socket, channelId, parentId, myUserId, enabled, stopTyping]);

  return { typingUserIds: [...new Set([...typing.values()].map((entry) => entry.userId))], notifyTyping, stopTyping };
}
