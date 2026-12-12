/**
 * Tracks who is connected to which room right now (in memory), and who is in each room's call.
 *
 * A room has `maxSize` numbered seats (1..maxSize). A seat remembers the socket and the
 * browser tab's clientId, so when a tab reconnects (network blip, page refresh) with the
 * same clientId it takes its old seat back instead of being told the room is full while
 * the server still holds its stale connection. Seats are filled lowest number first.
 */

const DEFAULT_MAX_SIZE = 6;

const createPresence = ({ maxSize = DEFAULT_MAX_SIZE } = {}) => {
  const rooms = new Map(); // code -> Array(maxSize) of { socketId, clientId } | null
  const sockets = new Map(); // socketId -> { code, seat, clientId }
  const calls = new Map(); // code -> Map(socketId -> { video, order })
  let callOrder = 0;

  const count = (code) => {
    const seats = rooms.get(code);
    return seats ? seats.reduce((n, slot) => n + (slot ? 1 : 0), 0) : 0;
  };

  const roomOf = (socketId) => sockets.get(socketId)?.code || null;

  const seatOf = (socketId) => sockets.get(socketId)?.seat || null;

  /** Everyone in the room, by seat. */
  const members = (code) => {
    const seats = rooms.get(code);
    if (!seats) return [];
    return seats.flatMap((slot, i) => (slot ? [{ socketId: slot.socketId, seat: i + 1 }] : []));
  };

  /** Everyone in the same room as `socketId`, except that socket. */
  const othersOf = (socketId) => {
    const code = roomOf(socketId);
    return code ? members(code).filter((m) => m.socketId !== socketId) : [];
  };

  /** True when both sockets are in the same room (and are different sockets). */
  const sameRoom = (a, b) => a !== b && Boolean(roomOf(a)) && roomOf(a) === roomOf(b);

  // ── Calls ─────────────────────────────────────────────────────────
  /** Who is in the room's call, in the order they joined it. */
  const callMembers = (code) => {
    const call = calls.get(code);
    if (!call) return [];
    return [...call.entries()]
      .sort((x, y) => x[1].order - y[1].order)
      .map(([socketId, { video, order }]) => ({ socketId, seat: seatOf(socketId), video, order }));
  };

  const inCall = (socketId) => {
    const code = roomOf(socketId);
    return Boolean(code && calls.get(code)?.has(socketId));
  };

  /** Adds a room member to its room's call. Returns the room code, or null if not in a room. */
  const joinCall = (socketId, video) => {
    const code = roomOf(socketId);
    if (!code) return null;
    let call = calls.get(code);
    if (!call) {
      call = new Map();
      calls.set(code, call);
    }
    const existing = call.get(socketId);
    if (existing) existing.video = video;
    else {
      callOrder += 1;
      call.set(socketId, { video, order: callOrder });
    }
    return code;
  };

  /** Removes a socket from its room's call. Returns the room code if it was in one. */
  const leaveCall = (socketId, code = roomOf(socketId)) => {
    const call = code ? calls.get(code) : null;
    if (!call || !call.delete(socketId)) return null;
    if (call.size === 0) calls.delete(code);
    return code;
  };

  // ── Seats ─────────────────────────────────────────────────────────
  /**
   * Puts a socket in a room.
   * Returns { seat, userCount, replacedSocketId, replacedWasInCall } or { error: 'ROOM_FULL' }.
   * Callers must remove the socket from any other room first.
   */
  const join = (code, socketId, clientId) => {
    let seats = rooms.get(code);
    if (!seats) {
      seats = new Array(maxSize).fill(null);
      rooms.set(code, seats);
    }

    // Same socket joining again: nothing changes.
    const own = seats.findIndex((slot) => slot?.socketId === socketId);
    if (own !== -1) return { seat: own + 1, userCount: count(code), replacedSocketId: null, replacedWasInCall: false };

    // Same browser tab coming back on a new connection: take over its seat.
    if (clientId) {
      const i = seats.findIndex((slot) => slot && slot.clientId === clientId);
      if (i !== -1) {
        const stale = seats[i].socketId;
        const replacedWasInCall = Boolean(leaveCall(stale, code));
        sockets.delete(stale);
        seats[i] = { socketId, clientId };
        sockets.set(socketId, { code, seat: i + 1, clientId });
        return { seat: i + 1, userCount: count(code), replacedSocketId: stale, replacedWasInCall };
      }
    }

    const free = seats.findIndex((slot) => !slot);
    if (free === -1) return { error: 'ROOM_FULL' };
    seats[free] = { socketId, clientId: clientId || null };
    sockets.set(socketId, { code, seat: free + 1, clientId: clientId || null });
    return { seat: free + 1, userCount: count(code), replacedSocketId: null, replacedWasInCall: false };
  };

  /**
   * Removes a socket from its room (and the room's call).
   * Returns { code, seat, userCount, others, wasInCall } or null if it wasn't in one.
   */
  const leave = (socketId) => {
    const meta = sockets.get(socketId);
    if (!meta) return null;
    const wasInCall = Boolean(leaveCall(socketId, meta.code));
    sockets.delete(socketId);
    const seats = rooms.get(meta.code);
    if (seats && seats[meta.seat - 1]?.socketId === socketId) seats[meta.seat - 1] = null;
    const userCount = count(meta.code);
    if (userCount === 0) rooms.delete(meta.code);
    return {
      code: meta.code,
      seat: meta.seat,
      userCount,
      others: members(meta.code).map((m) => m.socketId),
      wasInCall,
    };
  };

  const occupiedCodes = () => [...rooms.keys()].filter((code) => count(code) > 0);

  return {
    maxSize,
    join,
    leave,
    count,
    roomOf,
    seatOf,
    members,
    othersOf,
    sameRoom,
    occupiedCodes,
    joinCall,
    leaveCall,
    callMembers,
    inCall,
  };
};

module.exports = { createPresence, DEFAULT_MAX_SIZE };
