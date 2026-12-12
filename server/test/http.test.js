const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, join } = require('./helpers');

describe('room REST API', () => {
  let srv;
  before(async () => { srv = await startServer(); });
  after(async () => { await srv.close(); });

  test('create returns a 5-digit code that can then be checked', async () => {
    const res = await fetch(`${srv.url}/api/rooms/create`, { method: 'POST' });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.match(body.code, /^\d{5}$/);

    const check = await fetch(`${srv.url}/api/rooms/check/${body.code}`);
    assert.equal(check.status, 200);
    const info = await check.json();
    assert.deepEqual(
      { code: info.room.code, userCount: info.room.userCount, maxUsers: info.room.maxUsers, isFull: info.room.isFull },
      { code: body.code, userCount: 0, maxUsers: 6, isFull: false }
    );
  });

  test('unknown and malformed codes get 404 and 400', async () => {
    assert.equal((await fetch(`${srv.url}/api/rooms/check/00000`)).status, 404);
    assert.equal((await fetch(`${srv.url}/api/rooms/check/abc`)).status, 400);
  });

  test('room details never expose socket ids', async () => {
    const code = await srv.createRoom();
    const s = await srv.connect();
    await join(s, code, 'client-x1111111');
    const res = await fetch(`${srv.url}/api/rooms/${code}`);
    const text = await res.text();
    assert.equal(res.status, 200);
    assert.ok(!text.includes(s.id), 'socket id must not leak');
    assert.equal(JSON.parse(text).room.userCount, 1);
  });

  test('unknown routes return JSON 404', async () => {
    const res = await fetch(`${srv.url}/nope`);
    assert.equal(res.status, 404);
    assert.equal((await res.json()).success, false);
  });
});

describe('rate limits', () => {
  test('room creation is limited per IP', async () => {
    const srv = await startServer({ limits: { createRoom: { limit: 2, windowMs: 60000 } } });
    try {
      const statuses = [];
      for (let i = 0; i < 3; i += 1) {
        statuses.push((await fetch(`${srv.url}/api/rooms/create`, { method: 'POST' })).status);
      }
      assert.deepEqual(statuses, [201, 201, 429]);
    } finally {
      await srv.close();
    }
  });

  test('looking up many unknown codes gets blocked', async () => {
    const srv = await startServer({ limits: { roomLookupFailures: { limit: 3, windowMs: 60000 } } });
    try {
      const statuses = [];
      for (let i = 0; i < 4; i += 1) {
        statuses.push((await fetch(`${srv.url}/api/rooms/check/1000${i}`)).status);
      }
      assert.deepEqual(statuses, [404, 404, 404, 429]);
    } finally {
      await srv.close();
    }
  });
});

describe('room expiry', () => {
  test('empty rooms are removed after the TTL, occupied ones are kept', async () => {
    const srv = await startServer({ roomEmptyTtlMs: 50 });
    try {
      const empty = await srv.createRoom();
      const occupied = await srv.createRoom();
      const s = await srv.connect();
      await join(s, occupied, 'client-e1111111');
      await new Promise((r) => setTimeout(r, 120));
      await srv.instance.sweep();
      assert.equal(await srv.store.exists(empty), false);
      assert.equal(await srv.store.exists(occupied), true);
    } finally {
      await srv.close();
    }
  });
});
