const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, nextEvent, collect, join, wait } = require('./helpers');

const EVENTS = [
  'join-room', 'leave-room', 'playback-play', 'playback-pause', 'playback-seek', 'playback-stop',
  'playback-speed', 'playback-heartbeat', 'media-buffering', 'request-sync', 'sync-state-response',
  'chat-message', 'call-join', 'call-leave', 'webrtc-offer', 'webrtc-answer', 'webrtc-ice-candidate',
  'file-rtc-offer', 'file-rtc-answer', 'file-rtc-ice', 'live-request', 'live-refused', 'live-offer',
  'live-answer', 'live-ice', 'activity', 'ping',
];
const BAD_PAYLOADS = [undefined, null, 0, 42, 'text', [], [1, 2], true, { roomCode: 12345 }, { state: 'x' }];

describe('malformed messages', () => {
  let srv;
  before(async () => { srv = await startServer(); });
  after(async () => { await srv.close(); });

  test('no event or payload shape can crash the server', async () => {
    const code = await srv.createRoom();
    const member = await srv.connect();
    await join(member, code, 'client-aaaaaaaa');
    const outsider = await srv.connect();
    for (const socket of [outsider, member]) {
      for (const event of EVENTS) {
        // A member sending a valid leave-room would (correctly) leave; skip it for the member.
        if (socket === member && event === 'leave-room') continue;
        for (const payload of BAD_PAYLOADS) socket.emit(event, payload);
        socket.emit(event); // no payload at all
      }
    }
    await wait(300);
    const res = await fetch(`${srv.url}/health`);
    assert.equal(res.status, 200);
    // The member is still connected and still in its room.
    assert.equal(srv.instance.presence.roomOf(member.id), code);
  });
});

