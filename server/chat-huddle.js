import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';

const MAX_PARTICIPANTS = 8;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createHuddleService({ url, apiKey, apiSecret, chatAccess, roomService } = {}) {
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
      return res.json({ active: Boolean(room?.numParticipants), participants: room?.numParticipants ?? 0, maxParticipants: MAX_PARTICIPANTS });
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

  return { status, join };
}
