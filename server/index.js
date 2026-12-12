require('dotenv').config();
const mongoose = require('mongoose');

const { loadConfig } = require('./config');
const { createApp } = require('./app');
const { createMemoryStore, createMongoStore } = require('./store/roomStore');
const Room = require('./models/Room');

const config = loadConfig();

const connectStore = async () => {
  if (!config.mongoUri) {
    console.log('ℹ️  MONGO_URI not set: rooms are kept in memory');
    return createMemoryStore();
  }
  try {
    await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 });
    console.log('✅ MongoDB connected');
    return createMongoStore(Room);
  } catch (err) {
    console.error('❌ MongoDB connection error:', err.message);
    console.log('⚠️  Running without MongoDB: rooms are kept in memory');
    return createMemoryStore();
  }
};

const main = async () => {
  const store = await connectStore();
  const { server, close } = createApp({ store, config });

  server.listen(config.port, () => {
    console.log(`🚀 Watch Party Server running on port ${config.port}`);
    console.log(`📡 Accepting connections from: ${config.clientOrigins.join(', ')}`);
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received. Shutting down…`);
    const force = setTimeout(() => process.exit(1), 10000);
    force.unref();
    try {
      await close();
      if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
      console.log('Server closed.');
      process.exit(0);
    } catch (err) {
      console.error('Error during shutdown:', err);
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
};

// Last line of defence: a bug in one request should be logged, not take the server down.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
