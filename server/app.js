const http = require('http');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');

const { RateLimiter } = require('./lib/rateLimit');
const { createPresence } = require('./store/presence');
const { createRoomRoutes } = require('./routes/roomRoutes');
const { attachSocketHandlers } = require('./socket/socketHandler');

/**
 * Builds the HTTP + Socket.io server without starting it, so tests can run
 * several isolated instances. index.js is the production entry point.
 */
const createApp = ({ store, config, log = console }) => {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  const server = http.createServer(app);
  const corsOptions = { origin: config.clientOrigins, credentials: true };

  const io = new Server(server, {
    cors: { ...corsOptions, methods: ['GET', 'POST'] },
    // Only signaling and chat go through Socket.io; files travel peer-to-peer.
    maxHttpBufferSize: 256 * 1024,
    pingInterval: 25000,
    pingTimeout: 20000,
  });

  const presence = createPresence({ maxSize: config.maxRoomSize });
  const limiters = {
    createRoom: new RateLimiter(config.limits.createRoom),
    roomLookupFailures: new RateLimiter(config.limits.roomLookupFailures),
  };

  app.use(cors(corsOptions));
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', storage: store.kind, timestamp: new Date().toISOString() });
  });

  app.use('/api/rooms', createRoomRoutes({ store, presence, limiters, log }));

  app.use((req, res) => res.status(404).json({ success: false, message: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    log.error('HTTP error:', err.message);
    const status = err.status || err.statusCode || 500;
    res.status(status).json({ success: false, message: status < 500 ? 'Bad request' : 'Server error' });
  });

  const sockets = attachSocketHandlers(io, { store, presence, config, limiters, log });

  const close = () =>
    new Promise((resolve) => {
      sockets.stop();
      // Disconnects every socket and closes the underlying HTTP server.
      io.close(() => resolve());
    });

  return { app, server, io, presence, limiters, sweep: sockets.sweep, close };
};

module.exports = { createApp };