describe('joining rooms', () => {
  let srv;
  before(async () => { srv = await startServer(); });
  after(async () => { await srv.close(); });

  test('a room must be created before it can be joined', async () => {
    const s = await srv.connect();
    const result = await join(s, '99999', 'client-bbbbbbbb');
    assert.equal(result.error.code, 'ROOM_NOT_FOUND');
    assert.equal(result.error.fatal, true);
  });

  test('invalid codes are rejected', async () => {
    const s = await srv.connect();
    const result = await join(s, 'ABCDE');
    assert.equal(result.error.code, 'INVALID_CODE');
  });

  test('six people get seats 1 to 6; a seventh is turned away', async () => {
    const code = await srv.createRoom();
    const sockets = await Promise.all(Array.from({ length: 7 }, () => srv.connect()));
    const [a, b] = sockets;
    const ra = await join(a, code, 'client-a1111111');
    assert.equal(ra.joined.seat, 1);
    assert.equal(ra.joined.maxUsers, 6);
    assert.deepEqual(ra.joined.members, []);

    const aSeesJoin = nextEvent(a, 'user-joined');
    const rb = await join(b, code, 'client-b1111111');
    assert.equal(rb.joined.seat, 2);
    assert.deepEqual(rb.joined.members, [{ socketId: a.id, seat: 1 }]);
    const seen = await aSeesJoin;
    assert.equal(seen.socketId, b.id);
    assert.equal(seen.seat, 2);
    assert.equal(seen.userCount, 2);

    for (let i = 2; i < 6; i += 1) {
      const r = await join(sockets[i], code, `client-x${i}111111`);
      assert.equal(r.joined.seat, i + 1);
      assert.equal(r.joined.members.length, i);
    }
    const r7 = await join(sockets[6], code, 'client-g1111111');
    assert.equal(r7.error.code, 'ROOM_FULL');
    assert.equal(srv.instance.presence.count(code), 6);

    const check = await (await fetch(`${srv.url}/api/rooms/check/${code}`)).json();
    assert.equal(check.room.isFull, true);
    assert.equal(check.room.maxUsers, 6);
  });

  test('the room size comes from MAX_ROOM_SIZE', async () => {
    const small = await startServer({ maxRoomSize: 3 });
    try {
      const code = await small.createRoom();
      const sockets = await Promise.all(Array.from({ length: 4 }, () => small.connect()));
      for (let i = 0; i < 3; i += 1) assert.equal((await join(sockets[i], code, `client-s${i}111111`)).joined.maxUsers, 3);
      assert.equal((await join(sockets[3], code, 'client-s3111111')).error.code, 'ROOM_FULL');
    } finally {
      await small.close();
    }
  });

  test('when someone leaves, everyone else hears it and the seat is free again', async () => {
    const code = await srv.createRoom();
    const [a, b, c, d] = await Promise.all([srv.connect(), srv.connect(), srv.connect(), srv.connect()]);
    await join(a, code, 'client-l1111111');
    await join(b, code, 'client-l2222222');
    await join(c, code, 'client-l3333333');
    const aLeft = nextEvent(a, 'user-left');
    const cLeft = nextEvent(c, 'user-left');
    b.emit('leave-room');
    const [la, lc] = await Promise.all([aLeft, cLeft]);
    assert.deepEqual(la, { socketId: b.id, seat: 2, userCount: 2 });
    assert.deepEqual(lc, la);
    assert.equal((await join(d, code, 'client-l4444444')).joined.seat, 2);
  });

  test('a room survives when everyone leaves, so people can come back', async () => {
    const code = await srv.createRoom();
    const host = await srv.connect();
    await join(host, code, 'client-h1111111');
    host.disconnect();
    await wait(100);
    const check = await fetch(`${srv.url}/api/rooms/check/${code}`);
    assert.equal(check.status, 200);
    const again = await srv.connect();
    const result = await join(again, code, 'client-h1111111');
    assert.equal(result.joined.seat, 1);
  });

  test('a reconnecting tab takes back its own seat instead of hitting "room full"', async () => {
    const small = await startServer({ maxRoomSize: 2 });
    try {
      const code = await small.createRoom();
      const a = await small.connect();
      const b = await small.connect();
      await join(a, code, 'client-a2222222');
      const aSeesFirstJoin = nextEvent(a, 'user-joined');
      await join(b, code, 'client-b2222222');
      await aSeesFirstJoin;

      // b's network drops but the server hasn't noticed yet; b reconnects on a new socket.
      const staleId = b.id;
      const bKicked = nextEvent(b, 'kicked');
      const aSeesRejoin = nextEvent(a, 'user-joined');
      const b2 = await small.connect();
      const result = await join(b2, code, 'client-b2222222');
      assert.equal(result.joined.seat, 2);
      assert.deepEqual(result.joined.members, [{ socketId: a.id, seat: 1 }]);
      const rejoin = await aSeesRejoin;
      assert.equal(rejoin.socketId, b2.id);
      assert.equal(rejoin.rejoined, true);
      assert.equal(rejoin.replacedSocketId, staleId);
      assert.ok(await bKicked, 'the stale connection is closed');
      assert.equal(small.instance.presence.count(code), 2);
    } finally {
      await small.close();
    }
  });

  test('failed lookups are rate-limited per IP', async () => {
    const limited = await startServer({ limits: { roomLookupFailures: { limit: 3, windowMs: 60000 } } });
    try {
      const s = await limited.connect();
      for (let i = 0; i < 3; i += 1) {
        const r = await join(s, '11111');
        assert.equal(r.error.code, 'ROOM_NOT_FOUND');
      }
      const code = await limited.createRoom();
      const r = await join(s, code);
      assert.equal(r.error.code, 'RATE_LIMITED');
    } finally {
      await limited.close();
    }
  });
});

