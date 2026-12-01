import assert from 'node:assert/strict';
import test from 'node:test';
import { createHuddleService } from './chat-huddle.js';

const channelId = '29a570c0-1bce-4b5c-8742-94dbfa758425';

function response() {
  return {
    code: 200,
    status(code) { this.code = code; return this; },
    set() { return this; },
    json(body) { this.body = body; return this; },
  };
}

function request(token = 'valid', body) {
  return { params: { channelId }, body, get(name) { return name === 'authorization' ? `Bearer ${token}` : undefined; } };
}

function service({ member = true, archived = false, authenticated = true, room = null, participants = [] } = {}) {
  const created = [];
  const announcements = [];
  const actor = {
    userId: '12dc7bbd-8148-4f42-b2c6-71822eb0670b',
    name: 'Flow Member',
    db: {
      from(table) {
        return {
          select() { return this; },
          eq() { return this; },
          async maybeSingle() {
            return { data: table === 'channel_members' ? (member ? { channel_id: channelId } : null) : { id: channelId, archived_at: archived ? new Date().toISOString() : null }, error: null };
          },
        };
      },
    },
  };
  const huddle = createHuddleService({
    url: 'wss://example.livekit.cloud',
    apiKey: 'test-key',
    apiSecret: 'test-secret',
    chatAccess: { authenticate: async () => authenticated ? actor : null },
    roomService: {
      async listRooms() { return room ? [room] : []; },
      async createRoom(options) { created.push(options); return options; },
      async listParticipants() { return participants; },
    },
    notificationDb: {
      async rpc(name, args) { announcements.push({ name, args }); return { data: true, error: null }; },
    },
  });
  return { huddle, created, announcements };
}

test('rejects missing or invalid user credentials', async () => {
  const { huddle } = service({ authenticated: false });
  const res = response();
  await huddle.join(request('invalid'), res);
  assert.equal(res.code, 401);
});

test('rejects nonmembers and archived conversations', async () => {
  const nonmember = response();
  await service({ member: false }).huddle.join(request(), nonmember);
  assert.equal(nonmember.code, 403);
  const archived = response();
  await service({ archived: true }).huddle.join(request(), archived);
  assert.equal(archived.code, 404);
});

test('creates an eight-person room and issues a token scoped to that room', async () => {
  const { huddle, created } = service();
  const res = response();
  await huddle.join(request(), res);
  assert.equal(res.code, 200);
  assert.equal(created.length, 1);
  assert.equal(created[0].name, `flow-${channelId}`);
  assert.equal(created[0].maxParticipants, 8);
  assert.equal(res.body.url, 'wss://example.livekit.cloud');
  const claims = JSON.parse(Buffer.from(res.body.token.split('.')[1], 'base64url').toString('utf8'));
  assert.equal(claims.sub, '12dc7bbd-8148-4f42-b2c6-71822eb0670b');
  assert.equal(claims.video.room, `flow-${channelId}`);
  assert.equal(claims.video.roomJoin, true);
});

test('reports active participant count only to members', async () => {
  const { huddle } = service({ room: { sid: 'RM_live', numParticipants: 3 } });
  const res = response();
  await huddle.status(request(), res);
  assert.deepEqual(res.body, { active: true, participants: 3, roomSid: 'RM_live', maxParticipants: 8 });
});

test('an invitation only joins the same active room', async () => {
  const { huddle } = service({ room: { sid: 'RM_live', numParticipants: 1 } });
  const expired = response();
  await huddle.join(request('valid', { expectedRoomSid: 'RM_old' }), expired);
  assert.equal(expired.code, 410);
  const live = response();
  await huddle.join(request('valid', { expectedRoomSid: 'RM_live' }), live);
  assert.equal(live.code, 200);
});

test('invites only after the authenticated starter is connected', async () => {
  const { huddle, announcements } = service({
    room: { sid: 'RM_live', numParticipants: 1 },
    participants: [{ identity: '12dc7bbd-8148-4f42-b2c6-71822eb0670b' }],
  });
  const res = response();
  await huddle.announce(request(), res);
  assert.deepEqual(res.body, { announced: true, roomSid: 'RM_live' });
  assert.equal(announcements.length, 1);
  assert.equal(announcements[0].name, 'announce_chat_huddle');
  const outsider = service({ room: { sid: 'RM_live', numParticipants: 1 }, participants: [] });
  const denied = response();
  await outsider.huddle.announce(request(), denied);
  assert.equal(denied.code, 409);
  assert.equal(outsider.announcements.length, 0);
});
