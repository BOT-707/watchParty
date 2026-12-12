/**
 * useLiveStream: lower-quality viewing (1080p, 720p, 480p).
 *
 * The person sharing a file ("host") can stream their player to a viewer instead of the
 * file itself: their browser captures the playing video and encodes it at the viewer's
 * quality, one stream per viewer. The viewer then watches that stream and pauses the file
 * transfer, so a slow connection or a weak phone only handles what it asked for.
 *
 * Viewer: `watch` = { fileId, from, quality } while a lower quality is wanted for the
 * room's file (`from` is the sharer). Returns `view` = { status, quality, stream, state },
 * status 'idle' | 'connecting' | 'live'. If the sharer can't stream (their browser can't, or
 * it keeps failing), `onFallback(reason)` is called and the page goes back to the original.
 *
 * Host: `localFileId` is our own file while it plays as video, `mediaElementRef` its
 * <video>. Returns `hosting`, the number of people watching our stream.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { LiveHost } from '../lib/live/host';
import { LiveViewer } from '../lib/live/viewer';
import { canStreamVideo, isLiveQuality } from '../lib/live/quality';

const TRACK_WAIT_MS = 8000;
const STATE_EVERY_MS = 1000;
// Each attempt gets this long to come up; after the last one we give up and go back.
const ATTEMPT_MS = 12000;
const MAX_ATTEMPTS = 3;

export const IDLE_VIEW = { status: 'idle', quality: 'original', stream: null, state: null };

const stateOf = (el) => ({
  t: el.currentTime,
  d: Number.isFinite(el.duration) ? el.duration : 0,
  p: el.paused,
  r: el.playbackRate,
  b: !el.paused && el.readyState < 3,
  h: el.videoHeight || 0,
});

/** The stream's live video track, waiting a moment for one if the file is still loading. */
const videoTrackOf = (stream) => new Promise((resolve) => {
  const find = () => stream.getVideoTracks().find((t) => t.readyState === 'live');
  const now = find();
  if (now) {
    resolve(now);
    return;
  }
  const onAdd = () => {
    const t = find();
    if (!t) return;
    cleanup();
    resolve(t);
  };
  const timer = setTimeout(() => {
    cleanup();
    resolve(null);
  }, TRACK_WAIT_MS);
  function cleanup() {
    clearTimeout(timer);
    stream.removeEventListener('addtrack', onAdd);
  }
  stream.addEventListener('addtrack', onAdd);
});

