import { RTC_CONFIG } from '../config';
import { MSG, bitmapToRanges, createRateMeter, decodePiece, sanitizeMeta } from './protocol';

const REPORT_INTERVAL_MS = 250;
const NEED_REPEAT_MS = 1500;
const CLOSE_GRACE_MS = 500;

/**
 * Receives a file the partner is sending. Storage is provided by the caller
 * (openStore), so a reconnecting sender can resume into the same store.
 *
 * Status: connecting -> receiving -> complete. Or: paused (sender went away), error.
 */
export class FileReceiver {
  constructor({ tid, signal, openStore, shouldAccept, onMeta, onUpdate, onCancel }) {
    this.tid = tid;
    this.signal = signal;
    this.openStore = openStore;
    this.shouldAccept = shouldAccept;
    this.onMeta = onMeta;
    this.onUpdate = onUpdate;
    this.onCancel = onCancel;
    this.pendingIce = [];
    this.partial = new Map(); // block index -> { buf, got }
    this.writing = new Set();
    this.rate = createRateMeter();
    this.lastNeed = { block: -1, at: 0 };
    this.lastReport = 0;
    this.closed = false;
    this.store = null;
    this.meta = null;
    this.ready = null;
    this.hold = false;
    this.status = 'connecting';
  }

  /** Pause or resume the transfer (pausing while its owner watches a lower-quality stream). */
  setHold(hold) {
    if (this.hold === hold) return;
    this.hold = hold;
    // Before the file info is handled, prepare() sends it along with what we already have.
    if (this.store && !this.closed) this.send({ type: hold ? MSG.HOLD : MSG.RESUME });
  }

  async accept(offer) {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.pc = pc;
    pc.onicecandidate = ({ candidate }) => {
      if (candidate && !this.closed) {
        this.signal('file-rtc-ice', { tid: this.tid, role: 'receiver', candidate: candidate.toJSON() });
      }
    };
    pc.ondatachannel = ({ channel }) => this.attach(channel);
    pc.onconnectionstatechange = () => {
      if (!this.closed && ['failed', 'closed'].includes(pc.connectionState)) this.interrupted();
    };
    await pc.setRemoteDescription(offer);
    const queued = this.pendingIce.splice(0);
    for (const candidate of queued) await pc.addIceCandidate(candidate).catch(() => {});
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    if (this.closed) return;
    this.signal('file-rtc-answer', { tid: this.tid, answer: pc.localDescription.toJSON() });
  }

  async handleIce(tid, candidate) {
    if (tid !== this.tid || this.closed) return;
    if (!this.pc || !this.pc.remoteDescription) {
      if (this.pendingIce.length < 100) this.pendingIce.push(candidate);
      return;
    }
    await this.pc.addIceCandidate(candidate).catch(() => {});
  }

  attach(channel) {
    this.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.onmessage = (e) => this.onMessage(e.data);
    channel.onclose = () => {
      if (!this.closed) this.interrupted();
    };
  }

  send(obj) {
    if (this.channel && this.channel.readyState === 'open') this.channel.send(JSON.stringify(obj));
  }

  onMessage(data) {
    if (typeof data !== 'string') {
      if (data instanceof ArrayBuffer) this.onPiece(data);
      return;
    }
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    switch (msg && msg.type) {
      case MSG.META: {
        const meta = sanitizeMeta(msg);
        if (!meta) return;
        if (this.shouldAccept && !this.shouldAccept(meta)) {
          this.send({ type: MSG.REJECT });
          this.close();
          return;
        }
        this.ready = this.prepare(meta).catch((err) => {
          console.error('Could not prepare storage for the incoming file:', err);
          this.setStatus('error');
        });
        break;
      }
      case MSG.DONE:
        Promise.resolve(this.ready).then(() => this.requestMissing());
        break;
      case MSG.CANCEL:
        this.close();
        this.onCancel?.(this.meta);
        break;
      default:
        break;
    }
  }

