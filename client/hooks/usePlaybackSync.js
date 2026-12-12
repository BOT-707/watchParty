/**
 * usePlaybackSync keeps everyone's player together.
 *
 * - Your play / pause / seek / stop / speed actions go to everyone else in the room.
 * - Remote actions are applied with latency compensation. Times are stamped with the
 *   server's clock (serverNow), so a wrong clock on any computer doesn't skew them.
 * - While playing, each player sends a heartbeat every few seconds. Everyone follows the
 *   lowest-seated person who is playing: drift of more than a second is corrected, and a
 *   player sitting paused for no reason of its own (a missed or raced event) rejoins.
 * - If anyone stalls to buffer, everyone else pauses and waits, then all resume together.
 * - Remote events only apply to the same file (mediaKey).
 */

import { useCallback, useEffect, useRef, useState } from 'react';

const SEEK_TOLERANCE_S = 0.35;
const DRIFT_TOLERANCE_S = 1.0;
const MAX_COMPENSATION_S = 5;
const HEARTBEAT_MS = 4000;
// A player not heard from for this long no longer counts as playing.
const HEARD_MS = HEARTBEAT_MS * 2.5;
const BUFFER_REPORT_DELAY_MS = 700;
// A heartbeat sent before (or just after) a play/pause/seek must not undo it.
const ACTION_GRACE_MS = 1000;
// After applying one answer to a sync request, ignore the others for a moment.
const SYNC_ANSWER_WINDOW_MS = 2000;

