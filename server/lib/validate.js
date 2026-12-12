/**
 * Input validation for anything that arrives from a client.
 * Every helper returns a clean value or null; none of them throw.
 */

const ROOM_CODE_RE = /^\d{5}$/;
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const TRANSFER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const MAX_SDP_LENGTH = 100 * 1024;
const MAX_CANDIDATE_LENGTH = 2048;
const MAX_MEDIA_TIME = 10 * 24 * 60 * 60; // 10 days, in seconds
const MAX_CHAT_LENGTH = 500;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const roomCode = (v) => (typeof v === 'string' && ROOM_CODE_RE.test(v) ? v : null);

const clientId = (v) => (typeof v === 'string' && CLIENT_ID_RE.test(v) ? v : null);

const transferId = (v) => (typeof v === 'string' && TRANSFER_ID_RE.test(v) ? v : null);

const finiteNumber = (v, min = -Infinity, max = Infinity) =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;

const mediaTime = (v) => finiteNumber(v, 0, MAX_MEDIA_TIME);

const timestamp = (v) => finiteNumber(v, 0, 8.64e15);

const playbackRate = (v) => finiteNumber(v, 0.25, 4);

const chatMessage = (v) => {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  if (!trimmed || trimmed.length > MAX_CHAT_LENGTH) return null;
  return trimmed;
};

const sessionDescription = (v, expectedType) => {
  if (!isPlainObject(v)) return null;
  if (v.type !== expectedType) return null;
  if (typeof v.sdp !== 'string' || v.sdp.length === 0 || v.sdp.length > MAX_SDP_LENGTH) return null;
  return { type: v.type, sdp: v.sdp };
};

const iceCandidate = (v) => {
  if (!isPlainObject(v)) return null;
  if (typeof v.candidate !== 'string' || v.candidate.length > MAX_CANDIDATE_LENGTH) return null;
  const out = { candidate: v.candidate };
  if (typeof v.sdpMid === 'string' && v.sdpMid.length <= 64) out.sdpMid = v.sdpMid;
  else if (v.sdpMid === null) out.sdpMid = null;
  const idx = finiteNumber(v.sdpMLineIndex, 0, 64);
  if (idx !== null) out.sdpMLineIndex = idx;
  else if (v.sdpMLineIndex === null) out.sdpMLineIndex = null;
  if (typeof v.usernameFragment === 'string' && v.usernameFragment.length <= 256) {
    out.usernameFragment = v.usernameFragment;
  }
  return out;
};

const oneOf = (v, allowed) => (allowed.includes(v) ? v : null);

module.exports = {
  MAX_CHAT_LENGTH,
  isPlainObject,
  roomCode,
  clientId,
  transferId,
  finiteNumber,
  mediaTime,
  timestamp,
  playbackRate,
  chatMessage,
  sessionDescription,
  iceCandidate,
  oneOf,
};