  async prepare(meta) {
    this.meta = meta;
    const store = await this.openStore(meta);
    if (this.closed) return;
    this.store = store;
    this.send({ type: MSG.HAVE, ranges: bitmapToRanges(store.have) });
    if (this.hold) this.send({ type: MSG.HOLD });
    this.status = store.isComplete ? 'complete' : 'receiving';
    this.onMeta?.(meta, store);
    this.report(true);
  }

  onPiece(buffer) {
    const store = this.store;
    if (!store || store.destroyed) return;
    const piece = decodePiece(buffer);
    if (!piece) return;
    const index = Math.floor(piece.offset / store.blockSize);
    if (index >= store.totalBlocks || store.has(index) || this.writing.has(index)) return;
    const length = store.blockLength(index);
    const rel = piece.offset - index * store.blockSize;
    if (rel + piece.bytes.length > length) return;

    let partial = this.partial.get(index);
    if (!partial) {
      partial = { buf: new Uint8Array(length), got: 0 };
      this.partial.set(index, partial);
    }
    partial.buf.set(piece.bytes, rel);
    partial.got += piece.bytes.length;
    this.rate.add(piece.bytes.length);

    if (partial.got >= length) {
      this.partial.delete(index);
      this.writing.add(index);
      store
        .put(index, partial.buf)
        .catch((err) => console.warn(`Could not store block ${index}:`, err))
        .finally(() => {
          this.writing.delete(index);
          if (store.isComplete) this.setStatus('complete');
          else this.report();
        });
    } else {
      this.report();
    }
  }

  /** After the sender says it's done, ask again for anything that never arrived. */
  requestMissing() {
    const store = this.store;
    if (!store || this.closed) return;
    if (store.isComplete) {
      this.setStatus('complete');
      return;
    }
    const missing = [];
    for (let i = 0; i < store.totalBlocks; i += 1) {
      if (!store.has(i) && !this.partial.has(i) && !this.writing.has(i)) missing.push(i);
    }
    if (missing.length) this.send({ type: MSG.RESEND, blocks: missing.slice(0, 100000) });
  }

  /** The player needs data at `offset` that hasn't arrived: ask the sender to jump there. */
  requestFrom(offset) {
    if (!this.store || this.closed) return;
    const block = Math.floor(offset / this.store.blockSize);
    const now = Date.now();
    if (this.lastNeed.block === block && now - this.lastNeed.at < NEED_REPEAT_MS) return;
    this.lastNeed = { block, at: now };
    this.send({ type: MSG.NEED, offset });
  }

  setStatus(status) {
    this.status = status;
    this.report(true);
  }

  report(force = false) {
    const now = Date.now();
    if (!force && now - this.lastReport < REPORT_INTERVAL_MS) return;
    this.lastReport = now;
    const store = this.store;
    this.onUpdate?.({
      status: this.status,
      progress: store ? Math.floor((store.haveCount / store.totalBlocks) * 100) : 0,
      bytesPerSec: this.status === 'receiving' ? this.rate.bytesPerSecond() : 0,
      ranges: store ? store.fractions() : [],
      storage: store ? store.storage : null,
    });
  }

  interrupted() {
    this.close();
    if (this.store && this.store.isComplete) this.setStatus('complete');
    else this.setStatus('paused');
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.channel?.close(); } catch { /* already closed */ }
    try { this.pc?.close(); } catch { /* already closed */ }
  }

  /** Tells the sender to stop (we don't want this file any more), then closes. */
  cancel() {
    if (this.closed) return;
    this.send({ type: MSG.CANCEL });
    this.closed = true;
    const channel = this.channel;
    const pc = this.pc;
    setTimeout(() => {
      try { channel?.close(); } catch { /* already closed */ }
      try { pc?.close(); } catch { /* already closed */ }
    }, CLOSE_GRACE_MS);
  }
}
