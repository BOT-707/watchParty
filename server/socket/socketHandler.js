/**
 * Socket.io handler: room membership, playback sync, chat, calls and file-transfer signaling.
 *
 * Rules every event follows:
 * - The payload is validated; a missing or malformed payload is ignored, never thrown on.
 * - A socket can only reach people in its own room. The room is taken from the server's
 *   own records, never from a roomCode the client sends. Messages meant for one person
 *   name them with `to`, and are dropped unless that person is in the same room.
 * - Events from one socket are handled one at a time, in order.
 */

const validate = require('../lib/validate');
const { RateLimiter } = require('../lib/rateLimit');
const { socketIp } = require('../lib/clientIp');

const ERRORS = {
  INVALID_CODE: 'Room codes are 5 digits',
  ROOM_NOT_FOUND: 'Room not found. It may have expired.',
  ROOM_FULL: 'This room is full',
  RATE_LIMITED: 'Too many attempts. Please wait a few minutes.',
  JOIN_FAILED: 'Failed to join room. Please try again.',
  CHAT_RATE_LIMITED: 'You are sending messages too fast',
};

const FILE_ROLES = ['sender', 'receiver'];
// Live streams: the person sharing the file ("host") streams it at a lower quality to a viewer.
const LIVE_ROLES = ['host', 'viewer'];
const LIVE_QUALITIES = ['original', '1080p', '720p', '480p'];
const LIVE_REFUSALS = ['unsupported', 'not-sharing', 'failed'];

