import { Server } from 'socket.io';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPING_TIMEOUT_MS = 5_000;
const ACCESS_RECHECK_MS = 30_000;

export function chatRoom(channelId, parentId = null) {
  return parentId ? `chat:thread:${channelId}:${parentId}` : `chat:channel:${channelId}`;
}

function parseRoom(payload) {
  if (!payload || typeof payload !== 'object' || !UUID.test(payload.channelId)) return null;
  const parentId = payload.parentId ?? null;
  if (parentId !== null && (typeof parentId !== 'string' || !UUID.test(parentId))) return null;
  return { channelId: payload.channelId, parentId, key: chatRoom(payload.channelId, parentId) };
}

function originIsAllowed(origin, request, allowedOrigins) {
  if (!origin) return true; // native clients still need a valid Supabase token
  try {
    const parsed = new URL(origin);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    return parsed.host === request.headers.host || allowedOrigins.has(parsed.origin);
  } catch {
    return false;
  }
}

/** Attach ephemeral chat events to the existing HTTP server. Stored messages remain in Supabase. */
export function attachChatSocket(httpServer, { authenticate, authorize, verifyMessage, allowedOrigins = [] }) {
  const origins = new Set(allowedOrigins.map((value) => new URL(value).origin));
  const io = new Server(httpServer, {
    path: '/socket.io',
    cors: { origin: true },
    allowRequest: (request, callback) => callback(null, originIsAllowed(request.headers.origin, request, origins)),
  });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string' || token.length > 10_000) return next(new Error('Unauthorized'));
    try {
      const actor = await authenticate(token);
      if (!actor?.userId || !actor.expiresAt || actor.expiresAt <= Date.now()) return next(new Error('Unauthorized'));
      socket.data.actor = actor;
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const actor = socket.data.actor;
    const rooms = new Map();
    const roomVersions = new Map();
    const typingTimers = new Map();
    let lastMessageSignalAt = 0;
    const expiryTimer = setTimeout(() => socket.disconnect(true), Math.max(0, actor.expiresAt - Date.now()));

    const stopTyping = (room) => {
      const timer = typingTimers.get(room.key);
      if (!timer) return;
      clearTimeout(timer);
      typingTimers.delete(room.key);
      socket.to(room.key).emit('chat:typing', {
        channelId: room.channelId, parentId: room.parentId,
        userId: actor.userId, sessionId: socket.id, typing: false,
      });
    };

    const leaveRoom = (room) => {
      stopTyping(room);
      rooms.delete(room.key);
      socket.leave(room.key);
    };

    socket.on('chat:join', async (payload, acknowledge) => {
      const room = parseRoom(payload);
      if (!room) return acknowledge?.({ ok: false, error: 'Invalid conversation' });
      const version = (roomVersions.get(room.key) ?? 0) + 1;
      roomVersions.set(room.key, version);
      try {
        const access = await authorize(actor, room.channelId, room.parentId);
        if (!socket.connected || roomVersions.get(room.key) !== version) return acknowledge?.({ ok: false, error: 'Conversation changed' });
        if (!access?.canRead) return acknowledge?.({ ok: false, error: 'Conversation unavailable' });
        rooms.set(room.key, { ...room, canPost: Boolean(access.canPost), checkedAt: Date.now() });
        await socket.join(room.key);
        acknowledge?.({ ok: true, canPost: Boolean(access.canPost) });
      } catch {
        acknowledge?.({ ok: false, error: 'Could not join conversation' });
      }
    });

    socket.on('chat:leave', (payload) => {
      const room = parseRoom(payload);
      if (room) roomVersions.set(room.key, (roomVersions.get(room.key) ?? 0) + 1);
      if (room && rooms.has(room.key)) leaveRoom(room);
    });

    socket.on('chat:typing', async (payload) => {
      const room = parseRoom(payload);
      if (!room || typeof payload.typing !== 'boolean') return;
      const joined = rooms.get(room.key);
      if (!joined) return;
      if (!payload.typing) return stopTyping(room);

      // Permissions can change while a socket stays open. Recheck before relaying.
      if (Date.now() - joined.checkedAt > ACCESS_RECHECK_MS) {
        try {
          const access = await authorize(actor, room.channelId, room.parentId);
          if (!socket.connected || rooms.get(room.key) !== joined) return;
          if (!access?.canRead) return leaveRoom(room);
          joined.canPost = Boolean(access.canPost);
          joined.checkedAt = Date.now();
        } catch {
          return leaveRoom(room);
        }
      }
      if (!joined.canPost) return;
      socket.to(room.key).volatile.emit('chat:typing', {
        channelId: room.channelId, parentId: room.parentId,
        userId: actor.userId, sessionId: socket.id, typing: true,
      });
      clearTimeout(typingTimers.get(room.key));
      typingTimers.set(room.key, setTimeout(() => stopTyping(room), TYPING_TIMEOUT_MS));
    });

    socket.on('chat:message:sent', async (payload) => {
      const room = parseRoom(payload);
      if (!room || !UUID.test(payload.messageId) || !rooms.has(room.key)) return;
      if (Date.now() - lastMessageSignalAt < 200) return;
      lastMessageSignalAt = Date.now();
      try {
        if (!await verifyMessage(actor, room.channelId, room.parentId, payload.messageId) || !rooms.has(room.key)) return;
        socket.to(room.key).emit('chat:message', {
          channelId: room.channelId, parentId: room.parentId, messageId: payload.messageId,
        });
      } catch {
        // Supabase Realtime remains the delivery path when the socket signal fails.
      }
    });

    const recheckTimer = setInterval(async () => {
      for (const room of rooms.values()) {
        try {
          const access = await authorize(actor, room.channelId, room.parentId);
          if (!access?.canRead) leaveRoom(room);
          else {
            room.canPost = Boolean(access.canPost);
            room.checkedAt = Date.now();
            if (!room.canPost) stopTyping(room);
          }
        } catch {
          leaveRoom(room);
        }
      }
    }, ACCESS_RECHECK_MS);

    socket.on('disconnecting', () => {
      clearTimeout(expiryTimer);
      clearInterval(recheckTimer);
      for (const room of rooms.values()) stopTyping(room);
      rooms.clear();
      roomVersions.clear();
    });
  });

  return io;
}