describe('room isolation', () => {
  let srv; let code; let a; let b; let c; let outsider;
  before(async () => {
    srv = await startServer();
    code = await srv.createRoom();
    [a, b, c, outsider] = await Promise.all([srv.connect(), srv.connect(), srv.connect(), srv.connect()]);
    await join(a, code, 'client-a3333333');
    await join(b, code, 'client-b3333333');
    await join(c, code, 'client-c3333333');
  });
  after(async () => { await srv.close(); });

  test('an outsider cannot chat, control playback or spoof sync in a room', async () => {
    const aChat = collect(a, 'chat-message');
    const bPause = collect(b, 'playback-pause');
    const bSync = collect(b, 'sync-state-response');
    outsider.emit('chat-message', { roomCode: code, message: 'hello from outside' });
    outsider.emit('playback-pause', { roomCode: code, currentTime: 0 });
    outsider.emit('sync-state-response', { to: b.id, state: { hasMedia: true, currentTime: 9999 } });
    assert.deepEqual(await aChat, []);
    assert.deepEqual(await bPause, []);
    assert.deepEqual(await bSync, []);
  });

  test('playback events reach everyone else in the room, with validated fields', async () => {
    const bPlay = nextEvent(b, 'playback-play');
    const cPlay = nextEvent(c, 'playback-play');
    const aEcho = collect(a, 'playback-play');
    const outsiderGot = collect(outsider, 'playback-play');
    a.emit('playback-play', { currentTime: 12.5, sentAt: 1000, extra: 'dropped' });
    const [gotB, gotC] = await Promise.all([bPlay, cPlay]);
    assert.equal(gotB.currentTime, 12.5);
    assert.equal(gotB.sentAt, 1000);
    assert.equal(gotB.fromSocketId, a.id);
    assert.equal(gotB.extra, undefined);
    assert.deepEqual(gotC, gotB);
    assert.deepEqual(await aEcho, []);
    assert.deepEqual(await outsiderGot, []);
  });

  test('heartbeats carry the media key; a malformed key is dropped', async () => {
    const beats = collect(c, 'playback-heartbeat');
    a.emit('playback-heartbeat', { currentTime: 30, playing: true, rate: 1, sentAt: 7, mediaKey: 'file_1' });
    a.emit('playback-heartbeat', { currentTime: 31, playing: true, mediaKey: '<script>' });
    const got = await beats;
    assert.equal(got.length, 2);
    assert.equal(got[0].mediaKey, 'file_1');
    assert.equal(got[0].playing, true);
    assert.equal(got[0].fromSocketId, a.id);
    assert.equal(got[1].mediaKey, null);
  });

  test('invalid playback values are dropped', async () => {
    const bSeek = collect(b, 'playback-seek');
    a.emit('playback-seek', { currentTime: -5 });
    a.emit('playback-seek', { currentTime: 'NaN' });
    a.emit('playback-speed', { speed: 1000 });
    assert.deepEqual(await bSeek, []);
  });

  test('a sync request reaches everyone else; each answer goes only to the person named', async () => {
    const bReq = nextEvent(b, 'sync-state-request');
    const cReq = nextEvent(c, 'sync-state-request');
    a.emit('request-sync');
    assert.equal((await bReq).fromSocketId, a.id);
    assert.equal((await cReq).fromSocketId, a.id);

    const aSync = nextEvent(a, 'sync-state-response');
    const cSync = collect(c, 'sync-state-response');
    b.emit('sync-state-response', {
      to: a.id,
      state: { hasMedia: true, mediaKey: 'abc123', isPlaying: true, currentTime: 42, playbackRate: 1.5, sentAt: 5 },
    });
    const got = await aSync;
    assert.equal(got.mediaKey, 'abc123');
    assert.equal(got.currentTime, 42);
    assert.equal(got.isPlaying, true);
    assert.equal(got.playbackRate, 1.5);
    assert.equal(got.fromSocketId, b.id);
    assert.deepEqual(await cSync, []);

    const outsiderSync = collect(outsider, 'sync-state-response');
    b.emit('sync-state-response', { to: outsider.id, state: { hasMedia: true, currentTime: 1 } });
    assert.deepEqual(await outsiderSync, []);
  });

  test('alone in a room, a sync request is answered with "no media"', async () => {
    const room = await srv.createRoom();
    const solo = await srv.connect();
    await join(solo, room, 'client-solo1111');
    const reply = nextEvent(solo, 'sync-state-response');
    solo.emit('request-sync');
    assert.equal((await reply).hasMedia, false);
  });

  test('chat reaches every member with a trimmed message and the sender\'s seat', async () => {
    const chats = [a, b, c].map((s) => collect(s, 'chat-message'));
    b.emit('chat-message', { message: '   hi there   ' });
    b.emit('chat-message', { message: '    ' });
    b.emit('chat-message', { message: 'x'.repeat(501) });
    const got = await Promise.all(chats);
    got.forEach((list) => assert.equal(list.length, 1));
    assert.equal(got[0][0].message, 'hi there');
    assert.equal(got[0][0].seat, 2);
    assert.equal(got[0][0].fromSocketId, b.id);
  });

  test('call members are shared with the room; signaling passes only between people in the call', async () => {
    // Not in the call yet: an offer goes nowhere.
    const early = collect(b, 'webrtc-offer');
    a.emit('webrtc-offer', { to: b.id, offer: { type: 'offer', sdp: 'v=0\r\n' } });
    assert.deepEqual(await early, []);

    const cSees = nextEvent(c, 'call-members');
    a.emit('call-join', { video: true });
    assert.deepEqual((await cSees).members.map((m) => [m.socketId, m.seat, m.video]), [[a.id, 1, true]]);

    const cSeesB = nextEvent(c, 'call-members');
    b.emit('call-join', { video: false });
    const members = (await cSeesB).members;
    assert.deepEqual(members.map((m) => [m.socketId, m.video]), [[a.id, true], [b.id, false]]);
    assert.ok(members[0].order < members[1].order, 'members are listed in the order they joined');

    const bOffer = collect(b, 'webrtc-offer');
    const cOffer = collect(c, 'webrtc-offer');
    a.emit('webrtc-offer', { to: b.id, offer: { type: 'offer', sdp: 'v=0\r\n' } });
    a.emit('webrtc-offer', { to: b.id, offer: { type: 'answer', sdp: 'v=0\r\n' } });
    a.emit('webrtc-offer', { to: b.id, offer: { type: 'offer', sdp: 'x'.repeat(200 * 1024) } });
    a.emit('webrtc-offer', { to: c.id, offer: { type: 'offer', sdp: 'v=0\r\n' } }); // c isn't in the call
    const got = await bOffer;
    assert.equal(got.length, 1);
    assert.equal(got[0].offer.sdp, 'v=0\r\n');
    assert.equal(got[0].fromSocketId, a.id);
    assert.deepEqual(await cOffer, []);

    const aAnswer = nextEvent(a, 'webrtc-answer');
    b.emit('webrtc-answer', { to: a.id, answer: { type: 'answer', sdp: 'v=0\r\n' } });
    assert.equal((await aAnswer).fromSocketId, b.id);

    const afterLeave = nextEvent(c, 'call-members');
    b.emit('call-leave');
    assert.deepEqual((await afterLeave).members.map((m) => m.socketId), [a.id]);
    const end = nextEvent(c, 'call-members');
    a.emit('call-leave');
    assert.deepEqual((await end).members, []);
  });

  test('leaving the room also leaves its call', async () => {
    const room = await srv.createRoom();
    const [x, y] = await Promise.all([srv.connect(), srv.connect()]);
    await join(x, room, 'client-x5555555');
    await join(y, room, 'client-y5555555');
    const joined = nextEvent(y, 'call-members');
    x.emit('call-join', { video: true });
    await joined;
    const update = nextEvent(y, 'call-members');
    x.disconnect();
    assert.deepEqual((await update).members, []);
  });

  test('a newcomer is told who is already in the call', async () => {
    const room = await srv.createRoom();
    const [x, y] = await Promise.all([srv.connect(), srv.connect()]);
    await join(x, room, 'client-x6666666');
    const joined = nextEvent(x, 'call-members');
    x.emit('call-join', { video: true });
    await joined;
    const told = nextEvent(y, 'call-members');
    await join(y, room, 'client-y6666666');
    assert.deepEqual((await told).members.map((m) => m.socketId), [x.id]);
  });

  test('file transfer signaling goes only to the person named, with its transfer id', async () => {
    const bIce = nextEvent(b, 'file-rtc-ice');
    const cIce = collect(c, 'file-rtc-ice');
    const outsiderIce = collect(outsider, 'file-rtc-ice');
    const candidate = { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0 };
    a.emit('file-rtc-ice', { to: b.id, tid: 't1', role: 'sender', candidate });
    a.emit('file-rtc-ice', { to: outsider.id, tid: 't2', role: 'sender', candidate });
    a.emit('file-rtc-ice', { tid: 't3', role: 'sender', candidate }); // nobody named
    const got = await bIce;
    assert.equal(got.tid, 't1');
    assert.equal(got.role, 'sender');
    assert.equal(got.candidate.sdpMid, '0');
    assert.equal(got.fromSocketId, a.id);
    assert.deepEqual(await cIce, []);
    assert.deepEqual(await outsiderIce, []);
  });

  test('live stream signaling goes only to the person named, and only known qualities pass', async () => {
    const bReq = collect(b, 'live-request');
    const cReq = collect(c, 'live-request');
    const outsiderReq = collect(outsider, 'live-request');
    a.emit('live-request', { to: b.id, fileId: 'f1', quality: '720p' });
    a.emit('live-request', { to: b.id, fileId: 'f1', quality: '4k' }); // not a quality we offer
    a.emit('live-request', { to: b.id, quality: '480p' }); // no file
    a.emit('live-request', { to: outsider.id, fileId: 'f1', quality: '720p' });
    const got = await bReq;
    assert.equal(got.length, 1);
    assert.equal(got[0].fileId, 'f1');
    assert.equal(got[0].quality, '720p');
    assert.equal(got[0].fromSocketId, a.id);
    assert.deepEqual(await cReq, []);
    assert.deepEqual(await outsiderReq, []);

    const offer = nextEvent(a, 'live-offer');
    b.emit('live-offer', { to: a.id, sid: 's1', fileId: 'f1', offer: { type: 'offer', sdp: 'v=0' } });
    const o = await offer;
    assert.equal(o.sid, 's1');
    assert.equal(o.fileId, 'f1');
    assert.equal(o.offer.type, 'offer');

    const refused = collect(a, 'live-refused');
    b.emit('live-refused', { to: a.id, fileId: 'f1', reason: 'unsupported' });
    b.emit('live-refused', { to: a.id, fileId: 'f1', reason: 'whatever' });
    assert.deepEqual((await refused).map((r) => r.reason), ['unsupported']);

    const ice = nextEvent(b, 'live-ice');
    const candidate = { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0 };
    a.emit('live-ice', { to: b.id, sid: 's1', role: 'viewer', candidate });
    assert.equal((await ice).role, 'viewer');
  });

  test('chat is rate-limited per socket', async () => {
    const limited = await startServer({ limits: { chat: { limit: 2, windowMs: 60000 } } });
    try {
      const room = await limited.createRoom();
      const s = await limited.connect();
      await join(s, room, 'client-r4444444');
      const msgs = collect(s, 'chat-message', 400);
      const errors = collect(s, 'room-error', 400);
      for (let i = 0; i < 4; i += 1) s.emit('chat-message', { message: `m${i}` });
      assert.equal((await msgs).length, 2);
      const errs = await errors;
      assert.ok(errs.length >= 1);
      assert.equal(errs[0].code, 'CHAT_RATE_LIMITED');
      assert.equal(errs[0].fatal, false);
    } finally {
      await limited.close();
    }
  });
});

