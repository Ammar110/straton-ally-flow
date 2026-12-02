import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { io as connect } from 'socket.io-client';
import { createPresence } from './chat-presence.js';
import { attachChatSocket } from './chat-socket.js';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('presence combines a person\'s connections and survives a reconnect', async () => {
  const sent = [];
  const presence = createPresence((event, data) => sent.push([data.userId, data.state]), { offlineAfterMs: 30 });
  const laptop = presence.connect('ann', '1');
  const phone = presence.connect('ann', '2');
  assert.deepEqual(sent, [['ann', 'active']]);
  laptop.set(false);
  assert.deepEqual(presence.snapshot(), { ann: 'active' }); // the phone still is
  phone.set(false);
  assert.deepEqual(presence.snapshot(), { ann: 'away' });
  laptop.set(true);
  laptop.end();
  assert.deepEqual(sent, [['ann', 'active'], ['ann', 'away'], ['ann', 'active'], ['ann', 'away']]);
  phone.end();
  await wait(10);
  presence.connect('ann', '3').end(); // a reload
  await wait(15);
  assert.deepEqual(presence.snapshot(), { ann: 'active' });
  await wait(40);
  assert.deepEqual(presence.snapshot(), {});
  assert.deepEqual(sent.at(-1), ['ann', 'offline']);
  laptop.set(true); // an old connection changes nothing
  assert.deepEqual(presence.snapshot(), {});
});

test('Jam presence combines connections and survives a reconnect', async () => {
  const sent = [];
  const presence = createPresence((event, data) => sent.push([event, data]), { offlineAfterMs: 30 });
  const laptop = presence.connect('ann', '1');
  const phone = presence.connect('ann', '2');

  laptop.setJam(true);
  phone.setJam(true);
  laptop.setJam(false);
  assert.deepEqual(presence.inJam(), ['ann']);
  assert.deepEqual(sent.filter(([event]) => event === 'presence:jam'), [
    ['presence:jam', { userId: 'ann', inJam: true }],
  ]);

  phone.end();
  await wait(10);
  const reconnected = presence.connect('ann', '3');
  reconnected.setJam(true);
  await wait(30);
  assert.deepEqual(presence.inJam(), ['ann']);

  reconnected.setJam(false);
  assert.deepEqual(presence.inJam(), []);
  assert.deepEqual(sent.filter(([event]) => event === 'presence:jam').at(-1), [
    'presence:jam',
    { userId: 'ann', inJam: false },
  ]);
  laptop.end();
  reconnected.end();
});

test('a client that keeps changing its state is slowed down', () => {
  let sent = 0;
  const ann = createPresence(() => { sent += 1; }).connect('ann', '1');
  for (let i = 0; i < 1000; i += 1) ann.set(i % 2 === 0);
  assert.ok(sent <= 21, String(sent));
});

test('everyone signed in is told who is online', async (t) => {
  const server = createServer();
  const gateway = attachChatSocket(server, {
    authenticate: async (token) => (token === 'bad' ? null : { userId: token, expiresAt: Date.now() + 60_000 }),
    authorize: async () => ({ canRead: true, canPost: true }),
    verifyMessage: async () => false,
    presenceOptions: { offlineAfterMs: 30 },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  const sockets = [];
  const client = (token) => {
    const socket = connect(url, { transports: ['websocket'], auth: { token }, reconnection: false });
    sockets.push(socket);
    return socket;
  };
  t.after(async () => {
    sockets.forEach((s) => s.disconnect());
    await new Promise((resolve) => gateway.close(resolve));
  });

  const ann = client('ann');
  const [first] = await once(ann, 'presence:state');
  assert.deepEqual(first, { ann: 'active' });
  const joined = once(ann, 'presence:update');
  const bob = client('bob');
  const [all] = await once(bob, 'presence:state');
  assert.deepEqual(all, { ann: 'active', bob: 'active' });
  assert.deepEqual((await joined)[0], { userId: 'bob', state: 'active' });

  const away = once(ann, 'presence:update');
  bob.emit('presence:set', { active: false });
  assert.deepEqual((await away)[0], { userId: 'bob', state: 'away' });
  // Nobody speaks for somebody else, and nonsense is ignored.
  bob.emit('presence:set', { active: true, userId: 'ann', state: 'offline' });
  for (const junk of [null, 'x', {}, { active: 'yes' }]) bob.emit('presence:set', junk);
  const [back] = await once(ann, 'presence:update');
  assert.deepEqual(back, { userId: 'bob', state: 'active' });

  const left = once(ann, 'presence:update');
  bob.disconnect();
  assert.deepEqual((await left)[0], { userId: 'bob', state: 'offline' });

  const stranger = client('bad');
  let told = false;
  stranger.on('presence:state', () => { told = true; });
  await once(stranger, 'connect_error');
  assert.equal(told, false);
});
