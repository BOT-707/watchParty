/**
 * Server configuration, read once from environment variables.
 * Every value has a safe default so the server runs with no .env at all.
 */

const toInt = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
};

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

const parseOrigins = (value) =>
  String(value || 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

const loadConfig = (env = process.env) => ({
  port: toInt(env.PORT, 5000),
  // Comma-separated list of allowed browser origins (CORS + Socket.io).
  clientOrigins: parseOrigins(env.CLIENT_URL),
  // Leave MONGO_URI unset to run with in-memory rooms.
  mongoUri: env.MONGO_URI ? env.MONGO_URI.trim() : '',
  // Number of reverse proxies in front of the server (Railway, Render, Nginx = 1).
  // Needed so rate limits see the real client IP instead of the proxy's.
  trustProxy: Math.max(0, toInt(env.TRUST_PROXY, 0)),
  // People per room, 2 to 6. Calls connect everyone to everyone, which is why the cap is 6.
  maxRoomSize: clamp(toInt(env.MAX_ROOM_SIZE, 6), 2, 6),

  // A user who does nothing (no playback, chat, call or input) for this long is disconnected.
  idleTimeoutMs: toInt(env.IDLE_TIMEOUT_MINUTES, 30) * 60 * 1000,
  // How long before the idle disconnect the user gets a warning.
  idleWarningMs: 2 * 60 * 1000,
  // An empty room (nobody connected) is deleted after this long.
  roomEmptyTtlMs: toInt(env.ROOM_EMPTY_TTL_MINUTES, 360) * 60 * 1000,
  // How often expired rooms and stale rate-limit entries are swept.
  sweepIntervalMs: 60 * 1000,

  limits: {
    // Room creation per IP.
    createRoom: { limit: 15, windowMs: 15 * 60 * 1000 },
    // Failed joins / lookups of unknown room codes per IP (stops code guessing).
    roomLookupFailures: { limit: 20, windowMs: 5 * 60 * 1000 },
    // Chat messages per socket.
    chat: { limit: 10, windowMs: 10 * 1000 },
    // Every socket event combined, per socket (ICE candidates arrive in bursts).
    events: { limit: 400, windowMs: 10 * 1000 },
  },
});

module.exports = { loadConfig };
