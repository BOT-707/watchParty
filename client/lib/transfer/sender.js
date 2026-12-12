import { RTC_CONFIG } from '../config';
import { randomId } from '../ids';
import {
  BLOCK_SIZE, HEADER_BYTES, MAX_PIECE_BYTES, HIGH_WATER, LOW_WATER, MSG,
  blockCount, countSet, createRateMeter, encodePiece, nextUnset, rangesToBitmap,
} from './protocol';

const REPORT_INTERVAL_MS = 250;
const CLOSE_GRACE_MS = 500;

/**
 * Sends one local file to the partner over its own WebRTC data channel.
 *
 * Status: connecting -> waiting (channel open, waiting for the receiver's "have")
 *         -> sending -> complete. Or: error, declined (the receiver didn't want it),
 *         held (the receiver is watching a lower-quality stream instead, for now).
 */
export class FileSender {
  constructor({ file, meta, signal, onUpdate }) {
    this.file = file;
    this.meta = { ...meta, blockSize: BLOCK_SIZE };
    this.signal = signal;
    this.onUpdate = onUpdate;
    this.tid = randomId(8);
    this.totalBlocks = blockCount(meta.size);
    this.sent = new Uint8Array(this.totalBlocks);
    this.sentCount = 0;
    this.cursor = 0;
    this.needGeneration = 0;
    this.pieceSize = 16 * 1024 - HEADER_BYTES;
    this.pendingIce = [];
    this.drainWaiters = [];
    this.rate = createRateMeter();
    this.status = 'idle';
    this.error = null;
    this.closed = false;
    this.ready = false;
    this.pumping = false;
    this.held = false;
    this.lastReport = 0;
  }

  report(force = false) {
    const now = Date.now();
    if (!force && now - this.lastReport < REPORT_INTERVAL_MS) return;
    this.lastReport = now;
    this.onUpdate?.({
      status: this.status,
      progress: this.status === 'complete' ? 100 : Math.floor((this.sentCount / this.totalBlocks) * 100),
      bytesPerSec: this.status === 'sending' ? this.rate.bytesPerSecond() : 0,
      error: this.error,
    });
  }

  setStatus(status, error = null) {
    this.status = status;
    this.error = error;
    this.report(true);
  }

  async start() {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.pc = pc;
    pc.onicecandidate = ({ candidate }) => {
      if (candidate && !this.closed) {
        this.signal('file-rtc-ice', { tid: this.tid, role: 'sender', candidate: candidate.toJSON() });
      }
    };
    pc.onconnectionstatechange = () => {
      if (!this.closed && pc.connectionState === 'failed') this.fail("Couldn't connect to them");
    };

    const channel = pc.createDataChannel('wp-file', { ordered: true });
    this.channel = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = LOW_WATER;
    channel.onopen = () => this.onOpen();
    channel.onmessage = (e) => this.onMessage(e.data);
    channel.onbufferedamountlow = () => this.wakeDrainWaiters();
    channel.onclose = () => {
      this.wakeDrainWaiters();
      if (!this.closed && this.status !== 'complete') this.fail('The transfer was interrupted');
    };

    this.setStatus('connecting');
    const offer = await pc.createOffer();
    if (this.closed) return;
    await pc.setLocalDescription(offer);
    if (this.closed) return;
    this.signal('file-rtc-offer', { tid: this.tid, offer: pc.localDescription.toJSON() });
  }

  async handleAnswer(tid, answer) {
    if (tid !== this.tid || this.closed || !this.pc || this.pc.signalingState !== 'have-local-offer') return;
    await this.pc.setRemoteDescription(answer);
    const queued = this.pendingIce.splice(0);
    for (const candidate of queued) await this.pc.addIceCandidate(candidate).catch(() => {});
  }

  async handleIce(tid, candidate) {
    if (tid !== this.tid || this.closed || !this.pc) return;
    if (!this.pc.remoteDescription) {
      if (this.pendingIce.length < 100) this.pendingIce.push(candidate);
      return;
    }
    await this.pc.addIceCandidate(candidate).catch(() => {});
  }

  onOpen() {
    const max = this.pc?.sctp?.maxMessageSize;
    const limit = typeof max === 'number' && max > 0 ? max : 16 * 1024;
    this.pieceSize = Math.max(1024, Math.min(MAX_PIECE_BYTES, limit) - HEADER_BYTES);
    this.send({ type: MSG.META, ...this.meta });
    this.setStatus('waiting');
  }

