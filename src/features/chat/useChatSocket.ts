import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import type { Socket } from 'socket.io-client';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/hooks/useAuth';
import { chatKeys, useMyChannels } from './api';
import { presenceStore } from './presence';
import { jamStore, useJamOpen } from './jam-store';

type ActivityKind = 'typing' | 'audio' | 'video';

interface RoomEvent {
  channelId: string;
  parentId: string | null;
}

export interface ChatActivity extends RoomEvent {
  userId: string;
  sessionId: string;
  kind: ActivityKind;
  active: boolean;
}

interface LegacyTypingEvent extends RoomEvent {
  userId: string;
  sessionId: string;
  typing: boolean;
}

interface MessageEvent extends RoomEvent {
  messageId: string;
}

interface ActiveActivity extends ChatActivity {
  expiresAt: number;
}

const TYPING_IDLE_MS = 2_500;
const TYPING_REPEAT_MS = 1_500;
const ACTIVITY_STALE_MS = 9_000;
const RECORDING_HEARTBEAT_MS = 3_000;
/** Without any input for this long somebody is away, as in other chat apps. */
const AWAY_AFTER_MS = 10 * 60_000;
const ChatSocketContext = createContext<{ socket: Socket | null; activities: ActiveActivity[] }>({ socket: null, activities: [] });

/** Tells the server when this person stops and starts using Flow. */
function watchActivity(socket: Socket) {
  let lastInput = Date.now();
  let active = true;
  const report = (force = false) => {
    const now = Date.now() - lastInput < AWAY_AFTER_MS;
    if (now === active && !force) return;
    active = now;
    if (socket.connected) socket.emit('presence:set', { active });
  };
  const onInput = () => {
    lastInput = Date.now();
    if (!active) report();
  };
  const onConnect = () => report(true);
  const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'focus'] as const;
  events.forEach((e) => window.addEventListener(e, onInput, { passive: true }));
  socket.on('connect', onConnect);
  const timer = setInterval(() => report(), 30_000);
  return () => {
    events.forEach((e) => window.removeEventListener(e, onInput));
    socket.off('connect', onConnect);
    clearInterval(timer);
  };
}

/** Tells the server when this person joins and leaves a Jam, and again after a reconnect. */
function watchJam(socket: Socket) {
  const inJam = () => Boolean(jamStore.get()?.connected);
  let told = false;
  const report = () => {
    if (!socket.connected || inJam() === told) return;
    told = inJam();
    socket.emit('presence:jam', { inJam: told });
  };
  const onConnect = () => {
    told = false;
    report();
  };
  socket.on('connect', onConnect);
  const stop = jamStore.subscribe(report);
  return () => {
    stop();
    socket.off('connect', onConnect);
  };
}

const REMOVED = 'flow:channel-removed';
/** An admin deleted a channel. */
export function onChannelRemoved(handler: (channelId: string) => void) {
  const listener = (event: Event) => handler((event as CustomEvent<string>).detail);
  window.addEventListener(REMOVED, listener);
  return () => window.removeEventListener(REMOVED, listener);
}