export const usePlaybackSync = ({
  socket, videoRef, mediaUrl, mediaKey, serverNow, members, mySeat, onBufferingChange,
}) => {
  const [waitingOn, setWaitingOn] = useState([]); // socket ids we paused for while they buffer
  const [needsGesture, setNeedsGesture] = useState(false);
  const bufferingPeers = useRef(new Map()); // socketId -> their currentTime when they reported
  const pausedForOthersRef = useRef(false);
  const needsGestureRef = useRef(false);
  const bufferingSentRef = useRef(false);
  const lastActionRef = useRef(-Infinity);
  const heardRef = useRef(new Map()); // socketId -> { seat, at } for players sending heartbeats
  const syncAppliedAt = useRef(-Infinity);

  const seats = new Map(members.map((m) => [m.socketId, m.seat]));
  const ctx = useRef({});
  ctx.current = { socket, serverNow, mediaUrl, mediaKey, seats, mySeat, onBufferingChange, peerCount: members.length };

  const emit = useCallback((event, payload = {}) => {
    const s = ctx.current.socket;
    if (s && s.connected) s.emit(event, payload);
  }, []);

  const now = useCallback(() => ctx.current.serverNow(), []);

  const markAction = useCallback((sentAt) => {
    const t = ctx.current.serverNow();
    // A remote stamp from the future (a wrong clock) must not block heartbeats for long.
    const at = Number.isFinite(sentAt) ? Math.min(sentAt, t + MAX_COMPENSATION_S * 1000) : t;
    lastActionRef.current = Math.max(lastActionRef.current, at);
  }, []);

  const setGesture = useCallback((value) => {
    needsGestureRef.current = value;
    setNeedsGesture(value);
  }, []);

  const publishWaiting = useCallback(() => {
    setWaitingOn(pausedForOthersRef.current ? [...bufferingPeers.current.keys()] : []);
  }, []);

  const setPausedForOthers = useCallback((value) => {
    pausedForOthersRef.current = value;
    publishWaiting();
  }, [publishWaiting]);

  const elapsedSince = useCallback((sentAt) => {
    const s = (ctx.current.serverNow() - sentAt) / 1000;
    return Number.isFinite(s) ? Math.min(Math.max(s, 0), MAX_COMPENSATION_S) : 0;
  }, []);

  const tryPlay = useCallback((el) => {
    el.play()
      .then(() => setGesture(false))
      .catch((err) => {
        // Browsers block playback with sound until the user has clicked on the page.
        if (err && err.name === 'NotAllowedError') setGesture(true);
      });
  }, [setGesture]);

  const seekTo = (el, t) => {
    if (!Number.isFinite(t) || t < 0) return;
    const max = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : t;
    el.currentTime = Math.min(t, max);
  };

  // ── Local actions ───────────────────────────────────────────────
  const play = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    bufferingPeers.current.clear();
    setPausedForOthers(false);
    markAction();
    el.play()
      .then(() => {
        setGesture(false);
        emit('playback-play', { currentTime: el.currentTime, sentAt: now() });
      })
      .catch((err) => console.warn('Play failed:', err && err.name));
  }, [videoRef, emit, now, setPausedForOthers, markAction, setGesture]);

  const pause = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    el.pause();
    setPausedForOthers(false);
    markAction();
    emit('playback-pause', { currentTime: el.currentTime, sentAt: now() });
  }, [videoRef, emit, now, setPausedForOthers, markAction]);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused && !pausedForOthersRef.current) play();
    else pause();
  }, [videoRef, play, pause]);

  const seek = useCallback((t) => {
    const el = videoRef.current;
    if (!el) return;
    seekTo(el, t);
    markAction();
    emit('playback-seek', {
      currentTime: el.currentTime,
      sentAt: now(),
      playing: !el.paused || pausedForOthersRef.current,
    });
  }, [videoRef, emit, now, markAction]);

  const stop = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    el.pause();
    el.currentTime = 0;
    setPausedForOthers(false);
    markAction();
    emit('playback-stop');
  }, [videoRef, emit, setPausedForOthers, markAction]);

  const setSpeed = useCallback((speed) => {
    const el = videoRef.current;
    if (!el) return;
    el.playbackRate = speed;
    emit('playback-speed', { speed });
  }, [videoRef, emit]);

  const requestSync = useCallback(() => {
    syncAppliedAt.current = -Infinity;
    emit('request-sync');
  }, [emit]);

  /** Called from a click after playback was blocked by the browser's autoplay rules. */
  const resumeAfterGesture = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    setGesture(false);
    tryPlay(el);
    requestSync();
  }, [videoRef, tryPlay, requestSync, setGesture]);

  // ── Remote events ───────────────────────────────────────────────
  useEffect(() => {
    if (!socket) return undefined;
    const el = () => videoRef.current;

    /** The lowest-seated player heard playing recently, other than us. */
    const leader = () => {
      const t = Date.now();
      let best = null;
      heardRef.current.forEach((entry, id) => {
        if (t - entry.at > HEARD_MS || !ctx.current.seats.has(id)) {
          heardRef.current.delete(id);
          return;
        }
        if (!best || entry.seat < best.seat) best = { id, seat: entry.seat };
      });
      return best;
    };

    const onPlay = ({ currentTime, sentAt } = {}) => {
      const v = el();
      if (!v || !Number.isFinite(currentTime)) return;
      markAction(sentAt);
      bufferingPeers.current.clear();
      setPausedForOthers(false);
      const target = currentTime + elapsedSince(sentAt) * v.playbackRate;
      if (Math.abs(v.currentTime - target) > SEEK_TOLERANCE_S) seekTo(v, target);
      tryPlay(v);
    };
    const onPause = ({ currentTime, sentAt } = {}) => {
      const v = el();
      if (!v) return;
      markAction(sentAt);
      heardRef.current.clear();
      v.pause();
      setPausedForOthers(false);
      if (Number.isFinite(currentTime) && Math.abs(v.currentTime - currentTime) > 0.15) seekTo(v, currentTime);
    };
    const onSeek = ({ currentTime, sentAt, playing } = {}) => {
      const v = el();
      if (!v || !Number.isFinite(currentTime)) return;
      markAction(sentAt);
      seekTo(v, playing ? currentTime + elapsedSince(sentAt) * v.playbackRate : currentTime);
    };
    const onStop = () => {
      const v = el();
      if (!v) return;
      markAction();
      heardRef.current.clear();
      v.pause();
      v.currentTime = 0;
      setPausedForOthers(false);
    };
    const onSpeed = ({ speed } = {}) => {
      const v = el();
      if (v && Number.isFinite(speed)) v.playbackRate = speed;
    };
    const onHeartbeat = ({ fromSocketId, currentTime, playing, rate, sentAt, mediaKey } = {}) => {
      const v = el();
      const seat = ctx.current.seats.get(fromSocketId);
      if (!v || !seat || !playing || !Number.isFinite(currentTime)) return;
      if (!mediaKey || mediaKey !== ctx.current.mediaKey) return;
      if (!Number.isFinite(sentAt) || sentAt < lastActionRef.current + ACTION_GRACE_MS) return;
      heardRef.current.set(fromSocketId, { seat, at: Date.now() });

      // Follow only the lowest-seated player; while we're playing and seated lower, we lead.
      const lead = leader();
      if (!lead || lead.id !== fromSocketId) return;
      if (!v.paused && ctx.current.mySeat && ctx.current.mySeat < seat) return;

      if (v.seeking || v.ended || v.readyState < 1) return;
      // Waiting on something else: someone to buffer, or a click to allow sound.
      if (pausedForOthersRef.current || needsGestureRef.current) return;
      const target = currentTime + elapsedSince(sentAt) * (rate || 1);
      if (v.paused) {
        // They're playing and we aren't, with no action to explain it: rejoin.
        if (Number.isFinite(v.duration) && target >= v.duration) return;
        seekTo(v, target);
        tryPlay(v);
        return;
      }
      if (v.readyState < 3) return; // buffering: our own report covers this
      if (Math.abs(v.currentTime - target) > DRIFT_TOLERANCE_S) seekTo(v, target);
    };
    const onPeerBuffering = ({ fromSocketId, buffering, currentTime } = {}) => {
      const v = el();
      if (!v || !fromSocketId) return;
      const peers = bufferingPeers.current;
      if (buffering) {
        peers.set(fromSocketId, currentTime);
        if (!v.paused) {
          v.pause();
          setPausedForOthers(true);
        } else {
          publishWaiting();
        }
        return;
      }
      if (!peers.has(fromSocketId)) return;
      peers.delete(fromSocketId);
      if (!pausedForOthersRef.current) return;
      if (peers.size) {
        publishWaiting();
        return;
      }
      setPausedForOthers(false);
      if (Number.isFinite(currentTime) && Math.abs(v.currentTime - currentTime) > 0.5) seekTo(v, currentTime);
      tryPlay(v);
    };
    const onSyncRequest = ({ fromSocketId } = {}) => {
      if (!fromSocketId) return;
      const v = el();
      const hasMedia = Boolean(v && ctx.current.mediaUrl && ctx.current.mediaKey && v.readyState >= 1);
      emit('sync-state-response', {
        to: fromSocketId,
        state: {
          hasMedia,
          mediaKey: ctx.current.mediaKey || null,
          isPlaying: hasMedia && (!v.paused || pausedForOthersRef.current),
          currentTime: hasMedia ? v.currentTime : 0,
          playbackRate: v ? v.playbackRate : 1,
          sentAt: now(),
        },
      });
    };
    const onSyncResponse = ({ hasMedia, mediaKey, isPlaying, currentTime, playbackRate, sentAt } = {}) => {
      const v = el();
      if (!v || !hasMedia || !mediaKey || mediaKey !== ctx.current.mediaKey) return;
      // Everyone with the file answers; the first answer wins.
      if (Date.now() - syncAppliedAt.current < SYNC_ANSWER_WINDOW_MS) return;
      syncAppliedAt.current = Date.now();
      const rate = playbackRate || 1;
      v.playbackRate = rate;
      seekTo(v, isPlaying ? currentTime + elapsedSince(sentAt) * rate : currentTime);
      if (isPlaying) tryPlay(v);
      else v.pause();
    };

    const events = {
      'playback-play': onPlay,
      'playback-pause': onPause,
      'playback-seek': onSeek,
      'playback-stop': onStop,
      'playback-speed': onSpeed,
      'playback-heartbeat': onHeartbeat,
      'media-buffering': onPeerBuffering,
      'sync-state-request': onSyncRequest,
      'sync-state-response': onSyncResponse,
    };
    Object.entries(events).forEach(([event, handler]) => socket.on(event, handler));
    return () => Object.entries(events).forEach(([event, handler]) => socket.off(event, handler));
  }, [socket, videoRef, emit, now, elapsedSince, tryPlay, markAction, setPausedForOthers, publishWaiting]);

  // Someone we were waiting on left the room: stop waiting for them.
  const memberKey = members.map((m) => m.socketId).join(',');
  useEffect(() => {
    const present = new Set(memberKey ? memberKey.split(',') : []);
    const peers = bufferingPeers.current;
    let changed = false;
    peers.forEach((_, id) => {
      if (!present.has(id)) {
        peers.delete(id);
        changed = true;
      }
    });
    if (!changed || !pausedForOthersRef.current) return;
    if (peers.size) {
      publishWaiting();
      return;
    }
    setPausedForOthers(false);
    const v = videoRef.current;
    if (v) tryPlay(v);
  }, [memberKey, videoRef, tryPlay, setPausedForOthers, publishWaiting]);

  // ── Buffering reports, heartbeat, initial sync ──────────────────
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !mediaUrl) return undefined;
    let bufferTimer = null;
    bufferingPeers.current.clear();
    heardRef.current.clear();
    setPausedForOthers(false);
    setGesture(false);

    const report = (buffering) => {
      if (bufferingSentRef.current === buffering) return;
      bufferingSentRef.current = buffering;
      emit('media-buffering', { buffering, currentTime: v.currentTime });
      ctx.current.onBufferingChange?.(buffering);
    };
    const onWaiting = () => {
      clearTimeout(bufferTimer);
      // Short stalls (a local seek) aren't worth pausing everyone for.
      bufferTimer = setTimeout(() => {
        if (!v.paused && v.readyState < 3) report(true);
      }, BUFFER_REPORT_DELAY_MS);
    };
    const onReady = () => {
      clearTimeout(bufferTimer);
      if (bufferingSentRef.current && v.readyState >= 3) report(false);
    };
    const onPause = () => {
      clearTimeout(bufferTimer);
      if (bufferingSentRef.current) report(false);
    };
    const onLoadedMetadata = () => {
      if (ctx.current.peerCount > 0) requestSync();
    };

    v.addEventListener('waiting', onWaiting);
    v.addEventListener('playing', onReady);
    v.addEventListener('canplay', onReady);
    v.addEventListener('pause', onPause);
    v.addEventListener('loadedmetadata', onLoadedMetadata);

    const heartbeat = setInterval(() => {
      if (!ctx.current.peerCount) return;
      if (v.paused || v.seeking || v.readyState < 3) return;
      emit('playback-heartbeat', {
        currentTime: v.currentTime,
        playing: true,
        rate: v.playbackRate,
        sentAt: now(),
        mediaKey: ctx.current.mediaKey,
      });
    }, HEARTBEAT_MS);

    return () => {
      clearTimeout(bufferTimer);
      clearInterval(heartbeat);
      if (bufferingSentRef.current) report(false);
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('playing', onReady);
      v.removeEventListener('canplay', onReady);
      v.removeEventListener('pause', onPause);
      v.removeEventListener('loadedmetadata', onLoadedMetadata);
    };
  }, [videoRef, mediaUrl, emit, now, requestSync, setPausedForOthers, setGesture]);

  return {
    play, pause, togglePlay, seek, stop, setSpeed, requestSync, resumeAfterGesture,
    pausedForOthers: waitingOn.length > 0, waitingOn, needsGesture,
  };
};
