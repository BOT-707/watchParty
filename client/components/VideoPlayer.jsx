import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check, LoaderCircle, Maximize, Minimize, Music, Pause, Play, Square, TriangleAlert, Volume2, VolumeX,
} from 'lucide-react';
import { usePlaybackSync } from '../hooks/usePlaybackSync';
import { qualityLabel } from '../lib/live/quality';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const CONTROLS_HIDE_MS = 3000;
// While watching a lower quality the clock is worked out from the sharer's last report.
const LIVE_TICK_MS = 250;
// Our own action shows at once; the sharer's report takes over when it agrees, or after this.
const OPTIMISTIC_MS = 2500;

const formatTime = (s) => {
  if (!Number.isFinite(s) || s < 0) return '0:00';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  return `${m}:${String(sec).padStart(2, '0')}`;
};

const MEDIA_ERRORS = {
  1: 'Playback was stopped',
  2: 'The stream was interrupted. It will continue when the person sharing it is back.',
  3: "This file couldn't be decoded. Try converting it to MP4 (H.264/AAC) or WebM.",
  4: "Your browser can't play this file format. Try MP4 (H.264/AAC) or WebM.",
};

const bufferedFractions = (el) => {
  if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return [];
  const out = [];
  for (let i = 0; i < el.buffered.length; i += 1) {
    out.push([el.buffered.start(i) / el.duration, el.buffered.end(i) / el.duration]);
  }
  return out;
};

/** Where the sharer's film is now: their last report ({ t, d, p, r, b, at }) moved on by the time since. */
const liveTimeOf = (s, at = performance.now()) => {
  if (!s) return 0;
  const moving = !s.p && !s.b;
  const t = s.t + (moving ? ((at - s.at) / 1000) * (s.r || 1) : 0);
  return s.d > 0 ? Math.min(Math.max(t, 0), s.d) : Math.max(t, 0);
};

const agrees = (state, mine) => state.p === mine.p
  && Math.abs((state.r || 1) - (mine.r || 1)) < 0.01
  && Math.abs(liveTimeOf(state) - liveTimeOf(mine)) < 1.5;

