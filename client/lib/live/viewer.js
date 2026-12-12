import { RTC_CONFIG } from '../config';
import { withFilmAudio } from './quality';

/**
 * Receives the sharer's live stream: one MediaStream (picture and sound) plus the film's
 * state, which the host sends as { t, d, p, r, b, h }: position, duration, paused, rate,
 * buffering and the source's height.
 */
export class LiveViewer {
  constructor({ sid, host, fileId, signal, onStream, onState, onEnd }) {
    this.sid = sid;
    this.host = host;
    this.fileId = fileId;
    this.signal = signal;
    this.onStream = onStream;
    this.onState = onState;
    this.onEnd = onEnd;
    this.pendingIce = [];
    this.closed = false;
    this.stream = null;
  }

  async accept(offer) {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.pc = pc;
    pc.onicecandidate = ({ candidate }) => {
      if (candidate && !this.closed) this.signal('live-ice', { sid: this.sid, role: 'viewer', candidate: candidate.toJSON() });
    };
    pc.ontrack = ({ track, streams }) => {
      if (this.closed) return;
      const stream = streams[0] || this.stream || new MediaStream();
      if (!stream.getTracks().includes(track)) stream.addTrack(track);
      this.stream = stream;
      this.onStream?.(stream);
    };
    pc.ondatachannel = ({ channel }) => {
      channel.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        try {
          const s = JSON.parse(e.data);
          if (s && Number.isFinite(s.t)) this.onState?.(s);
        } catch { /* not ours */ }
      };
      channel.onclose = () => this.end('closed');
    };
    pc.onconnectionstatechange = () => {
      if (['failed', 'closed'].includes(pc.connectionState)) this.end('failed');
    };

    await pc.setRemoteDescription(offer);
    const queued = this.pendingIce.splice(0);
    for (const candidate of queued) await pc.addIceCandidate(candidate).catch(() => {});
    const answer = await pc.createAnswer();
    if (this.closed) return;
    await pc.setLocalDescription({ type: 'answer', sdp: withFilmAudio(answer.sdp) });
    if (this.closed) return;
    this.signal('live-answer', { sid: this.sid, answer: pc.localDescription.toJSON() });
  }

  async handleIce(candidate) {
    if (this.closed) return;
    if (!this.pc || !this.pc.remoteDescription) {
      if (this.pendingIce.length < 100) this.pendingIce.push(candidate);
      return;
    }
    await this.pc.addIceCandidate(candidate).catch(() => {});
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.pc?.close(); } catch { /* already closed */ }
  }

  end(reason) {
    if (this.closed) return;
    this.close();
    this.onEnd?.(this, reason);
  }
}