export const useLiveStream = ({ socket, selfId, peers, localFileId, mediaElementRef, watch, onFallback }) => {
  const socketRef = useRef(socket);
  socketRef.current = socket;
  const emit = useCallback((event, payload) => {
    const s = socketRef.current;
    if (s && s.connected) s.emit(event, payload);
  }, []);

  // ── Hosting ─────────────────────────────────────────────────────
  const [hosting, setHosting] = useState(0);
  const hosts = useRef(new Map()); // viewer socket id -> LiveHost, or null while one starts
  const wants = useRef(new Map()); // viewer socket id -> latest { fileId, quality } they asked for
  const capture = useRef({ el: null, src: '', stream: null });
  const localRef = useRef(localFileId);
  localRef.current = localFileId;

  const publishHosting = useCallback(() => setHosting([...hosts.current.values()].filter(Boolean).length), []);

  const closeHost = useCallback((viewer) => {
    if (!hosts.current.has(viewer)) return;
    const host = hosts.current.get(viewer);
    hosts.current.delete(viewer);
    host?.close();
    publishHosting();
  }, [publishHosting]);

  const closeAllHosts = useCallback(() => {
    hosts.current.forEach((host) => host?.close());
    hosts.current.clear();
    wants.current.clear();
    publishHosting();
  }, [publishHosting]);

  // One capture of the player serves every viewer. A new film in the same <video> needs a
  // new one: the old capture's tracks stay "live" but no longer carry pictures.
  const captureOf = (el) => {
    const c = capture.current;
    const src = el.currentSrc || el.src;
    const usable = c.el === el && c.src === src && c.stream && c.stream.getTracks().some((t) => t.readyState === 'live');
    if (!usable) {
      c.stream?.getTracks().forEach((t) => t.stop());
      capture.current = { el, src, stream: el.captureStream() };
    }
    return capture.current.stream;
  };

  const onRequest = useCallback(async ({ fromSocketId: viewer, fileId, quality } = {}) => {
    if (!viewer || !fileId) return;
    wants.current.set(viewer, { fileId, quality });
    if (!isLiveQuality(quality)) {
      wants.current.delete(viewer);
      closeHost(viewer);
      return;
    }
    const refuse = (reason) => {
      wants.current.delete(viewer);
      emit('live-refused', { to: viewer, fileId, reason });
    };
    const el = mediaElementRef.current;
    if (!localRef.current || localRef.current !== fileId || !el) {
      refuse('not-sharing');
      return;
    }
    if (!canStreamVideo(el)) {
      refuse('unsupported');
      return;
    }
    const existing = hosts.current.get(viewer);
    if (existing === null) return; // already starting one; it will use the latest quality
    if (existing && existing.fileId === fileId) {
      existing.setQuality(quality, el.videoHeight);
      return;
    }
    if (existing) closeHost(viewer);

    hosts.current.set(viewer, null);
    let track = null;
    let stream = null;
    try {
      stream = captureOf(el);
      track = await videoTrackOf(stream);
    } catch (err) {
      console.warn('Could not capture the player:', err);
    }
    const want = wants.current.get(viewer);
    if (hosts.current.get(viewer) !== null) return; // closed or replaced while we waited
    hosts.current.delete(viewer);
    if (!want || !isLiveQuality(want.quality) || want.fileId !== localRef.current) return;
    if (!track) {
      refuse('failed');
      return;
    }

    const host = new LiveHost({
      viewer,
      fileId,
      quality: want.quality,
      stream,
      sourceHeight: el.videoHeight,
      signal: (event, payload) => emit(event, { ...payload, to: viewer }),
      onOpen: (h) => h.sendState(stateOf(el)),
      onEnd: (h) => {
        if (hosts.current.get(viewer) !== h) return;
        hosts.current.delete(viewer);
        publishHosting();
      },
    });
    hosts.current.set(viewer, host);
    publishHosting();
    host.start().catch((err) => {
      console.warn('Could not start the stream:', err);
      if (hosts.current.get(viewer) === host) refuse('failed');
      host.end('failed');
    });
  }, [emit, closeHost, publishHosting, mediaElementRef]);

  // Our file changed or stopped, or we reconnected: every stream belonged to the old one.
  useEffect(() => {
    closeAllHosts();
  }, [localFileId, selfId, closeAllHosts]);

  // People who left don't need their streams.
  const peersKey = peers.join(',');
  useEffect(() => {
    const present = new Set(peersKey ? peersKey.split(',') : []);
    [...hosts.current.keys()].forEach((viewer) => {
      if (!present.has(viewer)) {
        wants.current.delete(viewer);
        closeHost(viewer);
      }
    });
  }, [peersKey, closeHost]);

  // Keep viewers' clocks right: on every play, pause, seek or speed change, and every second.
  const streaming = hosting > 0;
  useEffect(() => {
    const el = mediaElementRef.current;
    if (!streaming || !el) return undefined;
    const send = () => {
      const s = stateOf(el);
      hosts.current.forEach((host) => host?.sendState(s));
    };
    const events = ['play', 'pause', 'seeked', 'ratechange', 'waiting', 'playing', 'durationchange'];
    events.forEach((e) => el.addEventListener(e, send));
    const timer = setInterval(send, STATE_EVERY_MS);
    send();
    return () => {
      events.forEach((e) => el.removeEventListener(e, send));
      clearInterval(timer);
    };
  }, [streaming, localFileId, mediaElementRef]);

  // ── Watching ────────────────────────────────────────────────────
  const [view, setView] = useState(IDLE_VIEW);
  const viewer = useRef(null); // LiveViewer
  const watchRef = useRef(watch);
  watchRef.current = watch;
  const fallbackRef = useRef(onFallback);
  fallbackRef.current = onFallback;
  const attempt = useRef({ count: 0, timer: null });
  const target = watch ? `${watch.fileId}|${watch.from}` : '';
  const quality = watch ? watch.quality : 'original';

  const closeViewer = useCallback(() => {
    viewer.current?.close();
    viewer.current = null;
  }, []);

  const giveUp = useCallback((reason) => {
    clearTimeout(attempt.current.timer);
    closeViewer();
    setView(IDLE_VIEW);
    fallbackRef.current?.(reason);
  }, [closeViewer]);

  /** Ask the sharer for the stream, and try again if it doesn't come up in time. */
  const request = useCallback(() => {
    const w = watchRef.current;
    if (!w) return;
    clearTimeout(attempt.current.timer);
    attempt.current.count += 1;
    emit('live-request', { to: w.from, fileId: w.fileId, quality: w.quality });
    attempt.current.timer = setTimeout(() => {
      if (!watchRef.current) return;
      if (attempt.current.count >= MAX_ATTEMPTS) giveUp('failed');
      else {
        closeViewer();
        request();
      }
    }, ATTEMPT_MS);
  }, [emit, closeViewer, giveUp]);

  // A new film or sharer to watch (start over), another lower quality for the same one (the
  // sharer re-scales the stream we have), or nothing to watch (stop).
  const watching = useRef({ target: '', selfId: null });
  useEffect(() => {
    const prev = watching.current;
    const sameTarget = Boolean(target) && prev.target === target && prev.selfId === selfId;
    watching.current = { target, selfId };
    const w = watchRef.current;
    attempt.current.count = 0;

    if (sameTarget) {
      setView((v) => ({ ...v, quality }));
      if (viewer.current) emit('live-request', { to: w.from, fileId: w.fileId, quality });
      else request();
      return;
    }

    clearTimeout(attempt.current.timer);
    const old = viewer.current;
    if (old) {
      // Tell the sharer we're done with this stream (ignored if they've gone).
      emit('live-request', { to: old.host, fileId: old.fileId, quality: 'original' });
      closeViewer();
    }
    if (!w) {
      setView(IDLE_VIEW);
      return;
    }
    setView({ ...IDLE_VIEW, status: 'connecting', quality: w.quality });
    request();
  }, [target, quality, selfId, emit, request, closeViewer]);

  const onOffer = useCallback(({ sid, fileId, offer, fromSocketId } = {}) => {
    const w = watchRef.current;
    if (!w || !sid || !offer || fromSocketId !== w.from || fileId !== w.fileId) return;
    closeViewer();
    const v = new LiveViewer({
      sid,
      host: fromSocketId,
      fileId,
      signal: (event, payload) => emit(event, { ...payload, to: fromSocketId }),
      onStream: (stream) => {
        if (viewer.current !== v) return;
        setView((prev) => ({ ...prev, stream, status: prev.state ? 'live' : prev.status }));
      },
      onState: (s) => {
        if (viewer.current !== v) return;
        const state = { ...s, at: performance.now() };
        setView((prev) => ({ ...prev, state, status: prev.stream ? 'live' : prev.status }));
        if (attempt.current.count) {
          clearTimeout(attempt.current.timer);
          attempt.current.count = 0;
        }
      },
      onEnd: () => {
        if (viewer.current !== v) return;
        viewer.current = null;
        if (!watchRef.current) return;
        // The stream dropped (the sharer reloaded, or the network blinked): ask again.
        setView((prev) => ({ ...prev, status: 'connecting', stream: null, state: null }));
        request();
      },
    });
    viewer.current = v;
    v.accept(offer).catch((err) => {
      console.warn('Could not accept the stream:', err);
      v.end('failed');
    });
  }, [emit, closeViewer, request]);

  // ── Signaling ───────────────────────────────────────────────────
  useEffect(() => {
    if (!socket) return undefined;
    const onAnswer = ({ sid, answer, fromSocketId } = {}) => {
      const host = hosts.current.get(fromSocketId);
      if (host && host.sid === sid) host.handleAnswer(answer).catch((err) => console.warn('Stream answer failed:', err));
    };
    const onIce = ({ sid, candidate, role, fromSocketId } = {}) => {
      if (role === 'viewer') {
        const host = hosts.current.get(fromSocketId);
        if (host && host.sid === sid) host.handleIce(candidate);
        return;
      }
      const v = viewer.current;
      if (v && v.sid === sid && v.host === fromSocketId) v.handleIce(candidate);
    };
    const onRefused = ({ fileId, reason, fromSocketId } = {}) => {
      const w = watchRef.current;
      if (!w || w.from !== fromSocketId || w.fileId !== fileId) return;
      // "Not sharing" is usually a moment between files: let the retries run their course.
      if (reason !== 'not-sharing') giveUp(reason);
    };
    socket.on('live-request', onRequest);
    socket.on('live-offer', onOffer);
    socket.on('live-answer', onAnswer);
    socket.on('live-ice', onIce);
    socket.on('live-refused', onRefused);
    return () => {
      socket.off('live-request', onRequest);
      socket.off('live-offer', onOffer);
      socket.off('live-answer', onAnswer);
      socket.off('live-ice', onIce);
      socket.off('live-refused', onRefused);
    };
  }, [socket, onRequest, onOffer, giveUp]);

  useEffect(() => () => {
    clearTimeout(attempt.current.timer);
    hosts.current.forEach((host) => host?.close());
    hosts.current.clear();
    viewer.current?.close();
  }, []);

  return { hosting, view };
};
