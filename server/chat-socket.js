import { Server } from 'socket.io';
import { createPresence } from './chat-presence.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPING_TIMEOUT_MS = 5_000;
const RECORDING_TIMEOUT_MS = 8_000;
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
export function attachChatSocket(httpServer, { authenticate, authorize, authorizeDrive, verifyMessage, allowedOrigins = [], presenceOptions }) {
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

  const presence = createPresence((event, data) => io.emit(event, data), presenceOptions);

  io.on('connection', (socket) => {
    const actor = socket.data.actor;
    const rooms = new Map();
    const driveRooms = new Map();
    const roomVersions = new Map();
    const activityTimers = new Map();
    let lastMessageSignalAt = 0;
    let lastDriveSignalAt = 0;
    let lastPollSignalAt = 0;
    const expiryTimer = setTimeout(() => socket.disconnect(true), Math.max(0, actor.expiresAt - Date.now()));

    // Before anything else is awaited: whoever is told must be told about this one too.
    const here = presence.connect(actor.userId, socket.id);
    socket.emit('presence:state', presence.snapshot());
    socket.emit('presence:jams', presence.inJam());
    socket.on('presence:set', (payload) => {
      if (typeof payload?.active === 'boolean') here.set(payload.active);
    });
    socket.on('presence:jam', (payload) => {
      if (typeof payload?.inJam === 'boolean') here.setJam(payload.inJam);
    });

    const publishActivity = (room, kind, active) => {
      const event = {
        channelId: room.channelId, parentId: room.parentId,
        userId: actor.userId, sessionId: socket.id, kind, active,
      };
      socket.to(room.parentId ? [room.key, chatRoom(room.channelId)] : room.key).emit('chat:activity', event);
    };

    const stopActivity = (room) => {
      const current = activityTimers.get(room.key);
      if (!current) return;
      clearTimeout(current.timer);
      activityTimers.delete(room.key);
      publishActivity(room, current.kind, false);
    };

    const leaveRoom = (room) => {
      stopActivity(room);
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

    socket.on('chat:activity', async (payload) => {
      const room = parseRoom(payload);
      if (!room || typeof payload.active !== 'boolean' || !['typing', 'audio', 'video'].includes(payload.kind)) return;
      const joined = rooms.get(room.key);
      if (!joined) return;
      if (!payload.active) return stopActivity(room);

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
      const current = activityTimers.get(room.key);
      if (current && current.kind !== payload.kind) stopActivity(room);
      else if (current) clearTimeout(current.timer);
      publishActivity(room, payload.kind, true);
      const duration = payload.kind === 'typing' ? TYPING_TIMEOUT_MS : RECORDING_TIMEOUT_MS;
      activityTimers.set(room.key, { kind: payload.kind, timer: setTimeout(() => stopActivity(room), duration) });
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

    // An admin deleted a channel: those who have it open are told, and the server checks it is really gone.
    socket.on('chat:channel:removed', async (payload) => {
      const room = parseRoom({ channelId: payload?.channelId, parentId: null });
      if (!room || !rooms.has(room.key)) return;
      if (Date.now() - lastMessageSignalAt < 200) return;
      lastMessageSignalAt = Date.now();
      try {
        const access = await authorize(actor, room.channelId, null);
        if (access?.canRead) return;
      } catch {
        return;
      }
      socket.to(room.key).emit('chat:channel:removed', { channelId: room.channelId });
      leaveRoom(room);
    });

    socket.on('drive:join', async (payload, acknowledge) => {
      const driveId = payload?.driveId;
      if (!UUID.test(driveId ?? '') || !authorizeDrive) return acknowledge?.({ ok: false });
      try {
        if (!await authorizeDrive(actor, driveId) || !socket.connected) return acknowledge?.({ ok: false });
        const key = `drive:notes:${driveId}`;
        await socket.join(key);
        driveRooms.set(driveId, { key, checkedAt: Date.now() });
        acknowledge?.({ ok: true });
      } catch { acknowledge?.({ ok: false }); }
    });
    socket.on('drive:leave', (payload) => {
      const driveId = payload?.driveId;
      const room = driveRooms.get(driveId);
      if (room) { socket.leave(room.key); driveRooms.delete(driveId); }
    });
    socket.on('drive:notes:changed', async (payload) => {
      const driveId = payload?.driveId;
      const room = driveRooms.get(driveId);
      if (!room || !authorizeDrive || Date.now() - lastDriveSignalAt < 250) return;
      lastDriveSignalAt = Date.now();
      try {
        if (!await authorizeDrive(actor, driveId) || !socket.connected || driveRooms.get(driveId) !== room) {
          socket.leave(room.key); driveRooms.delete(driveId); return;
        }
        room.checkedAt = Date.now();
        socket.to(room.key).emit('drive:notes:changed', { driveId });
      } catch { socket.leave(room.key); driveRooms.delete(driveId); }
    });

    socket.on('chat:poll:changed', async (payload) => {
      const channelId = payload?.channelId;
      const pollId = payload?.pollId;
      if (!UUID.test(channelId ?? '') || !UUID.test(pollId ?? '') || !rooms.has(chatRoom(channelId)) || Date.now() - lastPollSignalAt < 250) return;
      lastPollSignalAt = Date.now();
      try {
        const access = await authorize(actor, channelId, null);
        if (!access?.canRead || !socket.connected) return;
        const { data, error } = await actor.db.from('chat_polls').select('id').eq('id', pollId).eq('channel_id', channelId).maybeSingle();
        if (!error && data) socket.to(chatRoom(channelId)).emit('chat:poll:changed', { channelId, pollId });
      } catch { /* A failed signal never changes stored votes. */ }
    });

    const recheckTimer = setInterval(async () => {
      for (const room of rooms.values()) {
        try {
          const access = await authorize(actor, room.channelId, room.parentId);
          if (!access?.canRead) leaveRoom(room);
          else {
            room.canPost = Boolean(access.canPost);
            room.checkedAt = Date.now();
            if (!room.canPost) stopActivity(room);
          }
        } catch {
          leaveRoom(room);
        }
      }
      if (authorizeDrive) for (const [driveId, room] of driveRooms) {
        try {
          if (!await authorizeDrive(actor, driveId)) { socket.leave(room.key); driveRooms.delete(driveId); }
          else room.checkedAt = Date.now();
        } catch { socket.leave(room.key); driveRooms.delete(driveId); }
      }
    }, ACCESS_RECHECK_MS);

    socket.on('disconnecting', () => {
      clearTimeout(expiryTimer);
      clearInterval(recheckTimer);
      for (const room of rooms.values()) stopActivity(room);
      rooms.clear();
      driveRooms.clear();
      roomVersions.clear();
      here.end();
    });
  });

  return io;
}
