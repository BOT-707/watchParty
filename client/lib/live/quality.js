/**
 * Lower qualities for viewers. "Original" is the file itself, sent block by block. The
 * others are a live stream of the sharer's player, scaled down and encoded on the fly by
 * their browser, one stream per viewer.
 */

export const QUALITIES = [
  { id: 'original', label: 'Original' },
  { id: '1080p', label: '1080p', height: 1080, maxBitrate: 6_000_000 },
  { id: '720p', label: '720p', height: 720, maxBitrate: 3_000_000 },
  { id: '480p', label: '480p', height: 480, maxBitrate: 1_200_000 },
];

const BY_ID = new Map(QUALITIES.map((q) => [q.id, q]));
const STORAGE_KEY = 'wp-quality';
const AUDIO_BITRATE = 160_000;

export const isLiveQuality = (id) => Boolean(BY_ID.get(id)?.height);
export const qualityLabel = (id) => BY_ID.get(id)?.label || 'Original';

/** Lower qualities that make sense for a source this tall (all of them while it's unknown). */
export const qualitiesFor = (sourceHeight) =>
  QUALITIES.filter((q) => !q.height || !sourceHeight || q.height < sourceHeight - 8);

/** The quality this browser last chose, so a phone on a slow connection keeps its choice. */
export const loadQuality = () => {
  try {
    const id = window.localStorage.getItem(STORAGE_KEY);
    return BY_ID.has(id) ? id : 'original';
  } catch {
    return 'original';
  }
};

export const saveQuality = (id) => {
  try {
    window.localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Private mode: the choice lasts for this visit only.
  }
};

/** Can this browser stream a playing <video>? (Chrome and Edge can; Safari and Firefox can't yet.) */
export const canStreamVideo = (el) => Boolean(el && typeof el.captureStream === 'function');

/** Encoder settings for one viewer: scale the source down to the quality's height. */
export const encodingFor = (id, sourceHeight) => {
  const q = BY_ID.get(id) || BY_ID.get('720p');
  const height = sourceHeight > 0 ? sourceHeight : q.height;
  return { scaleResolutionDownBy: Math.max(1, height / q.height), maxBitrate: q.maxBitrate };
};

// Start at the quality's full bitrate: below it, the encoder opens at a smaller picture and
// takes several seconds to work its way back up (480p needs about 1 Mbps to start at 480 rows).
export const startBitrateKbps = (id) => Math.round((BY_ID.get(id) || BY_ID.get('720p')).maxBitrate / 1000);

// ── SDP adjustments ───────────────────────────────────────────────
// Browsers set up WebRTC audio for voices: mono at a low bitrate. A film needs stereo, and
// the picture should start near the chosen quality rather than climb up from a blur.

const mapPayloads = (sdp, kind, codecRe, edit) => {
  const lines = sdp.split('\r\n');
  const payloads = new Set();
  let section = '';
  lines.forEach((line) => {
    if (line.startsWith('m=')) section = line.slice(2, line.indexOf(' '));
    const m = section === kind && line.match(/^a=rtpmap:(\d+) ([^/]+)\//);
    if (m && codecRe.test(m[2])) payloads.add(m[1]);
  });
  if (!payloads.size) return sdp;
  const out = [];
  lines.forEach((line) => {
    const fmtp = line.match(/^a=fmtp:(\d+) (.*)$/);
    if (fmtp && payloads.has(fmtp[1])) {
      out.push(`a=fmtp:${fmtp[1]} ${edit(fmtp[2])}`);
      return;
    }
    out.push(line);
    const rtpmap = line.match(/^a=rtpmap:(\d+) /);
    if (rtpmap && payloads.has(rtpmap[1]) && !lines.some((l) => l.startsWith(`a=fmtp:${rtpmap[1]} `))) {
      out.push(`a=fmtp:${rtpmap[1]} ${edit('')}`);
    }
  });
  return out.join('\r\n');
};

const setParams = (params, extra) => {
  const map = new Map(params.split(';').map((p) => p.trim()).filter(Boolean).map((p) => {
    const i = p.indexOf('=');
    return i === -1 ? [p, ''] : [p.slice(0, i), p.slice(i + 1)];
  }));
  Object.entries(extra).forEach(([k, v]) => map.set(k, String(v)));
  return [...map].map(([k, v]) => (v === '' ? k : `${k}=${v}`)).join(';');
};

export const withFilmAudio = (sdp) =>
  mapPayloads(sdp, 'audio', /^opus$/i, (params) =>
    setParams(params, { stereo: 1, 'sprop-stereo': 1, maxaveragebitrate: AUDIO_BITRATE }));

export const withStartBitrate = (sdp, kbps) =>
  mapPayloads(sdp, 'video', /^(VP8|VP9|H264|AV1)$/i, (params) =>
    setParams(params, { 'x-google-start-bitrate': kbps }));

export const AUDIO_ENCODING = { maxBitrate: AUDIO_BITRATE };
