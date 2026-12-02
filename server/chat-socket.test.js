import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import { attachChatSocket } from './chat-socket.js';

const channelId = '11111111-1111-4111-8111-111111111111';
const otherChannelId = '22222222-2222-4222-8222-222222222222';
const messageId = '33333333-3333-4333-8333-333333333333';
const threadId = '44444444-4444-4444-8444-444444444444';
const driveId = '55555555-5555-4555-8555-555555555555';
const pollId = '66666666-6666-4666-8666-666666666666';

function acknowledge(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

test('Socket.IO authenticates and routes typing, recording, and saved-message signals', async (t) => {
  const server = createServer((_request, response) => {
    response.writeHead(404).end();
  });
  const gateway = attachChatSocket(server, {
    authenticate: async (token) => token === 'bad-token' ? null : {
      userId: token,
      expiresAt: Date.now() + 60_000,
    },
    authorize: async (actor, requestedChannel) => ({
      canRead: requestedChannel === otherChannelId || actor.userId !== 'charlie',
      canPost: true,
    }),
    verifyMessage: async (actor, requestedChannel, parentId, requestedMessage) =>
      actor.userId === 'alice' && requestedChannel === channelId && parentId === null && requestedMessage === messageId,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;
  const sockets = [];
  const client = async (token) => {
    const socket = connect(url, { transports: ['websocket'], auth: { token }, reconnection: false });
    sockets.push(socket);
    await once(socket, 'connect');
    return socket;
  };
  t.after(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await new Promise((resolve) => gateway.close(resolve));
  });

  const rejected = connect(url, { transports: ['websocket'], auth: { token: 'bad-token' }, reconnection: false });
  sockets.push(rejected);
  const [error] = await once(rejected, 'connect_error');
  assert.match(error.message, /Unauthorized/);

  const alice = await client('alice');
  const bob = await client('bob');
  const charlie = await client('charlie');
  const dave = await client('dave');
  assert.deepEqual(await acknowledge(alice, 'chat:join', { channelId, parentId: null }), { ok: true, canPost: true });
  assert.deepEqual(await acknowledge(bob, 'chat:join', { channelId, parentId: null }), { ok: true, canPost: true });
  assert.equal((await acknowledge(charlie, 'chat:join', { channelId, parentId: null })).ok, false);
  assert.equal((await acknowledge(charlie, 'chat:join', { channelId: otherChannelId, parentId: null })).ok, true);

  const outsideEvents = [];
  charlie.on('chat:activity', (event) => outsideEvents.push(event));
  charlie.on('chat:message', (event) => outsideEvents.push(event));
  const typing = once(bob, 'chat:activity');
  alice.emit('chat:activity', { channelId, parentId: null, kind: 'typing', active: true });
  const [typingEvent] = await typing;
  assert.equal(typingEvent.userId, 'alice');
  assert.equal(typingEvent.kind, 'typing');
  assert.equal(typingEvent.active, true);

  const message = once(bob, 'chat:message');
  alice.emit('chat:message:sent', { channelId, parentId: null, messageId });
  const [messageEvent] = await message;
  assert.equal(messageEvent.messageId, messageId);
  assert.deepEqual(outsideEvents, []);

  assert.equal((await acknowledge(alice, 'chat:join', { channelId: otherChannelId, parentId: null })).ok, true);
  const recording = once(charlie, 'chat:activity');
  alice.emit('chat:activity', { channelId: otherChannelId, parentId: null, kind: 'video', active: true });
  const [recordingEvent] = await recording;
  assert.equal(recordingEvent.kind, 'video');
  assert.equal(recordingEvent.channelId, otherChannelId);

  assert.equal((await acknowledge(alice, 'chat:join', { channelId, parentId: threadId })).ok, true);
  assert.equal((await acknowledge(dave, 'chat:join', { channelId, parentId: threadId })).ok, true);
  const threadTyping = once(dave, 'chat:activity');
  const channelThreadTyping = once(bob, 'chat:activity');
  alice.emit('chat:activity', { channelId, parentId: threadId, kind: 'audio', active: true });
  const [threadEvent] = await threadTyping;
  const [sidebarEvent] = await channelThreadTyping;
  assert.equal(threadEvent.parentId, threadId);
  assert.equal(threadEvent.userId, 'alice');
  assert.equal(sidebarEvent.kind, 'audio');
  assert.equal(sidebarEvent.parentId, threadId);

  const stopped = once(bob, 'chat:activity');
  alice.disconnect();
  const [stopEvent] = await stopped;
  assert.equal(stopEvent.active, false);
  assert.equal(stopEvent.sessionId, typingEvent.sessionId);
});

test('a deleted channel is announced to those who have it open, once it is really gone', async (t) => {
  const server = createServer();
  let exists = true;
  const gateway = attachChatSocket(server, {
    authenticate: async (token) => ({ userId: token, expiresAt: Date.now() + 60_000 }),
    authorize: async () => ({ canRead: exists, canPost: exists }),
    verifyMessage: async () => false,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  const sockets = [];
  const client = async (token) => {
    const socket = connect(url, { transports: ['websocket'], auth: { token }, reconnection: false });
    sockets.push(socket);
    await once(socket, 'connect');
    return socket;
  };
  t.after(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await new Promise((resolve) => gateway.close(resolve));
  });
  const admin = await client('admin');
  const member = await client('member');
  await acknowledge(admin, 'chat:join', { channelId, parentId: null });
  await acknowledge(member, 'chat:join', { channelId, parentId: null });
  const told = [];
  member.on('chat:channel:removed', (event) => told.push(event));

  // Still there: nobody is told anything.
  admin.emit('chat:channel:removed', { channelId });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(told, []);

  exists = false;
  const removed = once(member, 'chat:channel:removed');
  admin.emit('chat:channel:removed', { channelId });
  assert.deepEqual((await removed)[0], { channelId });
});

test('Drive note and poll signals stay inside authorized rooms', async (t) => {
  const server = createServer((_request, response) => response.writeHead(404).end());
  const gateway = attachChatSocket(server, {
    authenticate: async (userId) => ({
      userId, expiresAt: Date.now() + 60_000,
      db: { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: pollId }, error: null }) }) }) }) }) },
    }),
    authorize: async () => ({ canRead: true, canPost: true }),
    authorizeDrive: async (actor) => actor.userId !== 'outsider',
    verifyMessage: async () => true,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  const sockets = [];
  const client = async (userId) => {
    const socket = connect(url, { transports: ['websocket'], auth: { token: userId }, reconnection: false });
    sockets.push(socket);
    await once(socket, 'connect');
    return socket;
  };
  t.after(async () => { sockets.forEach((socket) => socket.disconnect()); await new Promise((resolve) => gateway.close(resolve)); });
  const alice = await client('alice');
  const bob = await client('bob');
  const outsider = await client('outsider');
  assert.equal((await acknowledge(alice, 'drive:join', { driveId })).ok, true);
  assert.equal((await acknowledge(bob, 'drive:join', { driveId })).ok, true);
  assert.equal((await acknowledge(outsider, 'drive:join', { driveId })).ok, false);
  const unauthorized = [];
  outsider.on('drive:notes:changed', (event) => unauthorized.push(event));
  const note = once(bob, 'drive:notes:changed');
  alice.emit('drive:notes:changed', { driveId });
  assert.deepEqual((await note)[0], { driveId });
  assert.deepEqual(unauthorized, []);

  assert.equal((await acknowledge(alice, 'chat:join', { channelId })).ok, true);
  assert.equal((await acknowledge(bob, 'chat:join', { channelId })).ok, true);
  const poll = once(bob, 'chat:poll:changed');
  alice.emit('chat:poll:changed', { channelId, pollId });
  assert.deepEqual((await poll)[0], { channelId, pollId });
});
