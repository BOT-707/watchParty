const { test } = require('node:test');
const assert = require('node:assert/strict');
const { RateLimiter } = require('../lib/rateLimit');
const { createPresence } = require('../store/presence');
const { socketIp } = require('../lib/clientIp');
const validate = require('../lib/validate');

test('RateLimiter allows `limit` hits per window', () => {
  const l = new RateLimiter({ limit: 2, windowMs: 1000 });
  assert.equal(l.hit('k', 0), true);
  assert.equal(l.hit('k', 10), true);
  assert.equal(l.isLimited('k', 20), true);
  assert.equal(l.hit('k', 20), false);
  assert.equal(l.hit('k', 1000), true, 'new window');
  l.sweep(5000);
  assert.equal(l.entries.size, 0);
});

test('presence: seats fill lowest first, up to the room size', () => {
  const p = createPresence({ maxSize: 3 });
  assert.equal(p.join('12345', 's1', 'c1').seat, 1);
  assert.equal(p.join('12345', 's2', 'c2').seat, 2);
  assert.equal(p.join('12345', 's3', 'c3').seat, 3);
  assert.deepEqual(p.join('12345', 's4', 'c4'), { error: 'ROOM_FULL' });
  assert.deepEqual(p.othersOf('s2'), [{ socketId: 's1', seat: 1 }, { socketId: 's3', seat: 3 }]);
  assert.equal(p.sameRoom('s1', 's3'), true);
  assert.equal(p.sameRoom('s1', 's1'), false);
  assert.equal(p.sameRoom('s1', 'nobody'), false);
  const left = p.leave('s1');
  assert.deepEqual(left, { code: '12345', seat: 1, userCount: 2, others: ['s2', 's3'], wasInCall: false });
  assert.equal(p.join('12345', 's4', 'c4').seat, 1, 'the freed seat is reused');
});

test('presence: rooms hold six by default', () => {
  const p = createPresence();
  for (let i = 1; i <= 6; i += 1) assert.equal(p.join('12345', `s${i}`, `c${i}`).seat, i);
  assert.deepEqual(p.join('12345', 's7', 'c7'), { error: 'ROOM_FULL' });
});

test('presence: a stale socket leaving after a takeover does not free the new seat', () => {
  const p = createPresence();
  p.join('12345', 'old', 'tab');
  const r = p.join('12345', 'new', 'tab');
  assert.equal(r.replacedSocketId, 'old');
  assert.equal(r.seat, 1);
  assert.equal(p.leave('old'), null);
  assert.equal(p.count('12345'), 1);
  assert.equal(p.roomOf('new'), '12345');
});

test('presence: calls list members in join order; leaving the room leaves the call', () => {
  const p = createPresence();
  p.join('12345', 'a', 'ca');
  p.join('12345', 'b', 'cb');
  p.join('12345', 'c', 'cc');
  assert.equal(p.joinCall('b', true), '12345');
  p.joinCall('a', false);
  assert.deepEqual(p.callMembers('12345').map((m) => [m.socketId, m.seat, m.video]), [['b', 2, true], ['a', 1, false]]);
  assert.equal(p.inCall('c'), false);
  assert.equal(p.leave('b').wasInCall, true);
  assert.deepEqual(p.callMembers('12345').map((m) => m.socketId), ['a']);
  // A reconnecting tab takes its seat back, but its old connection is out of the call.
  const r = p.join('12345', 'a2', 'ca');
  assert.equal(r.replacedWasInCall, true);
  assert.deepEqual(p.callMembers('12345'), []);
  assert.equal(p.joinCall('outsider', true), null);
});

test('socketIp only trusts X-Forwarded-For when configured', () => {
  const socket = { handshake: { address: '10.0.0.1', headers: { 'x-forwarded-for': '6.6.6.6, 1.2.3.4' } } };
  assert.equal(socketIp(socket, 0), '10.0.0.1');
  assert.equal(socketIp(socket, 1), '1.2.3.4');
  assert.equal(socketIp(socket, 2), '6.6.6.6');
});

test('validators reject bad input without throwing', () => {
  assert.equal(validate.roomCode('12345'), '12345');
  assert.equal(validate.roomCode(12345), null);
  assert.equal(validate.roomCode('1234a'), null);
  assert.equal(validate.mediaTime(Infinity), null);
  assert.equal(validate.chatMessage('  ok '), 'ok');
  assert.equal(validate.chatMessage({}), null);
  assert.equal(validate.iceCandidate({ candidate: 5 }), null);
  assert.equal(validate.sessionDescription({ type: 'offer', sdp: '' }, 'offer'), null);
});
