/**
 * useWebRTC: the room's group call, peer-to-peer.
 *
 * Everyone in the call connects directly to everyone else (a mesh), which is fine for
 * the six people a room holds. The server keeps the list of who is in the call and
 * passes signaling between them. For each pair, whoever joined the call later makes the
 * offer, so two people never offer to each other at once.
 *
 * As more people join, each person's outgoing video is sent smaller and at a lower
 * bitrate, so the upload stays manageable on a home connection.
 *
 * callStatus: idle -> joining (asking for camera/mic) -> waiting (no one else yet)
 *             -> connecting -> connected. Back to idle on leaving.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { RTC_CONFIG } from '../lib/config';

const ALONE_TIMEOUT_MS = 60 * 1000;
// How long a call waits for the room connection to come back before it ends.
const RECONNECT_GRACE_MS = 20 * 1000;
const RETRY_DELAY_MS = 2000;
const MAX_QUEUED_CANDIDATES = 200;

// Outgoing video per connection, by how many other people are in the call.
const videoQualityFor = (others) => {
  if (others <= 1) return { maxBitrate: 1_500_000, scaleResolutionDownBy: 1 };
  if (others === 2) return { maxBitrate: 900_000, scaleResolutionDownBy: 1.5 };
  return { maxBitrate: 450_000, scaleResolutionDownBy: 2 };
};

/**
 * `socket` is passed from the start so the call list a newcomer is sent right after joining
 * isn't missed; `joined` says whether we're in the room.
 */
