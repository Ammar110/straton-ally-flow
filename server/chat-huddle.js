import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';

const MAX_PARTICIPANTS = 8;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createHuddleService({ url, apiKey, apiSecret, chatAccess, roomService, notificationDb } = {}) {
  const enabled = Boolean(url && apiKey && apiSecret && chatAccess);
  const rooms = enabled
    ? roomService ?? new RoomServiceClient(url.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:'), apiKey, apiSecret)
    : null;

  async function authorize(req) {
    if (!enabled) return { status: 503, error: 'Huddles are not configured on this server' };
    const bearer = /^Bearer (.+)$/i.exec(req.get('authorization') ?? '')?.[1];
    const actor = bearer ? await chatAccess.authenticate(bearer) : null;
    if (!actor) return { status: 401, error: 'Sign in to join a huddle' };
    const channelId = req.params.channelId ?? req.body?.channelId;
    if (typeof channelId !== 'string' || !UUID.test(channelId)) return { status: 400, error: 'Invalid conversation' };
    const { data: membership, error: memberError } = await actor.db.from('channel_members')
      .select('channel_id').eq('channel_id', channelId).eq('user_id', actor.userId).maybeSingle();
    if (memberError) throw memberError;
    if (!membership) return { status: 403, error: 'Join this conversation before starting a huddle' };
    const { data: channel, error: channelError } = await actor.db.from('channels')
      .select('id, archived_at').eq('id', channelId).maybeSingle();
    if (channelError) throw channelError;
    if (!channel || channel.archived_at) return { status: 404, error: 'Conversation unavailable' };
    return { actor, channelId, roomName: `flow-${channelId}` };
  }

  async function status(req, res) {
    try {
      const access = await authorize(req);
      if (access.status) return res.status(access.status).json({ error: access.error });
      const [room] = await rooms.listRooms([access.roomName]);
      return res.json({ active: Boolean(room?.numParticipants), participants: room?.numParticipants ?? 0, roomSid: room?.numParticipants ? room.sid : null, maxParticipants: MAX_PARTICIPANTS });
    } catch (error) {
      console.error('Huddle status failed:', error);
      return res.status(502).json({ error: 'Could not load huddle status' });
    }
  }

  async function join(req, res) {
    try {
      const access = await authorize(req);
      if (access.status) return res.status(access.status).json({ error: access.error });
      const [existing] = await rooms.listRooms([access.roomName]);
      const expectedRoomSid = req.body?.expectedRoomSid;
      if (expectedRoomSid !== undefined && (typeof expectedRoomSid !== 'string' || expectedRoomSid.length > 128)) {
        return res.status(400).json({ error: 'Invalid huddle invitation' });
      }
      if (expectedRoomSid && (!existing?.numParticipants || existing.sid !== expectedRoomSid)) {
        return res.status(410).json({ error: 'This huddle has ended' });
      }
      if (!existing) {
        try {
          await rooms.createRoom({ name: access.roomName, maxParticipants: MAX_PARTICIPANTS, emptyTimeout: 60, departureTimeout: 30 });
        } catch (error) {
          // A second participant may have created the room after our lookup.
          const [created] = await rooms.listRooms([access.roomName]);
          if (!created) throw error;
        }
      }
      const token = new AccessToken(apiKey, apiSecret, {
        identity: access.actor.userId,
        name: access.actor.name || 'Flow member',
        ttl: '1h',
      });
      token.addGrant({ roomJoin: true, room: access.roomName, canPublish: true, canSubscribe: true, canPublishData: false });
      return res.set('Cache-Control', 'no-store').json({ url, token: await token.toJwt(), maxParticipants: MAX_PARTICIPANTS });
    } catch (error) {
      console.error('Huddle join failed:', error);
      return res.status(502).json({ error: 'Could not join the huddle' });
    }
  }

  async function announce(req, res) {
    try {
      const access = await authorize(req);
      if (access.status) return res.status(access.status).json({ error: access.error });
      if (!notificationDb) return res.status(503).json({ error: 'Huddle invitations are not configured on this server' });
      const [room] = await rooms.listRooms([access.roomName]);
      if (!room?.sid || !room.numParticipants) return res.status(409).json({ error: 'Connect to the huddle before inviting people' });
      const participants = await rooms.listParticipants(access.roomName);
      if (!participants.some((participant) => participant.identity === access.actor.userId)) {
        return res.status(409).json({ error: 'Connect to the huddle before inviting people' });
      }
      const { data, error } = await notificationDb.rpc('announce_chat_huddle', {
        _channel_id: access.channelId,
        _room_sid: room.sid,
        _actor_id: access.actor.userId,
        _actor_name: access.actor.name || 'A teammate',
      });
      if (error) throw error;
      return res.json({ announced: Boolean(data), roomSid: room.sid });
    } catch (error) {
      console.error('Huddle invitations failed:', error);
      return res.status(502).json({ error: 'Could not send huddle invitations' });
    }
  }

  return { status, join, announce };
}