  onMessage(data) {
    if (typeof data !== 'string') return;
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    switch (msg && msg.type) {
      case MSG.HAVE:
        this.sent = rangesToBitmap(msg.ranges, this.totalBlocks);
        this.sentCount = countSet(this.sent);
        this.ready = true;
        this.setStatus('sending');
        this.pump();
        break;
      case MSG.NEED: {
        const offset = Number(msg.offset);
        if (Number.isFinite(offset) && offset >= 0 && offset < this.meta.size) {
          this.cursor = Math.floor(offset / BLOCK_SIZE);
          this.needGeneration += 1;
          this.pump();
        }
        break;
      }
      case MSG.RESEND:
        if (Array.isArray(msg.blocks)) {
          msg.blocks.slice(0, 100000).forEach((b) => {
            if (Number.isInteger(b) && b >= 0 && b < this.totalBlocks && this.sent[b]) {
              this.sent[b] = 0;
              this.sentCount -= 1;
            }
          });
          this.pump();
        }
        break;
      case MSG.CANCEL:
      case MSG.REJECT:
        this.closeNow();
        this.setStatus('declined');
        break;
      case MSG.HOLD:
        this.held = true;
        if (this.status === 'sending' || this.status === 'waiting') this.setStatus('held');
        break;
      case MSG.RESUME:
        this.held = false;
        if (this.status === 'held') this.setStatus('sending');
        this.pump();
        break;
      default:
        break;
    }
  }

  send(obj) {
    if (this.channel && this.channel.readyState === 'open') this.channel.send(JSON.stringify(obj));
  }

  waitForDrain() {
    return new Promise((resolve) => this.drainWaiters.push(resolve));
  }

  wakeDrainWaiters() {
    this.drainWaiters.splice(0).forEach((resolve) => resolve());
  }

  async pump() {
    if (this.pumping || this.closed || !this.ready || this.held) return;
    this.pumping = true;
    try {
      for (;;) {
        if (this.closed) return;
        if (this.held) {
          this.setStatus('held');
          return;
        }
        const index = nextUnset(this.sent, this.cursor);
        if (index === -1) {
          this.send({ type: MSG.DONE });
          this.setStatus('complete');
          return;
        }
        if (this.status !== 'sending') this.setStatus('sending');

        const generation = this.needGeneration;
        const start = index * BLOCK_SIZE;
        const end = Math.min(this.meta.size, start + BLOCK_SIZE);
        const bytes = new Uint8Array(await this.file.slice(start, end).arrayBuffer());

        for (let off = 0; off < bytes.length; off += this.pieceSize) {
          while (this.channel.bufferedAmount > HIGH_WATER) {
            await this.waitForDrain();
            if (this.closed) return;
          }
          if (this.closed || this.channel.readyState !== 'open') return;
          const piece = bytes.subarray(off, Math.min(bytes.length, off + this.pieceSize));
          this.channel.send(encodePiece(start + off, piece));
          this.rate.add(piece.length);
        }

        if (!this.sent[index]) {
          this.sent[index] = 1;
          this.sentCount += 1;
        }
        // A "need" that arrived mid-block has already moved the cursor; keep it there.
        if (this.needGeneration === generation) this.cursor = index + 1;
        this.report();
      }
    } catch (err) {
      if (!this.closed) this.fail((err && err.message) || 'Could not read the file');
    } finally {
      this.pumping = false;
    }
  }

  fail(message) {
    this.closeNow();
    this.setStatus('error', message);
  }

  /** Stops immediately. */
  closeNow() {
    if (this.closed) return;
    this.closed = true;
    this.wakeDrainWaiters();
    try { this.channel?.close(); } catch { /* already closed */ }
    try { this.pc?.close(); } catch { /* already closed */ }
  }

  /** Tells the receiver the file was removed, then closes. */
  cancel() {
    if (this.closed) return;
    this.send({ type: MSG.CANCEL });
    this.closed = true;
    this.wakeDrainWaiters();
    const channel = this.channel;
    const pc = this.pc;
    setTimeout(() => {
      try { channel?.close(); } catch { /* already closed */ }
      try { pc?.close(); } catch { /* already closed */ }
    }, CLOSE_GRACE_MS);
  }
}