export const useWebRTC = ({ socket, joined, selfId, onNotice }) => {
  const [localStream, setLocalStream] = useState(null);
  const [remotes, setRemotes] = useState([]); // [{ socketId, seat, stream, state, video }]
  const [phase, setPhase] = useState('idle'); // idle | joining | in
  const [members, setMembers] = useState([]); // who is in the call: [{ socketId, seat, video, order }]
  const [dismissed, setDismissed] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [availableDevices, setAvailableDevices] = useState({ cameras: [], microphones: [] });
  const [selectedCamera, setSelectedCameraState] = useState('');
  const [selectedMic, setSelectedMicState] = useState('');

  const phaseRef = useRef('idle');
  const peersRef = useRef(new Map()); // socketId -> { pc, stream, state, pendingIce, offerer, retried }
  const queuedIceRef = useRef(new Map()); // socketId -> candidates that arrived before their offer
  const membersRef = useRef([]);
  const ackedRef = useRef(false); // the server has listed us in the call
  const localStreamRef = useRef(null);
  const aloneTimerRef = useRef(null);
  const socketRef = useRef(socket);
  socketRef.current = socket;
  const joinedRef = useRef(joined);
  joinedRef.current = joined;
  const selfRef = useRef(selfId);
  selfRef.current = selfId;
  const noticeRef = useRef(onNotice);
  noticeRef.current = onNotice;
  const devicesRef = useRef({ camera: '', mic: '' });

  const setPhaseBoth = useCallback((value) => {
    phaseRef.current = value;
    setPhase(value);
  }, []);

  const emit = useCallback((event, payload = {}) => {
    const s = socketRef.current;
    if (s && s.connected) s.emit(event, payload);
  }, []);

  const notice = useCallback((message) => noticeRef.current?.(message), []);

  const publishRemotes = useCallback(() => {
    const list = [];
    peersRef.current.forEach((peer, socketId) => {
      const member = membersRef.current.find((m) => m.socketId === socketId);
      list.push({
        socketId,
        seat: member ? member.seat : 0,
        video: member ? member.video : false,
        stream: peer.stream,
        state: peer.state,
      });
    });
    list.sort((a, b) => a.seat - b.seat);
    setRemotes(list);
  }, []);

  // ── Devices ─────────────────────────────────────────────────────
  // Lists devices without asking for permission. Labels appear once a call has
  // been allowed to use the camera/microphone.
  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cameras = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
      const microphones = devices.filter((d) => d.kind === 'audioinput' && d.deviceId);
      setAvailableDevices({ cameras, microphones });
    } catch (err) {
      console.warn('Could not list media devices:', err);
    }
  }, []);

  const getMedia = useCallback(async (withVideo) => {
    const { camera, mic } = devicesRef.current;
    const audio = mic ? { deviceId: { exact: mic } } : true;
    const video = camera ? { deviceId: { exact: camera } } : true;
    if (withVideo) {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio, video });
      } catch (err) {
        // No camera, or camera refused: carry on with audio only.
        console.warn('Camera unavailable, continuing with audio only:', err && err.name);
      }
    }
    return navigator.mediaDevices.getUserMedia({ audio, video: false });
  }, []);

  // ── Per-person connections ──────────────────────────────────────
  const applyQuality = useCallback(async () => {
    const others = Math.max(1, membersRef.current.length - 1);
    const quality = videoQualityFor(others);
    const tasks = [];
    peersRef.current.forEach(({ pc }) => {
      pc.getSenders().forEach((sender) => {
        if (!sender.track || sender.track.kind !== 'video') return;
        const params = sender.getParameters();
        if (!params.encodings || !params.encodings.length) return; // not negotiated yet
        params.encodings = params.encodings.map((e) => ({ ...e, ...quality }));
        tasks.push(sender.setParameters(params).catch(() => {}));
      });
    });
    await Promise.all(tasks);
  }, []);

  const closePeer = useCallback((socketId) => {
    const peer = peersRef.current.get(socketId);
    if (!peer) return;
    peersRef.current.delete(socketId);
    clearTimeout(peer.retryTimer);
    peer.pc.onicecandidate = null;
    peer.pc.ontrack = null;
    peer.pc.onconnectionstatechange = null;
    try { peer.pc.close(); } catch { /* already closed */ }
  }, []);

  const flush = useCallback(async (peer) => {
    const queued = peer.pendingIce.splice(0);
    for (const candidate of queued) await peer.pc.addIceCandidate(candidate).catch(() => {});
  }, []);

  // Defined below; connection failures call back into it.
  const offerToRef = useRef(null);

  const createPeer = useCallback((socketId, { offerer }) => {
    closePeer(socketId);
    const pc = new RTCPeerConnection(RTC_CONFIG);
    const peer = {
      pc,
      stream: null,
      state: 'connecting',
      pendingIce: queuedIceRef.current.get(socketId) || [],
      offerer,
      retried: false,
    };
    queuedIceRef.current.delete(socketId);
    peersRef.current.set(socketId, peer);

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) emit('webrtc-ice-candidate', { to: socketId, candidate: candidate.toJSON() });
    };
    pc.ontrack = ({ track }) => {
      const tracks = peer.stream ? peer.stream.getTracks().filter((t) => t.kind !== track.kind) : [];
      // A fresh stream object so the <video> element picks up the new track.
      peer.stream = new MediaStream([...tracks, track]);
      publishRemotes();
    };
    pc.onconnectionstatechange = () => {
      if (peersRef.current.get(socketId) !== peer) return;
      const state = pc.connectionState;
      if (state === 'connected') {
        peer.state = 'connected';
        applyQuality();
      } else if (state === 'disconnected') {
        peer.state = 'reconnecting';
      } else if (state === 'failed') {
        const retried = peer.retried;
        closePeer(socketId);
        // The person who made the offer tries once more; the other side waits for it.
        if (peer.offerer && !retried && phaseRef.current === 'in') {
          const timer = setTimeout(() => offerToRef.current?.(socketId, { retried: true }), RETRY_DELAY_MS);
          peersRef.current.set(socketId, { ...peer, pc, state: 'connecting', retryTimer: timer });
        } else if (peer.offerer || retried) {
          const seat = membersRef.current.find((m) => m.socketId === socketId)?.seat;
          notice(`Couldn't connect to ${seat ? `Seat ${seat}` : 'someone'} in the call. A TURN server may be needed on this network.`);
        }
      }
      publishRemotes();
    };

    const stream = localStreamRef.current;
    if (offerer && stream) {
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      // Still receive everything, even without a camera of our own.
      if (!stream.getAudioTracks().length) pc.addTransceiver('audio', { direction: 'recvonly' });
      if (!stream.getVideoTracks().length) pc.addTransceiver('video', { direction: 'recvonly' });
    }
    publishRemotes();
    return peer;
  }, [emit, closePeer, publishRemotes, applyQuality, notice]);

  const offerTo = useCallback(async (socketId, { retried = false } = {}) => {
    if (phaseRef.current !== 'in') return;
    const peer = createPeer(socketId, { offerer: true });
    peer.retried = retried;
    try {
      const offer = await peer.pc.createOffer();
      if (peersRef.current.get(socketId) !== peer) return;
      await peer.pc.setLocalDescription(offer);
      emit('webrtc-offer', { to: socketId, offer: peer.pc.localDescription.toJSON() });
    } catch (err) {
      console.error('Could not make a call offer:', err);
      closePeer(socketId);
      publishRemotes();
    }
  }, [createPeer, emit, closePeer, publishRemotes]);
  offerToRef.current = offerTo;

  // ── Leaving ─────────────────────────────────────────────────────
  const teardown = useCallback(() => {
    clearTimeout(aloneTimerRef.current);
    aloneTimerRef.current = null;
    [...peersRef.current.keys()].forEach(closePeer);
    queuedIceRef.current.clear();
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    ackedRef.current = false;
    setLocalStream(null);
    setRemotes([]);
    setIsMuted(false);
    setIsCameraOff(false);
    setPhaseBoth('idle');
  }, [closePeer, setPhaseBoth]);

  const leaveCall = useCallback(() => {
    const wasIn = phaseRef.current !== 'idle';
    teardown();
    if (wasIn) emit('call-leave');
  }, [teardown, emit]);

  // ── Joining ─────────────────────────────────────────────────────
  const joinCall = useCallback(async (withVideo = true) => {
    if (!joinedRef.current || phaseRef.current !== 'idle') return;
    setPhaseBoth('joining');
    setDismissed(true);
    try {
      const stream = await getMedia(withVideo);
      if (phaseRef.current !== 'joining') {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      localStreamRef.current = stream;
      setLocalStream(stream);
      setIsCameraOff(stream.getVideoTracks().length === 0);
      refreshDevices();
      ackedRef.current = false;
      setPhaseBoth('in');
      emit('call-join', { video: stream.getVideoTracks().length > 0 });
    } catch (err) {
      console.error('Could not join the call:', err);
      teardown();
      notice("Couldn't access your camera or microphone");
    }
  }, [getMedia, refreshDevices, emit, teardown, notice, setPhaseBoth]);

  const dismissInvite = useCallback(() => setDismissed(true), []);

  // ── Controls ────────────────────────────────────────────────────
  const toggleMute = useCallback(() => {
    const tracks = localStreamRef.current?.getAudioTracks() || [];
    if (!tracks.length) return;
    const muted = tracks[0].enabled;
    tracks.forEach((t) => { t.enabled = !muted; });
    setIsMuted(muted);
  }, []);

  const toggleCamera = useCallback(() => {
    const tracks = localStreamRef.current?.getVideoTracks() || [];
    if (!tracks.length) return;
    const off = tracks[0].enabled;
    tracks.forEach((t) => { t.enabled = !off; });
    setIsCameraOff(off);
  }, []);

  /** Switches camera or microphone, including in the middle of a call. */
  const switchDevice = useCallback(async (kind, deviceId) => {
    devicesRef.current = { ...devicesRef.current, [kind === 'video' ? 'camera' : 'mic']: deviceId };
    if (kind === 'video') setSelectedCameraState(deviceId);
    else setSelectedMicState(deviceId);

    const stream = localStreamRef.current;
    if (!stream || !deviceId) return;
    const old = kind === 'video' ? stream.getVideoTracks()[0] : stream.getAudioTracks()[0];
    if (!old) return;
    try {
      const fresh = await navigator.mediaDevices.getUserMedia(
        kind === 'video' ? { video: { deviceId: { exact: deviceId } } } : { audio: { deviceId: { exact: deviceId } } }
      );
      const track = kind === 'video' ? fresh.getVideoTracks()[0] : fresh.getAudioTracks()[0];
      track.enabled = old.enabled;
      const swaps = [];
      peersRef.current.forEach(({ pc }) => {
        const sender = pc.getSenders().find((s) => s.track === old);
        if (sender) swaps.push(sender.replaceTrack(track));
      });
      await Promise.all(swaps);
      stream.removeTrack(old);
      old.stop();
      stream.addTrack(track);
      const updated = new MediaStream(stream.getTracks());
      localStreamRef.current = updated;
      setLocalStream(updated);
    } catch (err) {
      console.warn('Could not switch device:', err);
      notice("Couldn't switch to that device");
    }
  }, [notice]);

  const setSelectedCamera = useCallback((id) => switchDevice('video', id), [switchDevice]);
  const setSelectedMic = useCallback((id) => switchDevice('audio', id), [switchDevice]);

  // ── Signaling ───────────────────────────────────────────────────
  const handlers = useRef({});
  handlers.current = {
    members: ({ members: list } = {}) => {
      const next = Array.isArray(list) ? list : [];
      membersRef.current = next;
      setMembers(next);
      if (!next.length) setDismissed(false); // the call ended: a new one may invite us again

      if (phaseRef.current !== 'in') return;
      const me = next.find((m) => m.socketId === selfRef.current);
      if (!me) {
        // Listed before, not now: the server dropped us from the call.
        if (ackedRef.current) teardown();
        return;
      }
      ackedRef.current = true;

      const present = new Set(next.map((m) => m.socketId));
      [...peersRef.current.keys()].forEach((id) => {
        if (!present.has(id)) closePeer(id);
      });
      next.forEach((m) => {
        // We joined after them: we make the offer. They'll offer to us otherwise.
        if (m.socketId !== me.socketId && m.order < me.order && !peersRef.current.has(m.socketId)) {
          offerTo(m.socketId);
        }
      });
      publishRemotes();
      applyQuality();
    },
    offer: async ({ fromSocketId: from, offer } = {}) => {
      if (!from || !offer || typeof offer.sdp !== 'string' || phaseRef.current !== 'in') return;
      const existing = peersRef.current.get(from);
      if (existing && existing.pc.signalingState === 'have-local-offer') {
        // Both offered (shouldn't happen with join order): the larger socket id keeps its offer.
        if ((selfRef.current || '') > from) return;
      }
      const peer = createPeer(from, { offerer: false });
      try {
        await peer.pc.setRemoteDescription(offer);
        const stream = localStreamRef.current;
        // Added after the offer so the tracks ride on the offer's sections.
        if (stream) stream.getTracks().forEach((track) => peer.pc.addTrack(track, stream));
        await flush(peer);
        const answer = await peer.pc.createAnswer();
        if (peersRef.current.get(from) !== peer) return;
        await peer.pc.setLocalDescription(answer);
        emit('webrtc-answer', { to: from, answer: peer.pc.localDescription.toJSON() });
        applyQuality();
      } catch (err) {
        console.error('Could not answer a call offer:', err);
        closePeer(from);
        publishRemotes();
      }
    },
    answer: async ({ fromSocketId: from, answer } = {}) => {
      const peer = peersRef.current.get(from);
      if (!peer || !answer || peer.pc.signalingState !== 'have-local-offer') return;
      try {
        await peer.pc.setRemoteDescription(answer);
        await flush(peer);
        applyQuality();
      } catch (err) {
        console.error('Bad call answer:', err);
        closePeer(from);
        publishRemotes();
      }
    },
    candidate: ({ fromSocketId: from, candidate } = {}) => {
      if (!from || !candidate) return;
      const peer = peersRef.current.get(from);
      // Candidates can arrive before the offer or the answer; keep them until then.
      if (!peer || !peer.pc.remoteDescription) {
        const queue = peer ? peer.pendingIce : (queuedIceRef.current.get(from) || []);
        if (queue.length < MAX_QUEUED_CANDIDATES) queue.push(candidate);
        if (!peer) queuedIceRef.current.set(from, queue);
        return;
      }
      peer.pc.addIceCandidate(candidate).catch(() => {});
    },
  };

  useEffect(() => {
    if (!socket) return undefined;
    const onMembers = (p) => handlers.current.members(p);
    const onOffer = (p) => handlers.current.offer(p);
    const onAnswer = (p) => handlers.current.answer(p);
    const onCandidate = (p) => handlers.current.candidate(p);
    socket.on('call-members', onMembers);
    socket.on('webrtc-offer', onOffer);
    socket.on('webrtc-answer', onAnswer);
    socket.on('webrtc-ice-candidate', onCandidate);
    return () => {
      socket.off('call-members', onMembers);
      socket.off('webrtc-offer', onOffer);
      socket.off('webrtc-answer', onAnswer);
      socket.off('webrtc-ice-candidate', onCandidate);
    };
  }, [socket]);

  // We reconnected with a new socket: our old connections are gone, so join again.
  const lastSelf = useRef(selfId);
  useEffect(() => {
    if (lastSelf.current === selfId) return;
    lastSelf.current = selfId;
    if (!selfId || phaseRef.current !== 'in') return;
    [...peersRef.current.keys()].forEach(closePeer);
    publishRemotes();
    ackedRef.current = false;
    emit('call-join', { video: (localStreamRef.current?.getVideoTracks().length || 0) > 0 });
  }, [selfId, closePeer, publishRemotes, emit]);

  // Lost the room connection: drop the connections and wait for it to come back (the
  // effect above then joins again). If it doesn't, the call ends.
  useEffect(() => {
    if (joined) return undefined;
    membersRef.current = [];
    setMembers([]);
    if (phaseRef.current === 'idle') return undefined;
    [...peersRef.current.keys()].forEach(closePeer);
    publishRemotes();
    const timer = setTimeout(() => {
      if (phaseRef.current === 'idle') return;
      teardown();
      notice('Lost the connection, so the call ended');
    }, RECONNECT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [joined, closePeer, publishRemotes, teardown, notice]);

  // Alone in the call for a minute: hang up so the camera doesn't stay on for nothing.
  const othersInCall = members.filter((m) => m.socketId !== selfId).length;
  useEffect(() => {
    clearTimeout(aloneTimerRef.current);
    aloneTimerRef.current = null;
    if (phase !== 'in' || othersInCall > 0) return undefined;
    aloneTimerRef.current = setTimeout(() => {
      if (phaseRef.current !== 'in') return;
      leaveCall();
      notice('No one joined, so the call ended');
    }, ALONE_TIMEOUT_MS);
    return () => clearTimeout(aloneTimerRef.current);
  }, [phase, othersInCall, leaveCall, notice]);

  useEffect(() => {
    refreshDevices();
    const md = navigator.mediaDevices;
    md?.addEventListener?.('devicechange', refreshDevices);
    return () => md?.removeEventListener?.('devicechange', refreshDevices);
  }, [refreshDevices]);

  // Leaving the page hangs up.
  const leaveRef = useRef(leaveCall);
  leaveRef.current = leaveCall;
  useEffect(() => () => leaveRef.current(), []);

  // ── Derived state ───────────────────────────────────────────────
  let callStatus = phase;
  if (phase === 'in') {
    if (othersInCall === 0) callStatus = 'waiting';
    else if (remotes.some((r) => r.state === 'connected')) callStatus = 'connected';
    else callStatus = 'connecting';
  }
  const others = members.filter((m) => m.socketId !== selfId);
  const invite = phase === 'idle' && !dismissed && others.length
    ? { members: others, hasVideo: others.some((m) => m.video) }
    : null;

  return {
    localStream,
    remotes,
    members,
    callStatus,
    inCall: phase !== 'idle',
    invite,
    isMuted,
    isCameraOff,
    availableDevices,
    selectedCamera,
    selectedMic,
    setSelectedCamera,
    setSelectedMic,
    refreshDevices,
    joinCall,
    leaveCall,
    dismissInvite,
    toggleMute,
    toggleCamera,
  };
};