/** Shared connection and activity feed for the chat sidebar and open conversation. */
export function ChatSocketProvider({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const chatOpen = pathname === '/chat' || pathname.startsWith('/chat/');
  const { session, user } = useAuth();
  // The chat inside a Jam works on every page.
  const inJam = useJamOpen();
  const { data: channels } = useMyChannels((chatOpen || inJam) && Boolean(user));
  const queryClient = useQueryClient();
  const [connectionState, setConnectionState] = useState<{ token: string; socket: Socket } | null>(null);
  const [activityMap, setActivityMap] = useState<Map<string, ActiveActivity>>(() => new Map());
  const token = session?.access_token;

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    let connection: Socket | null = null;
    let stopWatching = () => {};
    const onMessage = (message: MessageEvent) => {
      if (!message?.channelId || !message.messageId) return;
      void queryClient.invalidateQueries({ queryKey: chatKeys.messages(message.channelId) });
      if (message.parentId) void queryClient.invalidateQueries({ queryKey: chatKeys.thread(message.parentId) });
      void queryClient.invalidateQueries({ queryKey: chatKeys.channels() });
    };
    const onActivity = (event: ChatActivity) => {
      if (!event?.channelId || !event.sessionId || !event.userId || !['typing', 'audio', 'video'].includes(event.kind) || event.userId === user?.id) return;
      const key = `${event.channelId}:${event.parentId ?? '-'}:${event.sessionId}`;
      setActivityMap((current) => {
        const next = new Map(current);
        if (event.active) next.set(key, { ...event, expiresAt: Date.now() + ACTIVITY_STALE_MS });
        else next.delete(key);
        return next;
      });
    };
    const onLegacyTyping = (event: LegacyTypingEvent) => {
      if (typeof event?.typing === 'boolean') onActivity({ ...event, kind: 'typing', active: event.typing });
    };
    const onDisconnect = () => {
      setActivityMap(new Map());
      presenceStore.clear();
    };
    const url = (import.meta.env.VITE_SOCKET_URL as string | undefined)?.trim() || window.location.origin;
    // Loaded when needed, so the sign-in and public pages stay small.
    void import('socket.io-client').then(({ io }) => {
      if (cancelled) return;
      connection = io(url, {
        auth: { token },
        transports: ['websocket'],
        autoConnect: false,
        reconnectionDelay: 1_000,
        reconnectionDelayMax: 5_000,
      });
      connection.on('presence:state', (all: Record<string, unknown>) => presenceStore.replace(all ?? {}));
      connection.on('presence:update', (event: { userId?: string; state?: unknown }) => event?.userId && presenceStore.set(event.userId, event.state));
      connection.on('presence:jams', (all: unknown) => presenceStore.replaceJams(all));
      connection.on('presence:jam', (event: { userId?: string; inJam?: unknown }) => event?.userId && presenceStore.setJam(event.userId, event.inJam));
      const stops = [watchActivity(connection), watchJam(connection)];
      stopWatching = () => stops.forEach((stop) => stop());
      connection.on('chat:message', onMessage);
      connection.on('chat:channel:removed', async (event: { channelId?: unknown }) => {
        const channelId = event?.channelId;
        if (typeof channelId !== 'string') return;
        // Believed only when the list, read again, no longer has it.
        await queryClient.refetchQueries({ queryKey: chatKeys.channels() }).catch(() => {});
        const list = queryClient.getQueryData<{ id: string }[]>(chatKeys.channels());
        if (list && !list.some((channel) => channel.id === channelId)) window.dispatchEvent(new CustomEvent(REMOVED, { detail: channelId }));
      });
      connection.on('chat:activity', onActivity);
      connection.on('chat:typing', onLegacyTyping);
      connection.on('disconnect', onDisconnect);
      setConnectionState({ token, socket: connection });
      connection.connect();
    });
    return () => {
      cancelled = true;
      stopWatching();
      connection?.off('chat:message', onMessage);
      connection?.off('chat:activity', onActivity);
      connection?.off('chat:typing', onLegacyTyping);
      connection?.off('disconnect', onDisconnect);
      connection?.disconnect();
      setActivityMap(new Map());
      // Who is online is kept until the next connection says otherwise: a new token is not a departure.
    };
  }, [token, queryClient, user?.id]);

  useEffect(() => {
    if (!token) presenceStore.clear();
  }, [token]);

  const socket = connectionState && connectionState.token === token ? connectionState.socket : null;
  const channelIds = (channels ?? []).map((channel) => channel.id).sort().join(',');

  useEffect(() => {
    if (!socket || !channelIds || (!chatOpen && !inJam)) return;
    const ids = channelIds.split(',');
    const join = () => ids.forEach((channelId) => socket.emit('chat:join', { channelId, parentId: null }));
    socket.on('connect', join);
    if (socket.connected) join();
    return () => {
      socket.off('connect', join);
      ids.forEach((channelId) => socket.emit('chat:leave', { channelId, parentId: null }));
    };
  }, [socket, channelIds, chatOpen, inJam]);

  useEffect(() => {
    const timer = setInterval(() => setActivityMap((current) => {
      if (![...current.values()].some((entry) => entry.expiresAt <= Date.now())) return current;
      return new Map([...current].filter(([, entry]) => entry.expiresAt > Date.now()));
    }), 1_000);
    return () => clearInterval(timer);
  }, []);

  return createElement(ChatSocketContext.Provider, {
    value: { socket, activities: chatOpen ? [...activityMap.values()] : [] },
  }, children);
}

export function useChatSocket() {
  return useContext(ChatSocketContext).socket;
}

export function useChatActivities() {
  return useContext(ChatSocketContext).activities;
}