describe('idle timeout', () => {
  test('a user who keeps sending activity is not disconnected; a silent one is warned, then kicked', async () => {
    const srv = await startServer({ idleTimeoutMs: 600, idleWarningMs: 300 });
    try {
      const code = await srv.createRoom();
      const active = await srv.connect();
      const silent = await srv.connect();
      await join(active, code, 'client-i1111111');
      await join(silent, code, 'client-i2222222');

      const ticker = setInterval(() => active.emit('activity'), 150);
      const warned = nextEvent(silent, 'idle-warning', 1500);
      const kicked = nextEvent(silent, 'kicked', 1500);
      const activeKicked = collect(active, 'kicked', 1200);

      assert.ok(await warned, 'silent user is warned first');
      assert.equal((await kicked).reason, 'Inactivity timeout');
      assert.deepEqual(await activeKicked, []);
      clearInterval(ticker);
      assert.equal(active.connected, true);
    } finally {
      await srv.close();
    }
  });

  test('pings alone do not count as activity', async () => {
    const srv = await startServer({ idleTimeoutMs: 400, idleWarningMs: 100 });
    try {
      const s = await srv.connect();
      const ticker = setInterval(() => s.emit('ping', { timestamp: Date.now() }), 100);
      const kicked = await nextEvent(s, 'kicked', 1500);
      clearInterval(ticker);
      assert.ok(kicked);
    } finally {
      await srv.close();
    }
  });
});

describe('ping', () => {
  test('pong echoes the client timestamp and adds the server clock', async () => {
    const srv = await startServer();
    try {
      const s = await srv.connect();
      const pong = nextEvent(s, 'pong');
      s.emit('ping', { timestamp: 123 });
      const got = await pong;
      assert.equal(got.timestamp, 123);
      assert.equal(typeof got.serverTimestamp, 'number');
    } finally {
      await srv.close();
    }
  });
});