const attachSocketHandlers = (io, { store, presence, config, limiters, log = console }) => {
  const eventLimiter = new RateLimiter(config.limits.events);
  const chatLimiter = new RateLimiter(config.limits.chat);
  const idleTimers = new Map(); // socketId -> { warn, kick }
  let messageCounter = 0;

  // ── Idle handling ────────────────────────────────────────────────
  const clearIdle = (socketId) => {
    const timers = idleTimers.get(socketId);
    if (!timers) return;
    clearTimeout(timers.warn);
    clearTimeout(timers.kick);
    idleTimers.delete(socketId);
  };

  const markActive = (socket) => {
    clearIdle(socket.id);
    const timers = {};
    if (config.idleTimeoutMs > config.idleWarningMs) {
      timers.warn = setTimeout(() => {
        socket.emit('idle-warning', { secondsLeft: Math.round(config.idleWarningMs / 1000) });
      }, config.idleTimeoutMs - config.idleWarningMs);
    }
    timers.kick = setTimeout(() => {
      socket.emit('kicked', { reason: 'Inactivity timeout' });
      socket.disconnect(true);
    }, config.idleTimeoutMs);
    idleTimers.set(socket.id, timers);
  };

  // ── Room helpers ─────────────────────────────────────────────────
  const touchRoom = (code, userCount) => {
    Promise.resolve()
      .then(() => store.touch(code, userCount))
      .catch((err) => log.error(`Could not update room ${code}:`, err.message));
  };

  /** Sends the room's call members to everyone in the room (or to one socket). */
  const sendCallMembers = (code, target = code) => {
    const members = presence.callMembers(code).map(({ socketId, seat, video, order }) => ({ socketId, seat, video, order }));
    io.to(target).emit('call-members', { members });
  };

  const leaveRoom = (socket) => {
    const left = presence.leave(socket.id);
    if (!left) return;
    socket.leave(left.code);
    io.to(left.code).emit('user-left', { socketId: socket.id, seat: left.seat, userCount: left.userCount });
    if (left.wasInCall) sendCallMembers(left.code);
    // Rooms are not deleted when they empty: the sweeper removes them after
    // config.roomEmptyTtlMs, so a user who refreshes or reconnects can come back.
    touchRoom(left.code, left.userCount);
  };

  /** To everyone else in the sender's room. Returns false if nobody else is there. */
  const toOthers = (socket, event, payload) => {
    const code = presence.roomOf(socket.id);
    if (!code) return false;
    socket.to(code).emit(event, { ...payload, fromSocketId: socket.id });
    return presence.count(code) > 1;
  };

  const isSocketId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 64;

  /** To one named member of the sender's room. Dropped if they aren't in the same room. */
  const toMember = (socket, to, event, payload) => {
    if (!isSocketId(to) || !presence.sameRoom(socket.id, to)) return false;
    io.to(to).emit(event, { ...payload, fromSocketId: socket.id });
    return true;
  };

  // ── Connections ──────────────────────────────────────────────────
  io.on('connection', (socket) => {
    const ip = socketIp(socket, config.trustProxy);
    let queue = Promise.resolve();

    // Runs a handler after every earlier one from this socket has finished.
    const enqueue = (label, task) => {
      queue = queue.then(task).catch((err) => log.error(`[socket] "${label}" failed:`, err));
      return queue;
    };

    const on = (event, handler, { activity = true } = {}) => {
      socket.on(event, (...args) => {
        if (!eventLimiter.hit(socket.id)) return;
        const payload = validate.isPlainObject(args[0]) ? args[0] : {};
        if (activity) markActive(socket);
        enqueue(event, () => handler(payload));
      });
    };

    const fail = (code, fatal = true) => {
      socket.emit('room-error', { code, message: ERRORS[code], fatal });
    };

    markActive(socket);

    // ── Join / leave ─────────────────────────────────────────────
    on('join-room', async ({ roomCode: rawCode, clientId: rawClientId }) => {
      if (limiters.roomLookupFailures.isLimited(ip)) return fail('RATE_LIMITED');

      const code = validate.roomCode(rawCode);
      if (!code) {
        limiters.roomLookupFailures.hit(ip);
        return fail('INVALID_CODE');
      }

      let exists = false;
      try {
        exists = await store.exists(code);
      } catch (err) {
        log.error('join-room lookup failed:', err.message);
        return fail('JOIN_FAILED');
      }
      if (!exists) {
        limiters.roomLookupFailures.hit(ip);
        return fail('ROOM_NOT_FOUND');
      }
      if (!socket.connected) return;

      const current = presence.roomOf(socket.id);
      if (current && current !== code) leaveRoom(socket);

      const result = presence.join(code, socket.id, validate.clientId(rawClientId));
      if (result.error) return fail(result.error);
      socket.join(code);

      if (result.replacedSocketId) {
        const stale = io.sockets.sockets.get(result.replacedSocketId);
        if (stale) {
          stale.leave(code);
          stale.emit('kicked', { reason: 'This room was opened in another tab' });
          stale.disconnect(true);
        }
      }

      socket.emit('room-joined', {
        roomCode: code,
        socketId: socket.id,
        seat: result.seat,
        userCount: result.userCount,
        maxUsers: presence.maxSize,
        members: presence.othersOf(socket.id),
      });
      socket.to(code).emit('user-joined', {
        socketId: socket.id,
        seat: result.seat,
        userCount: result.userCount,
        rejoined: Boolean(result.replacedSocketId),
        replacedSocketId: result.replacedSocketId || null,
      });
      // The newcomer learns who is in the room's call; if a reconnecting tab dropped out
      // of the call, everyone learns that.
      if (result.replacedWasInCall) sendCallMembers(code);
      else sendCallMembers(code, socket.id);
      touchRoom(code, result.userCount);
    });

    on('leave-room', () => leaveRoom(socket));

    // ── Playback sync (to everyone else in the room) ─────────────
    const relayPosition = (event) => (p) => {
      const currentTime = validate.mediaTime(p.currentTime);
      if (currentTime === null) return;
      toOthers(socket, event, {
        currentTime,
        sentAt: validate.timestamp(p.sentAt) ?? Date.now(),
        playing: p.playing === true,
      });
    };

    on('playback-play', relayPosition('playback-play'));
    on('playback-pause', relayPosition('playback-pause'));
    on('playback-seek', relayPosition('playback-seek'));
    on('playback-stop', () => toOthers(socket, 'playback-stop', {}));

    on('playback-speed', (p) => {
      const speed = validate.playbackRate(p.speed);
      if (speed !== null) toOthers(socket, 'playback-speed', { speed });
    });

    on('playback-heartbeat', (p) => {
      const currentTime = validate.mediaTime(p.currentTime);
      if (currentTime === null) return;
      toOthers(socket, 'playback-heartbeat', {
        currentTime,
        playing: p.playing === true,
        rate: validate.playbackRate(p.rate) ?? 1,
        sentAt: validate.timestamp(p.sentAt) ?? Date.now(),
        // Which file the position belongs to, so it is never applied to a different one.
        mediaKey: validate.transferId(p.mediaKey),
      });
    });

    on(
      'media-buffering',
      (p) => {
        toOthers(socket, 'media-buffering', {
          buffering: p.buffering === true,
          currentTime: validate.mediaTime(p.currentTime),
        });
      },
      { activity: false }
    );

    // Asks everyone else for their position; each answers the asker alone.
    on(
      'request-sync',
      () => {
        if (!presence.roomOf(socket.id)) return;
        if (!toOthers(socket, 'sync-state-request', {})) {
          socket.emit('sync-state-response', { hasMedia: false });
        }
      },
      { activity: false }
    );

    on(
      'sync-state-response',
      (p) => {
        const state = validate.isPlainObject(p.state) ? p.state : {};
        const currentTime = validate.mediaTime(state.currentTime);
        toMember(socket, p.to, 'sync-state-response', {
          hasMedia: state.hasMedia === true && currentTime !== null,
          // Which file this position belongs to, so it is never applied to a different one.
          mediaKey: validate.transferId(state.mediaKey),
          isPlaying: state.isPlaying === true,
          currentTime: currentTime ?? 0,
          playbackRate: validate.playbackRate(state.playbackRate) ?? 1,
          sentAt: validate.timestamp(state.sentAt) ?? Date.now(),
        });
      },
      { activity: false }
    );

    // ── Chat ─────────────────────────────────────────────────────
    on('chat-message', (p) => {
      const code = presence.roomOf(socket.id);
      if (!code) return;
      const message = validate.chatMessage(p.message);
      if (!message) return;
      if (!chatLimiter.hit(socket.id)) return fail('CHAT_RATE_LIMITED', false);
      messageCounter = (messageCounter + 1) % Number.MAX_SAFE_INTEGER;
      io.to(code).emit('chat-message', {
        id: `${socket.id}-${Date.now()}-${messageCounter}`,
        message,
        fromSocketId: socket.id,
        seat: presence.seatOf(socket.id),
        timestamp: Date.now(),
      });
    });

    // ── Calls: everyone in the call connects to everyone else ────
    on('call-join', (p) => {
      const code = presence.joinCall(socket.id, p.video === true);
      if (code) sendCallMembers(code);
    });
    on('call-leave', () => {
      const code = presence.leaveCall(socket.id);
      if (code) sendCallMembers(code);
    });

    // Signaling only passes between two people who are both in the room's call.
    const toCallPeer = (event, build) => (p) => {
      if (!isSocketId(p.to) || !presence.inCall(socket.id) || !presence.inCall(p.to)) return;
      const payload = build(p);
      if (payload) toMember(socket, p.to, event, payload);
    };
    on('webrtc-offer', toCallPeer('webrtc-offer', (p) => {
      const offer = validate.sessionDescription(p.offer, 'offer');
      return offer && { offer };
    }));
    on('webrtc-answer', toCallPeer('webrtc-answer', (p) => {
      const answer = validate.sessionDescription(p.answer, 'answer');
      return answer && { answer };
    }));
    on('webrtc-ice-candidate', toCallPeer('webrtc-ice-candidate', (p) => {
      const candidate = validate.iceCandidate(p.candidate);
      return candidate && { candidate };
    }));

    // ── File transfer signaling (the file itself goes peer-to-peer) ──
    on('file-rtc-offer', (p) => {
      const tid = validate.transferId(p.tid);
      const offer = validate.sessionDescription(p.offer, 'offer');
      if (tid && offer) toMember(socket, p.to, 'file-rtc-offer', { tid, offer });
    });
    on('file-rtc-answer', (p) => {
      const tid = validate.transferId(p.tid);
      const answer = validate.sessionDescription(p.answer, 'answer');
      if (tid && answer) toMember(socket, p.to, 'file-rtc-answer', { tid, answer });
    });
    on('file-rtc-ice', (p) => {
      const tid = validate.transferId(p.tid);
      const candidate = validate.iceCandidate(p.candidate);
      const role = validate.oneOf(p.role, FILE_ROLES);
      if (tid && candidate && role) toMember(socket, p.to, 'file-rtc-ice', { tid, candidate, role });
    });

    // ── Live lower-quality streams (signaling only; the stream goes peer-to-peer) ──
    // A viewer asks the person sharing the file for a quality; "original" ends the stream.
    on('live-request', (p) => {
      const fileId = validate.transferId(p.fileId);
      const quality = validate.oneOf(p.quality, LIVE_QUALITIES);
      if (fileId && quality) toMember(socket, p.to, 'live-request', { fileId, quality });
    });
    on('live-refused', (p) => {
      const fileId = validate.transferId(p.fileId);
      const reason = validate.oneOf(p.reason, LIVE_REFUSALS);
      if (fileId && reason) toMember(socket, p.to, 'live-refused', { fileId, reason });
    });
    on('live-offer', (p) => {
      const sid = validate.transferId(p.sid);
      const fileId = validate.transferId(p.fileId);
      const offer = validate.sessionDescription(p.offer, 'offer');
      if (sid && fileId && offer) toMember(socket, p.to, 'live-offer', { sid, fileId, offer });
    });
    on('live-answer', (p) => {
      const sid = validate.transferId(p.sid);
      const answer = validate.sessionDescription(p.answer, 'answer');
      if (sid && answer) toMember(socket, p.to, 'live-answer', { sid, answer });
    });
    on('live-ice', (p) => {
      const sid = validate.transferId(p.sid);
      const candidate = validate.iceCandidate(p.candidate);
      const role = validate.oneOf(p.role, LIVE_ROLES);
      if (sid && candidate && role) toMember(socket, p.to, 'live-ice', { sid, candidate, role });
    });

    // ── Presence / health ────────────────────────────────────────
    // Sent by the client while the user is watching, in a call, or interacting.
    on('activity', () => {});

    on(
      'ping',
      (p) => {
        socket.emit('pong', { timestamp: validate.timestamp(p.timestamp), serverTimestamp: Date.now() });
      },
      { activity: false }
    );

    socket.on('disconnect', () => {
      clearIdle(socket.id);
      enqueue('disconnect', () => {
        leaveRoom(socket);
        eventLimiter.delete(socket.id);
        chatLimiter.delete(socket.id);
      });
    });

    socket.on('error', (err) => log.error('Socket error:', err && err.message));
  });

  // ── Sweeper: expire empty rooms, keep occupied rooms fresh ───────
  const sweep = async () => {
    try {
      const occupied = presence.occupiedCodes();
      await Promise.all(occupied.map((code) => store.touch(code, presence.count(code))));
      await store.expire(config.roomEmptyTtlMs, (code) => presence.count(code) > 0);
    } catch (err) {
      log.error('Room sweep failed:', err.message);
    }
    const now = Date.now();
    eventLimiter.sweep(now);
    chatLimiter.sweep(now);
    Object.values(limiters).forEach((limiter) => limiter.sweep(now));
  };

  const sweepTimer = setInterval(sweep, config.sweepIntervalMs);
  if (sweepTimer.unref) sweepTimer.unref();

  return {
    sweep,
    stop() {
      clearInterval(sweepTimer);
      [...idleTimers.keys()].forEach(clearIdle);
    },
  };
};

module.exports = { attachSocketHandlers, ERRORS };
