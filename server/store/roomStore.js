/**
 * Room storage. Two interchangeable implementations with the same async API:
 *
 *   create(code)            -> true if created, false if the code is taken
 *   exists(code)            -> true if the room can be joined
 *   get(code)               -> { code, createdAt, lastActivity } or null
 *   touch(code, userCount)  -> marks the room as recently used
 *   expire(ttlMs, isOccupied) -> deletes rooms nobody has used for ttlMs; returns their codes
 *
 * The in-memory store is used when MongoDB is not configured or not reachable.
 */

const createMemoryStore = () => {
  const rooms = new Map();

  return {
    kind: 'memory',

    async create(code) {
      if (rooms.has(code)) return false;
      const now = Date.now();
      rooms.set(code, { code, createdAt: now, lastActivity: now, userCount: 0 });
      return true;
    },

    async exists(code) {
      return rooms.has(code);
    },

    async get(code) {
      const room = rooms.get(code);
      return room ? { ...room } : null;
    },

    async touch(code, userCount) {
      const room = rooms.get(code);
      if (!room) return;
      room.lastActivity = Date.now();
      if (typeof userCount === 'number') room.userCount = userCount;
    },

    async expire(ttlMs, isOccupied) {
      const cutoff = Date.now() - ttlMs;
      const removed = [];
      for (const [code, room] of rooms) {
        if (room.lastActivity < cutoff && !isOccupied(code)) {
          rooms.delete(code);
          removed.push(code);
        }
      }
      return removed;
    },

    size() {
      return rooms.size;
    },
  };
};

const createMongoStore = (Room) => ({
  kind: 'mongo',

  async create(code) {
    try {
      await Room.create({ code });
      return true;
    } catch (err) {
      if (err && err.code === 11000) return false; // duplicate code
      throw err;
    }
  },

  async exists(code) {
    return Boolean(await Room.exists({ code, isActive: true }));
  },

  async get(code) {
    const room = await Room.findOne({ code, isActive: true }).lean();
    if (!room) return null;
    return {
      code: room.code,
      createdAt: room.createdAt ? room.createdAt.getTime() : null,
      lastActivity: room.lastActivity ? room.lastActivity.getTime() : null,
      userCount: room.userCount || 0,
    };
  },

  async touch(code, userCount) {
    const update = { lastActivity: new Date() };
    if (typeof userCount === 'number') update.userCount = userCount;
    await Room.updateOne({ code, isActive: true }, { $set: update });
  },

  async expire(ttlMs, isOccupied) {
    const cutoff = new Date(Date.now() - ttlMs);
    const stale = await Room.find({ isActive: true, lastActivity: { $lt: cutoff } }, { code: 1 }).lean();
    const codes = stale.map((r) => r.code).filter((code) => !isOccupied(code));
    if (codes.length) {
      await Room.updateMany({ code: { $in: codes } }, { $set: { isActive: false } });
    }
    return codes;
  },
});

module.exports = { createMemoryStore, createMongoStore };
