import { RTC_CONFIG } from '../config';
import { randomId } from '../ids';
import { AUDIO_ENCODING, encodingFor, startBitrateKbps, withFilmAudio, withStartBitrate } from './quality';

// A viewer that hasn't connected by now isn't going to.
const CONNECT_TIMEOUT_MS = 20000;

const live = (track) => track.readyState === 'live';

/**
 * Streams the sharer's player to one viewer, scaled down to the quality they chose.
 * The picture and sound go as media tracks; the film's position, duration and paused state
 * go over a small data channel so the viewer's controls show the film's time.
 */
export class LiveHost {
  constructor({ viewer, fileId, quality, stream, sourceHeight, signal, onOpen, onEnd }) {
    this.viewer = viewer;
    this.fileId = fileId;
    this.quality = quality;
    this.stream = stream;
    this.sourceHeight = sourceHeight;
    this.signal = signal;
    this.onOpen = onOpen;
    this.onEnd = onEnd;
    this.sid = randomId(8);
    this.pendingIce = [];
    this.closed = false;
  }

  async start() {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.pc = pc;
    pc.onicecandidate = ({ candidate }) => {
      if (candidate && !this.closed) this.signal('live-ice', { sid: this.sid, role: 'host', candidate: candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (this.closed) return;
      if (pc.connectionState === 'connected') clearTimeout(this.connectTimer);
      if (['failed', 'closed'].includes(pc.connectionState)) this.end('failed');
    };
    this.connectTimer = setTimeout(() => {
      if (!this.closed && pc.connectionState !== 'connected') this.end('failed');
    }, CONNECT_TIMEOUT_MS);

    const channel = pc.createDataChannel('wp-live', { ordered: true });
    this.channel = channel;
    channel.onopen = () => this.onOpen?.(this);

    const [video] = this.stream.getVideoTracks().filter(live);
    if (!video) throw new Error('Nothing to stream yet');
    try {
      video.contentHint = 'motion'; // a film: keep it smooth rather than sharp when bandwidth dips
    } catch { /* not supported */ }
    this.videoSender = pc.addTransceiver(video, {
      direction: 'sendonly',
      streams: [this.stream],
      sendEncodings: [encodingFor(this.quality, this.sourceHeight)],
    }).sender;
    this.stream.getAudioTracks().filter(live).forEach((track) => {
      pc.addTransceiver(track, { direction: 'sendonly', streams: [this.stream], sendEncodings: [AUDIO_ENCODING] });
    });

    const offer = await pc.createOffer();
    if (this.closed) return;
    await pc.setLocalDescription({ type: 'offer', sdp: withFilmAudio(offer.sdp) });
    if (this.closed) return;
    this.signal('live-offer', { sid: this.sid, fileId: this.fileId, offer: pc.localDescription.toJSON() });
  }

  async handleAnswer(answer) {
    const pc = this.pc;
    if (this.closed || !pc || pc.signalingState !== 'have-local-offer') return;
    const sdp = withStartBitrate(withFilmAudio(answer.sdp), startBitrateKbps(this.quality));
    await pc.setRemoteDescription({ type: 'answer', sdp });
    await this.keepResolution();
    const queued = this.pendingIce.splice(0);
    for (const candidate of queued) await pc.addIceCandidate(candidate).catch(() => {});
  }

  async handleIce(candidate) {
    if (this.closed || !this.pc) return;
    if (!this.pc.remoteDescription) {
      if (this.pendingIce.length < 100) this.pendingIce.push(candidate);
      return;
    }
    await this.pc.addIceCandidate(candidate).catch(() => {});
  }

  /**
   * The viewer chose a picture size, so keep it: when bandwidth is short, lower the bitrate
   * and then the frame rate rather than the size. Left to itself the encoder opens smaller
   * and takes several seconds to climb back to the size chosen.
   */
  async keepResolution() {
    const sender = this.videoSender;
    if (!sender || this.closed) return;
    const params = sender.getParameters();
    if (params.degradationPreference === 'maintain-resolution') return;
    params.degradationPreference = 'maintain-resolution';
    await sender.setParameters(params).catch(() => { /* older browsers: the default applies */ });
  }

  /** The viewer picked another lower quality: re-scale in place, no reconnect. */
  async setQuality(quality, sourceHeight) {
    this.quality = quality;
    if (sourceHeight) this.sourceHeight = sourceHeight;
    const sender = this.videoSender;
    if (!sender || this.closed) return;
    const params = sender.getParameters();
    if (!params.encodings || !params.encodings.length) return; // not negotiated yet; start() used it
    Object.assign(params.encodings[0], encodingFor(quality, this.sourceHeight));
    await sender.setParameters(params).catch((err) => console.warn('Could not change the stream quality:', err));
  }

  sendState(state) {
    if (this.channel && this.channel.readyState === 'open') this.channel.send(JSON.stringify(state));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.connectTimer);
    try { this.channel?.close(); } catch { /* already closed */ }
    try { this.pc?.close(); } catch { /* already closed */ }
  }

  end(reason) {
    if (this.closed) return;
    this.close();
    this.onEnd?.(this, reason);
  }
}