export default function VideoPlayer({
  mediaUrl,
  mediaType,
  mediaKey,
  socket,
  serverNow,
  members = [], // everyone else in the room: [{ socketId, seat }]
  mySeat = 0,
  labelFor = () => 'someone', // socket id -> "Seat 3"
  receivedRanges = null, // [[startFraction, endFraction]] when playing someone else's file
  receivedPercent = null,
  waitingFor = null, // { name, progress } while a file downloads without progressive playback
  emptyState = null, // shown in place of the picture before anything plays
  className = '', // the page sizes the player; it always keeps a 16:9 frame
  // Lower qualities: `qualities` lists what to offer (null hides the menu), `live` is the
  // stream being watched instead of the file ({ status, quality, stream, state }).
  qualities = null,
  quality = 'original',
  onQualityChange,
  live = null,
  onSourceHeight, // the film's height in pixels, once known
  mediaElementRef = null, // receives the file's <video>, so the sharer's browser can stream it
  onBufferingChange,
  onPlayingChange,
}) {
  const videoRef = useRef(null); // whichever element plays: the file, or the live stream
  const fileElRef = useRef(null);
  const liveElRef = useRef(null);
  const containerRef = useRef(null);
  const progressRef = useRef(null);
  const hideTimer = useRef(null);
  const pointerTypeRef = useRef('mouse');

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [isBuffering, setIsBuffering] = useState(false);
  const [buffered, setBuffered] = useState([]);
  const [menu, setMenu] = useState(null); // 'speed' | 'quality'
  const [showVolSlider, setShowVolSlider] = useState(false);
  const [scrubTime, setScrubTime] = useState(null);
  const [mediaError, setMediaError] = useState(null);
  const [liveGesture, setLiveGesture] = useState(false);
  const [optimistic, setOptimistic] = useState(null);
  const [, setTick] = useState(0);

  // ── Live stream (a lower quality) ───────────────────────────────
  const liveOn = Boolean(live && live.status === 'live' && live.stream && live.state);
  const liveStream = liveOn ? live.stream : null;
  const liveState = liveOn ? live.state : null;
  const switching = Boolean(live && live.status === 'connecting');

  const sync = usePlaybackSync({
    socket: liveOn ? null : socket,
    videoRef,
    mediaUrl: liveOn ? null : mediaUrl,
    mediaKey,
    serverNow,
    members,
    mySeat,
    onBufferingChange,
  });
  const { togglePlay, seek, stop, setSpeed, resumeAfterGesture, pausedForOthers, waitingOn, needsGesture } = sync;
  const waitingText = waitingOn.length === 1
    ? `Waiting for ${labelFor(waitingOn[0])} to catch up`
    : `Waiting for ${waitingOn.length} people to catch up`;

  const onPlayingChangeRef = useRef(onPlayingChange);
  onPlayingChangeRef.current = onPlayingChange;
  const onSourceHeightRef = useRef(onSourceHeight);
  onSourceHeightRef.current = onSourceHeight;
  const volumeRef = useRef({ volume: 1, muted: false });
  const socketRef = useRef(socket);
  socketRef.current = socket;
  const serverNowRef = useRef(serverNow);
  serverNowRef.current = serverNow;

  // Only one element plays at a time; refs swap with it.
  const setFileEl = useCallback((el) => {
    if (el) {
      fileElRef.current = el;
      videoRef.current = el;
    } else {
      if (videoRef.current === fileElRef.current) videoRef.current = null;
      fileElRef.current = null;
    }
    if (mediaElementRef) mediaElementRef.current = el && el.tagName === 'VIDEO' ? el : null;
  }, [mediaElementRef]);

  const setLiveEl = useCallback((el) => {
    if (el) {
      liveElRef.current = el;
      videoRef.current = el;
    } else {
      if (videoRef.current === liveElRef.current) videoRef.current = null;
      liveElRef.current = null;
    }
  }, []);

  // ── Native media events ──────────────────────────────────────────
  useEffect(() => {
    const v = videoRef.current;
    setMediaError(null);
    setCurrentTime(0);
    setDuration(0);
    setBuffered([]);
    setIsBuffering(false);
    if (!v) return undefined;

    // The volume follows you from the file to the stream and back.
    v.volume = volumeRef.current.volume;
    v.muted = volumeRef.current.muted;
    const onVolume = () => {
      volumeRef.current = { volume: v.volume, muted: v.muted };
      setVolume(v.volume);
      setIsMuted(v.muted);
    };
    if (liveOn) {
      v.addEventListener('volumechange', onVolume);
      return () => {
        v.removeEventListener('volumechange', onVolume);
        onPlayingChangeRef.current?.(false);
      };
    }

    const onTime = () => {
      setCurrentTime(v.currentTime);
      setBuffered(bufferedFractions(v));
    };
    const onDuration = () => setDuration(Number.isFinite(v.duration) ? v.duration : 0);
    const onDimensions = () => {
      if (v.videoHeight) onSourceHeightRef.current?.(v.videoHeight);
    };
    const onMetadata = () => {
      onDuration();
      onDimensions();
    };
    const onPlay = () => {
      setIsPlaying(true);
      onPlayingChangeRef.current?.(true);
    };
    const onPause = () => {
      setIsPlaying(false);
      setIsBuffering(false);
      onPlayingChangeRef.current?.(false);
    };
    const onWaiting = () => setIsBuffering(true);
    const onReady = () => setIsBuffering(false);
    const onRate = () => setPlaybackSpeed(v.playbackRate);
    const onError = () => {
      const code = v.error && v.error.code;
      setMediaError(MEDIA_ERRORS[code] || 'This file could not be played');
    };
    const onProgress = () => setBuffered(bufferedFractions(v));

    const events = {
      timeupdate: onTime,
      durationchange: onDuration,
      loadedmetadata: onMetadata,
      resize: onDimensions,
      play: onPlay,
      pause: onPause,
      ended: onPause,
      waiting: onWaiting,
      playing: onReady,
      canplay: onReady,
      seeked: onReady,
      volumechange: onVolume,
      ratechange: onRate,
      error: onError,
      progress: onProgress,
    };
    Object.entries(events).forEach(([e, h]) => v.addEventListener(e, h));
    setIsPlaying(!v.paused);
    if (v.readyState >= 1) onMetadata();
    return () => {
      Object.entries(events).forEach(([e, h]) => v.removeEventListener(e, h));
      onPlayingChangeRef.current?.(false);
    };
  }, [mediaUrl, liveOn]);

  // The stream plays the moment it arrives; play and pause go to the sharer, not to it.
  useEffect(() => {
    const el = liveElRef.current;
    setLiveGesture(false);
    setOptimistic(null);
    if (!el || !liveStream) return;
    if (el.srcObject !== liveStream) el.srcObject = liveStream;
    el.play().catch((err) => {
      if (err && err.name === 'NotAllowedError') setLiveGesture(true);
    });
  }, [liveStream]);

  const resumeLive = useCallback(() => {
    const el = liveElRef.current;
    if (!el) return;
    el.play().then(() => setLiveGesture(false)).catch(() => {});
  }, []);

  useEffect(() => {
    if (!liveOn) return undefined;
    const id = setInterval(() => setTick((n) => n + 1), LIVE_TICK_MS);
    return () => clearInterval(id);
  }, [liveOn]);

  // Drop our own guess once the sharer's report agrees with it.
  useEffect(() => {
    if (optimistic && liveState && liveState.at > optimistic.at && agrees(liveState, optimistic)) setOptimistic(null);
  }, [liveState, optimistic]);

  const liveShown = liveOn
    ? (optimistic && performance.now() < optimistic.until ? optimistic : liveState)
    : null;
  const liveShownRef = useRef(liveShown);
  liveShownRef.current = liveShown;

  const sourceHeight = liveState ? liveState.h : 0;
  useEffect(() => {
    if (sourceHeight) onSourceHeightRef.current?.(sourceHeight);
  }, [sourceHeight]);

  const livePlaying = Boolean(liveShown && !liveShown.p);
  useEffect(() => {
    if (liveOn) onPlayingChangeRef.current?.(livePlaying);
  }, [liveOn, livePlaying]);

  // Controls while watching a lower quality act on the room, like everyone else's.
  const emitRoom = useCallback((event, payload) => {
    const s = socketRef.current;
    if (s && s.connected) s.emit(event, payload);
  }, []);

  const guess = useCallback((patch) => {
    const base = liveShownRef.current || { t: 0, d: 0, p: true, r: 1 };
    const at = performance.now();
    const next = { ...base, t: liveTimeOf(base, at), b: false, ...patch, at, until: at + OPTIMISTIC_MS };
    setOptimistic(next);
    return next;
  }, []);

  const liveToggle = useCallback(() => {
    const base = liveShownRef.current;
    if (!base) return;
    const s = guess({ p: !base.p });
    emitRoom(s.p ? 'playback-pause' : 'playback-play', { currentTime: s.t, sentAt: serverNowRef.current() });
  }, [guess, emitRoom]);

  const liveSeek = useCallback((t) => {
    const s = guess({ t });
    emitRoom('playback-seek', { currentTime: s.t, sentAt: serverNowRef.current(), playing: !s.p });
  }, [guess, emitRoom]);

  const liveStop = useCallback(() => {
    guess({ t: 0, p: true });
    emitRoom('playback-stop', {});
  }, [guess, emitRoom]);

  const liveSpeed = useCallback((speed) => {
    guess({ r: speed });
    emitRoom('playback-speed', { speed });
  }, [guess, emitRoom]);

  const doToggle = liveOn ? liveToggle : togglePlay;
  const doSeek = liveOn ? liveSeek : seek;
  const doStop = liveOn ? liveStop : stop;
  const doSpeed = liveOn ? liveSpeed : setSpeed;

  const playing = liveOn ? livePlaying : isPlaying;
  const shownDuration = liveOn ? (liveShown.d || 0) : duration;
  const timeNow = liveOn ? liveTimeOf(liveShown) : currentTime;
  const speedShown = liveOn ? (liveShown.r || 1) : playbackSpeed;
  const buffering = liveOn ? Boolean(liveShown.b && !liveShown.p) : isBuffering;

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // ── Controls visibility ──────────────────────────────────────────
  const revealControls = useCallback(() => {
    setShowControls(true);
    clearTimeout(hideTimer.current);
    if (playing) hideTimer.current = setTimeout(() => setShowControls(false), CONTROLS_HIDE_MS);
  }, [playing]);

  useEffect(() => {
    if (!playing) setShowControls(true);
    else revealControls();
    return () => clearTimeout(hideTimer.current);
  }, [playing, revealControls]);

  // ── Actions ──────────────────────────────────────────────────────
  const changeVolume = useCallback((value) => {
    const v = videoRef.current;
    if (!v) return;
    v.volume = Math.min(1, Math.max(0, value));
    v.muted = v.volume === 0;
  }, []);

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (v) v.muted = !v.muted;
  }, []);

  const chooseSpeed = (speed) => {
    doSpeed(speed);
    setMenu(null);
  };

  const chooseQuality = (id) => {
    setMenu(null);
    if (id !== quality) onQualityChange?.(id);
  };

  const toggleFullscreen = useCallback(() => {
    const container = containerRef.current;
    const v = videoRef.current;
    if (document.fullscreenElement) {
      document.exitFullscreen?.();
    } else if (container?.requestFullscreen) {
      container.requestFullscreen().catch(() => v?.webkitEnterFullscreen?.());
    } else {
      v?.webkitEnterFullscreen?.(); // iPhone Safari
    }
  }, []);

  // ── Seek bar (mouse and touch): preview while dragging, one seek on release ──
  const timeAt = (clientX) => {
    const rect = progressRef.current.getBoundingClientRect();
    return Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1) * shownDuration;
  };
  const onScrubStart = (e) => {
    if (!shownDuration || !progressRef.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setScrubTime(timeAt(e.clientX));
  };
  const onScrubMove = (e) => {
    if (scrubTime === null) return;
    setScrubTime(timeAt(e.clientX));
  };
  const onScrubEnd = (e) => {
    if (scrubTime === null) return;
    const t = timeAt(e.clientX);
    setScrubTime(null);
    if (!liveOn) setCurrentTime(t);
    doSeek(t);
  };

  // ── Keyboard shortcuts ───────────────────────────────────────────
  const hasPicture = Boolean(mediaUrl) || liveOn;
  const position = useRef({ time: 0, duration: 0 });
  position.current = { time: timeNow, duration: shownDuration };
  useEffect(() => {
    if (!hasPicture) return undefined;
    const handler = (e) => {
      const tag = e.target && e.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const v = videoRef.current;
      if (!v) return;
      const { time, duration: total } = position.current;
      const now = liveOn ? time : v.currentTime;
      switch (e.key) {
        case ' ':
        case 'k':
          e.preventDefault();
          doToggle();
          break;
        case 'ArrowRight':
          e.preventDefault();
          doSeek(Math.min(now + 5, total || now + 5));
          break;
        case 'ArrowLeft':
          e.preventDefault();
          doSeek(Math.max(now - 5, 0));
          break;
        case 'ArrowUp':
          e.preventDefault();
          changeVolume(v.volume + 0.1);
          break;
        case 'ArrowDown':
          e.preventDefault();
          changeVolume(v.volume - 0.1);
          break;
        case 'f':
          toggleFullscreen();
          break;
        case 'm':
          toggleMute();
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [hasPicture, liveOn, doToggle, doSeek, changeVolume, toggleFullscreen, toggleMute]);

  // A tap on a touch screen first reveals the controls; a click toggles playback.
  const onSurfaceClick = (e) => {
    if (e.target !== containerRef.current && e.target !== videoRef.current) return;
    if (menu) {
      setMenu(null);
      return;
    }
    if (pointerTypeRef.current === 'touch' && !showControls) {
      revealControls();
      return;
    }
    doToggle();
  };

  const shownTime = scrubTime ?? timeNow;
  const pct = shownDuration > 0 ? (shownTime / shownDuration) * 100 : 0;
  const isAudio = Boolean(mediaType && mediaType.startsWith('audio'));
  const volumeShown = isMuted ? 0 : volume;
  const bars = liveOn ? [] : receivedRanges || buffered;
  const controlsVisible = showControls || !playing || scrubTime !== null || menu !== null;
  const errorShown = !liveOn && mediaUrl && mediaError;
  const gestureShown = liveOn ? liveGesture : Boolean(mediaUrl && !mediaError && needsGesture);
  const waitingShown = !liveOn && mediaUrl && !mediaError && pausedForOthers;
  const qualityMenu = Array.isArray(qualities) && qualities.length > 1;
  const ctrl = 'flex h-8 w-8 items-center justify-center rounded-lg text-white transition-colors hover:bg-white/10';
  const menuItem = 'flex h-8 w-full items-center justify-between px-3 text-xs tabular-nums transition-colors hover:bg-raised';

  return (
    <div
      ref={containerRef}
      className={`player relative aspect-video w-full select-none overflow-hidden ${hasPicture ? 'bg-black' : ''} ${className}`}
      onMouseMove={revealControls}
      onMouseLeave={() => playing && scrubTime === null && menu === null && setShowControls(false)}
      onPointerDown={(e) => { pointerTypeRef.current = e.pointerType; }}
      onClick={onSurfaceClick}
    >
      {liveOn ? (
        <video key="live" ref={setLiveEl} className="h-full w-full object-contain" autoPlay playsInline />
      ) : mediaUrl ? (
        isAudio ? (
          <div className="flex h-full w-full items-center justify-center bg-card pb-8">
            <span className="flex h-16 w-16 items-center justify-center rounded-full border border-line bg-raised text-fg-2">
              <Music size={24} strokeWidth={1.5} />
            </span>
            <audio key="file" ref={setFileEl} src={mediaUrl} preload="auto" className="hidden" />
          </div>
        ) : (
          <video key="file" ref={setFileEl} src={mediaUrl} className="h-full w-full object-contain" preload="auto" playsInline />
        )
      ) : waitingFor ? (
        <div className="flex h-full w-full flex-col items-center justify-center rounded-[inherit] bg-sunk/70 px-6 text-center">
          <LoaderCircle size={18} strokeWidth={1.5} className="animate-spin text-fg-3" />
          <p className="mt-3 max-w-full truncate text-sm font-medium text-fg">Receiving {waitingFor.name || 'the file'}</p>
          <p className="mt-1 text-sm tabular-nums text-fg-2">{waitingFor.progress}%</p>
          <p className="mt-2 max-w-xs text-xs text-fg-3">
            This browser plays it once the whole file has arrived
          </p>
        </div>
      ) : (
        emptyState || (
          <div className="flex h-full w-full items-center justify-center rounded-[inherit] bg-sunk/70 text-sm text-fg-3">
            Nothing playing yet
          </div>
        )
      )}

      {/* Status overlays */}
      {errorShown && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/75 px-6">
          <p className="flex max-w-sm items-start gap-2 text-sm text-fg">
            <TriangleAlert size={16} strokeWidth={1.5} className="mt-0.5 flex-shrink-0 text-negative" />
            {mediaError}
          </p>
        </div>
      )}

      {gestureShown && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (liveOn) resumeLive();
            else resumeAfterGesture();
          }}
          className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/60 text-fg"
        >
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-accent text-accent-ink">
            <Play size={22} strokeWidth={1.5} fill="currentColor" className="ml-0.5" />
          </span>
          <span className="text-sm">The room is playing, tap to join in</span>
        </button>
      )}

      {(waitingShown || switching) && (
        <div className="pointer-events-none absolute inset-x-0 top-3 flex flex-col items-center gap-2 px-3">
          {switching && (
            <span role="status" className="flex items-center gap-2 rounded-full bg-black/75 px-3 py-1.5 text-xs text-fg">
              <LoaderCircle size={16} strokeWidth={1.5} className="animate-spin text-fg-2" />
              Switching to {qualityLabel(live.quality)}
            </span>
          )}
          {waitingShown && (
            <span className="flex items-center gap-2 rounded-full bg-black/75 px-3 py-1.5 text-xs text-fg">
              <LoaderCircle size={16} strokeWidth={1.5} className="animate-spin text-fg-2" />
              {waitingText}
            </span>
          )}
        </div>
      )}

      {hasPicture && !errorShown && buffering && !gestureShown && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <span className="flex items-center gap-2 rounded-full bg-black/75 px-4 py-2 text-xs text-fg">
            <LoaderCircle size={16} strokeWidth={1.5} className="animate-spin text-fg-2" />
            {receivedRanges && !liveOn ? 'Loading' : 'Buffering'}
          </span>
        </div>
      )}

      {/* Controls */}
      {hasPicture && (
        <div
          className={`absolute inset-x-0 bottom-0 transition-[opacity,transform] duration-300 ${controlsVisible ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-2 opacity-0'}`}
        >
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent" />
          <div className="relative px-3 pb-2 pt-10 sm:px-4 sm:pb-3">
            {/* Seek bar: the lighter stretches are the parts received (or buffered) so far */}
            <div
              ref={progressRef}
              role="slider"
              tabIndex={-1}
              aria-label="Seek"
              aria-valuemin={0}
              aria-valuemax={Math.round(shownDuration)}
              aria-valuenow={Math.round(shownTime)}
              title={receivedRanges && !liveOn ? 'Lighter parts have arrived' : undefined}
              className="group/p relative mb-1 flex h-5 w-full cursor-pointer touch-none items-center"
              onPointerDown={onScrubStart}
              onPointerMove={onScrubMove}
              onPointerUp={onScrubEnd}
              onPointerCancel={() => setScrubTime(null)}
            >
              <div className="relative h-1 w-full rounded-full bg-white/20 transition-transform duration-150 group-hover/p:scale-y-150">
                {bars.map(([s, e]) => (
                  <div
                    key={`${s}-${e}`}
                    className="absolute inset-y-0 rounded-full bg-white/30"
                    style={{ left: `${s * 100}%`, width: `${Math.max(0, (e - s) * 100)}%` }}
                  />
                ))}
                <div className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${pct}%` }} />
              </div>
              <div
                className={`absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent transition-opacity ${scrubTime !== null ? 'opacity-100' : 'opacity-0 group-hover/p:opacity-100'}`}
                style={{ left: `${pct}%` }}
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1">
                <button type="button" onClick={doToggle} aria-label={playing ? 'Pause' : 'Play'} className={ctrl}>
                  {playing || waitingShown
                    ? <Pause size={18} strokeWidth={1.5} fill="currentColor" />
                    : <Play size={18} strokeWidth={1.5} fill="currentColor" />}
                </button>

                <button type="button" onClick={doStop} aria-label="Stop" title="Stop" className={ctrl}>
                  <Square size={16} strokeWidth={1.5} fill="currentColor" />
                </button>

                <div className="relative flex items-center" onMouseEnter={() => setShowVolSlider(true)} onMouseLeave={() => setShowVolSlider(false)}>
                  <button type="button" onClick={toggleMute} aria-label={isMuted ? 'Unmute' : 'Mute'} className={ctrl}>
                    {volumeShown === 0 ? <VolumeX size={18} strokeWidth={1.5} /> : <Volume2 size={18} strokeWidth={1.5} />}
                  </button>
                  {showVolSlider && (
                    <div className="absolute left-full ml-1 hidden h-8 items-center rounded-lg border border-line bg-card px-3 sm:flex">
                      <input
                        type="range" min="0" max="1" step="0.05" value={volumeShown}
                        onChange={(e) => changeVolume(parseFloat(e.target.value))}
                        aria-label="Volume"
                        className="w-20"
                        style={{ background: `linear-gradient(to right, rgb(var(--fg) / 0.8) ${volumeShown * 100}%, rgb(var(--fg) / 0.2) ${volumeShown * 100}%)` }}
                      />
                    </div>
                  )}
                </div>

                <span className="ml-2 truncate text-xs tabular-nums text-white/80">
                  {formatTime(shownTime)} / {formatTime(shownDuration)}
                  {!liveOn && receivedRanges && receivedPercent !== null && receivedPercent < 100 && (
                    <span className="hidden text-white/50 sm:inline"> · {receivedPercent}% received</span>
                  )}
                </span>
              </div>

              <div className="flex flex-shrink-0 items-center gap-1">
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setMenu((m) => (m === 'speed' ? null : 'speed'))}
                    aria-label="Playback speed"
                    aria-expanded={menu === 'speed'}
                    className="h-8 rounded-lg px-2 text-xs tabular-nums text-white/80 transition-colors hover:bg-white/10"
                  >
                    {speedShown}×
                  </button>
                  {menu === 'speed' && (
                    <div className="absolute bottom-full right-0 z-10 mb-2 w-24 animate-fade overflow-hidden rounded-lg border border-line bg-card py-1">
                      {SPEEDS.map((s) => (
                        <button
                          type="button"
                          key={s}
                          onClick={() => chooseSpeed(s)}
                          className={`${menuItem} ${s === speedShown ? 'text-fg' : 'text-fg-2'}`}
                        >
                          {s}×
                          {s === speedShown && <Check size={16} strokeWidth={1.5} className="text-accent" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {qualityMenu && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setMenu((m) => (m === 'quality' ? null : 'quality'))}
                      aria-label={`Quality, ${qualityLabel(quality)}`}
                      aria-expanded={menu === 'quality'}
                      title="Quality"
                      className="h-8 rounded-lg px-2 text-xs tabular-nums text-white/80 transition-colors hover:bg-white/10"
                    >
                      {qualityLabel(quality)}
                    </button>
                    {menu === 'quality' && (
                      <div className="absolute bottom-full right-0 z-10 mb-2 w-28 animate-fade overflow-hidden rounded-lg border border-line bg-card py-1" role="group" aria-label="Quality">
                        {qualities.map((q) => (
                          <button
                            type="button"
                            key={q.id}
                            onClick={() => chooseQuality(q.id)}
                            aria-pressed={q.id === quality}
                            className={`${menuItem} ${q.id === quality ? 'text-fg' : 'text-fg-2'}`}
                          >
                            {q.label}
                            {q.id === quality && <Check size={16} strokeWidth={1.5} className="text-accent" />}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <button type="button" onClick={toggleFullscreen} aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'} className={ctrl}>
                  {isFullscreen ? <Minimize size={18} strokeWidth={1.5} /> : <Maximize size={18} strokeWidth={1.5} />}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
