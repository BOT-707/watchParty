const { io: connectClient } = require('socket.io-client');
const { loadConfig } = require('../config');
const { createApp } = require('../app');
const { createMemoryStore } = require('../store/roomStore');

const silentLog = { log() {}, error() {}, warn() {} };

/** Starts an isolated server on a random port. Overrides are merged into the config. */
const startServer = async (overrides = {}) => {
  const base = loadConfig({});
  const config = {
    ...base,
    ...overrides,
    limits: { ...base.limits, ...(overrides.limits || {}) },
  };
  const store = createMemoryStore();
  const instance = createApp({ store, config, log: silentLog });
  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const { port } = instance.server.address();
  const url = `http://127.0.0.1:${port}`;
  const clients = [];

  const connect = () =>
    new Promise((resolve, reject) => {
      const socket = connectClient(url, { transports: ['websocket'], reconnection: false, forceNew: true });
      clients.push(socket);
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
    });

  const createRoom = async () => {
    const res = await fetch(`${url}/api/rooms/create`, { method: 'POST' });
    const body = await res.json();
    return body.code;
  };

  const close = async () => {
    clients.forEach((s) => s.disconnect());
    await instance.close();
  };

  return { url, config, store, instance, connect, createRoom, close };
};

/** Resolves with the next payload of `event`, or null after `ms`. */
const nextEvent = (socket, event, ms = 1000) =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve(null);
    }, ms);
    function handler(payload) {
      clearTimeout(timer);
      resolve(payload === undefined ? true : payload);
    }
    socket.once(event, handler);
  });

/** Collects every payload of `event` received during `ms`. */
const collect = (socket, event, ms = 300) =>
  new Promise((resolve) => {
    const got = [];
    const handler = (payload) => got.push(payload);
    socket.on(event, handler);
    setTimeout(() => {
      socket.off(event, handler);
      resolve(got);
    }, ms);
  });

const join = async (socket, roomCode, clientId) => {
  const joined = nextEvent(socket, 'room-joined');
  const error = nextEvent(socket, 'room-error');
  socket.emit('join-room', { roomCode, clientId });
  return Promise.race([joined.then((p) => p && { joined: p }), error.then((p) => p && { error: p })]);
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = { startServer, nextEvent, collect, join, wait };