/** Channel rooms are watched by the provider; a thread joins its own room while open. */
export function useTypingRoom(socket: Socket | null, channelId: string, parentId: string | null, myUserId?: string, enabled = true) {
  const [activities, setActivities] = useState<Map<string, ActiveActivity>>(() => new Map());
  const joined = useRef(false);
  const typingActive = useRef(false);
  const lastSent = useRef(0);
  const idleTimer = useRef<ReturnType<typeof setTimeout>>();
  const recordingTimer = useRef<ReturnType<typeof setInterval>>();
  const recordingKind = useRef<'audio' | 'video' | null>(null);
  const socketRef = useRef(socket);
  socketRef.current = socket;

  const emitActivity = useCallback((kind: ActivityKind, active: boolean) => {
    const connection = socketRef.current;
    if (connection?.connected && joined.current) {
      connection.emit('chat:activity', { channelId, parentId, kind, active });
      if (kind === 'typing') connection.emit('chat:typing', { channelId, parentId, typing: active });
    }
  }, [channelId, parentId]);

  const stopTyping = useCallback(() => {
    clearTimeout(idleTimer.current);
    if (typingActive.current) emitActivity('typing', false);
    typingActive.current = false;
    lastSent.current = 0;
  }, [emitActivity]);

  const notifyTyping = useCallback((active: boolean) => {
    if (!active) return stopTyping();
    if (!socketRef.current?.connected || !joined.current || document.visibilityState === 'hidden' || recordingKind.current) return;
    const now = Date.now();
    if (now - lastSent.current >= TYPING_REPEAT_MS) {
      emitActivity('typing', true);
      typingActive.current = true;
      lastSent.current = now;
    }
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(stopTyping, TYPING_IDLE_MS);
  }, [emitActivity, stopTyping]);

  const notifyRecording = useCallback((kind: 'audio' | 'video' | null) => {
    stopTyping();
    clearInterval(recordingTimer.current);
    if (recordingKind.current) emitActivity(recordingKind.current, false);
    recordingKind.current = kind;
    if (kind) {
      emitActivity(kind, true);
      recordingTimer.current = setInterval(() => emitActivity(kind, true), RECORDING_HEARTBEAT_MS);
    }
  }, [emitActivity, stopTyping]);

  useEffect(() => {
    if (!socket || !enabled) return;
    const room = { channelId, parentId };
    let active = true;
    setActivities(new Map());
    const join = () => {
      if (!parentId) {
        joined.current = true;
        return;
      }
      socket.emit('chat:join', room, (result: { ok?: boolean }) => {
        if (active) joined.current = Boolean(result?.ok);
      });
    };
    const onDisconnect = () => {
      joined.current = false;
      typingActive.current = false;
      setActivities(new Map());
    };
    const onActivity = (event: ChatActivity) => {
      if (event.channelId !== channelId || (event.parentId ?? null) !== parentId || event.userId === myUserId) return;
      setActivities((current) => {
        const next = new Map(current);
        if (event.active) next.set(event.sessionId, { ...event, expiresAt: Date.now() + ACTIVITY_STALE_MS });
        else next.delete(event.sessionId);
        return next;
      });
    };
    const onLegacyTyping = (event: LegacyTypingEvent) => {
      if (typeof event?.typing === 'boolean') onActivity({ ...event, kind: 'typing', active: event.typing });
    };
    socket.on('connect', join);
    socket.on('disconnect', onDisconnect);
    socket.on('chat:activity', onActivity);
    socket.on('chat:typing', onLegacyTyping);
    if (socket.connected) join();
    const timer = setInterval(() => setActivities((current) => {
      if (![...current.values()].some((entry) => entry.expiresAt <= Date.now())) return current;
      return new Map([...current].filter(([, entry]) => entry.expiresAt > Date.now()));
    }), 1_000);
    return () => {
      active = false;
      stopTyping();
      notifyRecording(null);
      joined.current = false;
      clearInterval(timer);
      if (parentId) socket.emit('chat:leave', room);
      socket.off('connect', join);
      socket.off('disconnect', onDisconnect);
      socket.off('chat:activity', onActivity);
      socket.off('chat:typing', onLegacyTyping);
    };
  }, [socket, channelId, parentId, myUserId, enabled, stopTyping, notifyRecording]);

  return { activities: [...activities.values()], notifyTyping, notifyRecording, stopTyping };
}
