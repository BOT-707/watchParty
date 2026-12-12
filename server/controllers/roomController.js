const crypto = require('crypto');
const validate = require('../lib/validate');

const MAX_CODE_ATTEMPTS = 25;

const generateCode = () => String(crypto.randomInt(10000, 100000));

/**
 * REST handlers for rooms. Built by a factory so tests can give each server
 * instance its own store, presence and rate limiters.
 */
const createRoomController = ({ store, presence, limiters, log = console }) => {
  const lookupFailed = (req) => limiters.roomLookupFailures.hit(req.ip);

  const tooManyLookups = (req, res) => {
    if (!limiters.roomLookupFailures.isLimited(req.ip)) return false;
    res.status(429).json({ success: false, message: 'Too many attempts. Please wait a few minutes.' });
    return true;
  };

  const roomSummary = (room) => {
    const userCount = presence.count(room.code);
    return {
      code: room.code,
      userCount,
      maxUsers: presence.maxSize,
      isFull: userCount >= presence.maxSize,
      createdAt: room.createdAt,
    };
  };

  const createRoom = async (req, res) => {
    try {
      if (!limiters.createRoom.hit(req.ip)) {
        return res.status(429).json({ success: false, message: 'Too many rooms created. Please wait a few minutes.' });
      }
      for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
        const code = generateCode();
        if (await store.create(code)) {
          return res.status(201).json({ success: true, code });
        }
      }
      return res.status(503).json({ success: false, message: 'Could not generate a room code. Please try again.' });
    } catch (err) {
      log.error('createRoom error:', err);
      return res.status(500).json({ success: false, message: 'Could not create room' });
    }
  };

  const findRoom = async (req, res) => {
    try {
      if (tooManyLookups(req, res)) return;
      const code = validate.roomCode(req.params.code);
      if (!code) {
        lookupFailed(req);
        return res.status(400).json({ success: false, message: 'Room codes are 5 digits' });
      }
      const room = await store.get(code);
      if (!room) {
        lookupFailed(req);
        return res.status(404).json({ success: false, message: 'Room not found' });
      }
      return res.json({ success: true, room: roomSummary(room) });
    } catch (err) {
      log.error('findRoom error:', err);
      return res.status(500).json({ success: false, message: 'Could not look up room' });
    }
  };

  // /check/:code and /:code return the same public summary. Neither exposes socket ids.
  return { createRoom, checkRoom: findRoom, getRoom: findRoom };
};

module.exports = { createRoomController, generateCode };
