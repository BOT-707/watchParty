/**
 * Peer-to-peer file transfer protocol (shared by sender and receiver).
 *
 * The file is cut into 1 MB blocks. The sender sends blocks in order, but the receiver
 * can ask it to jump ahead ("need") when the viewer seeks somewhere that hasn't arrived
 * yet. Each binary message is one piece of a block: 8 bytes of file offset followed by
 * the data, so pieces are self-describing.
 *
 *   sender  -> receiver  {type:'meta', fileId, name, size, mimeType, blockSize, chosenAt}
 *   receiver -> sender   {type:'have', ranges:[[firstBlock, endBlock), ...]}   blocks already stored
 *   sender  -> receiver  binary pieces
 *   receiver -> sender   {type:'need', offset}       please send from here next
 *   sender  -> receiver  {type:'done'}               every block has been sent
 *   receiver -> sender   {type:'resend', blocks:[]}  blocks that never arrived
 *   either way           {type:'cancel'}             stop; the file was removed
 *   receiver -> sender   {type:'reject'}             not wanted (the receiver chose its own file)
 *   receiver -> sender   {type:'hold'}               pause: they're watching a lower-quality stream
 *   receiver -> sender   {type:'resume'}             carry on sending
 */

export const BLOCK_SIZE = 1024 * 1024;
export const HEADER_BYTES = 8;
export const MAX_PIECE_BYTES = 64 * 1024;
export const HIGH_WATER = 1024 * 1024;
export const LOW_WATER = 256 * 1024;
export const MAX_FILE_SIZE = 8 * 1024 * 1024 * 1024;
export const STREAM_PREFIX = '/__wp_stream/';

export const MSG = {
  META: 'meta',
  HAVE: 'have',
  NEED: 'need',
  DONE: 'done',
  RESEND: 'resend',
  CANCEL: 'cancel',
  REJECT: 'reject',
  HOLD: 'hold',
  RESUME: 'resume',
};

// ── Framing ─────────────────────────────────────────────────────────
export const encodePiece = (offset, bytes) => {
  const out = new Uint8Array(HEADER_BYTES + bytes.length);
  new DataView(out.buffer).setFloat64(0, offset);
  out.set(bytes, HEADER_BYTES);
  return out;
};

export const decodePiece = (buffer) => {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength <= HEADER_BYTES) return null;
  const offset = new DataView(buffer).getFloat64(0);
  if (!Number.isInteger(offset) || offset < 0) return null;
  return { offset, bytes: new Uint8Array(buffer, HEADER_BYTES) };
};

// ── Blocks and ranges ───────────────────────────────────────────────
export const blockCount = (size, blockSize = BLOCK_SIZE) => Math.max(1, Math.ceil(size / blockSize));

export const blockLength = (index, size, blockSize = BLOCK_SIZE) =>
  Math.max(0, Math.min(blockSize, size - index * blockSize));

export const countSet = (bits) => {
  let n = 0;
  for (let i = 0; i < bits.length; i += 1) n += bits[i] ? 1 : 0;
  return n;
};

/** [[start, end), ...] runs of set entries. */
export const bitmapToRanges = (bits) => {
  const ranges = [];
  let start = -1;
  for (let i = 0; i <= bits.length; i += 1) {
    const set = i < bits.length && bits[i];
    if (set && start < 0) start = i;
    if (!set && start >= 0) {
      ranges.push([start, i]);
      start = -1;
    }
  }
  return ranges;
};

export const rangesToBitmap = (ranges, length) => {
  const bits = new Uint8Array(length);
  if (!Array.isArray(ranges)) return bits;
  for (const range of ranges.slice(0, 100000)) {
    if (!Array.isArray(range)) continue;
    const start = Math.max(0, Math.floor(Number(range[0])));
    const end = Math.min(length, Math.floor(Number(range[1])));
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    for (let i = start; i < end; i += 1) bits[i] = 1;
  }
  return bits;
};

/** First unset index at or after `from`, wrapping round to the start; -1 if all set. */
export const nextUnset = (bits, from = 0) => {
  const n = bits.length;
  if (n === 0) return -1;
  const begin = Math.min(Math.max(0, from), n - 1);
  for (let i = begin; i < n; i += 1) if (!bits[i]) return i;
  for (let i = 0; i < begin; i += 1) if (!bits[i]) return i;
  return -1;
};

/** Received block runs as [startFraction, endFraction] of the file, for drawing a seek bar. */
export const rangesAsFractions = (bits, size, blockSize = BLOCK_SIZE) =>
  bitmapToRanges(bits).map(([s, e]) => [
    Math.min(1, (s * blockSize) / size),
    Math.min(1, (e * blockSize) / size),
  ]);

// ── File identity ───────────────────────────────────────────────────
const fnv1a = (str, seed) => {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
};

/**
 * Same file (name, size, modified time) -> same id on both sides, so a receiver that
 * refreshes or reconnects can keep what it already downloaded.
 */
export const computeFileId = (file) => {
  const key = `${file.name}|${file.size}|${file.lastModified}`;
  return fnv1a(key, 0x811c9dc5) + fnv1a(key, 0x01234567);
};

export const streamUrlFor = (fileId, name) =>
  `${STREAM_PREFIX}${fileId}/${encodeURIComponent(name || 'media')}`;

const FILE_ID_RE = /^[a-f0-9]{8,64}$/;
const MIME_RE = /^[a-z]+\/[a-z0-9.+-]+$/i;

/** Validates a meta message from the partner; returns a clean copy or null. */
export const sanitizeMeta = (msg) => {
  if (!msg || typeof msg !== 'object') return null;
  const { fileId, name, size, mimeType, blockSize, chosenAt } = msg;
  if (typeof fileId !== 'string' || !FILE_ID_RE.test(fileId)) return null;
  if (!Number.isInteger(size) || size <= 0 || size > MAX_FILE_SIZE) return null;
  if (blockSize !== BLOCK_SIZE) return null;
  return {
    fileId,
    name: typeof name === 'string' && name ? name.slice(0, 255) : 'media',
    size,
    mimeType: typeof mimeType === 'string' && MIME_RE.test(mimeType) ? mimeType : 'application/octet-stream',
    blockSize,
    chosenAt: Number.isFinite(chosenAt) ? chosenAt : 0,
  };
};

// ── Throughput ──────────────────────────────────────────────────────
export const createRateMeter = (windowMs = 2000, bucketMs = 250) => {
  const buckets = [];
  return {
    add(bytes) {
      const slot = Math.floor(Date.now() / bucketMs);
      const last = buckets[buckets.length - 1];
      if (last && last.slot === slot) last.bytes += bytes;
      else buckets.push({ slot, bytes });
      if (buckets.length > 64) buckets.shift();
    },
    bytesPerSecond() {
      const oldest = Math.floor((Date.now() - windowMs) / bucketMs);
      while (buckets.length && buckets[0].slot < oldest) buckets.shift();
      const total = buckets.reduce((sum, b) => sum + b.bytes, 0);
      return Math.round(total / (windowMs / 1000));
    },
  };
};
