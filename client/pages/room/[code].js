import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import {
  ArrowLeft, Check, Copy, LoaderCircle, MessageCircle, Phone, TriangleAlert, Users, Video, X,
} from 'lucide-react';
import { useSocket } from '../../hooks/useSocket';
import { useWebRTC } from '../../hooks/useWebRTC';
import { useFileStream } from '../../hooks/useFileStream';
import { useActivityHeartbeat } from '../../hooks/useActivityHeartbeat';
import { useLayoutMode } from '../../hooks/useLayoutMode';
import { useLiveStream } from '../../hooks/useLiveStream';
import { getClientId } from '../../lib/ids';
import VideoPlayer from '../../components/VideoPlayer';
import ChatPanel from '../../components/ChatPanel';
import VideoCallPanel from '../../components/VideoCallPanel';
import MediaUpload from '../../components/MediaUpload';
import UserStatus from '../../components/UserStatus';
import { transferView } from '../../components/StreamProgress';
import Seats from '../../components/Seats';
import Wordmark from '../../components/Wordmark';
import { ROOM_SIZE, seatName } from '../../lib/seats';
import {
  isLiveQuality, loadQuality, qualitiesFor, qualityLabel, saveQuality,
} from '../../lib/live/quality';

const ROOM_CODE_RE = /^\d{5}$/;
const NOTICE_MS = 6000;
const REDIRECT_MS = 5000;

const bySeat = (a, b) => a.seat - b.seat;

const PANELS = [
  { id: 'chat', label: 'Chat', Icon: MessageCircle },
  { id: 'call', label: 'Call', Icon: Video },
  { id: 'status', label: 'People', Icon: Users },
];

const copyText = async (text) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard API is unavailable on plain-http pages; fall back to a hidden textarea.
    try {
      const el = document.createElement('textarea');
      el.value = text;
      el.setAttribute('readonly', '');
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(el);
      return ok;
    } catch {
      return false;
    }
  }
};

function FullScreenMessage({ title, detail, actions }) {
  return (
    <div className="min-app-h flex items-center justify-center bg-page px-6 py-10">
      <div className="w-full max-w-sm animate-rise text-center">
        <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-line bg-raised text-fg-2">
          <TriangleAlert size={18} strokeWidth={1.5} />
        </span>
        <h1 className="mt-4 text-xl font-medium text-fg">{title}</h1>
        {detail && <p className="mt-2 text-sm text-fg-2">{detail}</p>}
        {actions && <div className="mt-6 flex flex-wrap justify-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}

export default function RoomPage() {
  const router = useRouter();
  const roomCode = typeof router.query.code === 'string' ? router.query.code : '';
  const validCode = ROOM_CODE_RE.test(roomCode);

  const { socket, connectionState, latency, serverNow } = useSocket(router.isReady && validCode);

  // ─── Room state ─────────────────────────────────────────────────
  const [joined, setJoined] = useState(false);
  const [mySocketId, setMySocketId] = useState('');
  const [mySeat, setMySeat] = useState(0);
  const [maxUsers, setMaxUsers] = useState(ROOM_SIZE);
  const [members, setMembers] = useState([]); // everyone else, by seat: [{ socketId, seat }]
  const [fatal, setFatal] = useState(null); // { message, redirect }
  const [idleWarning, setIdleWarning] = useState(null); // seconds left

  // ─── Media state ────────────────────────────────────────────────
  // { url, name, type, size, source: 'local' | 'remote', from, fileId }
  const [media, setMedia] = useState(null);
  const [isBuffering, setIsBuffering] = useState(false);
  const [bufferingPeers, setBufferingPeers] = useState([]); // socket ids of others who are loading
  // The quality you watch other people's films at: 'original' (the file) or a lower stream.
  const [quality, setQuality] = useState('original');
  const [source, setSource] = useState({ fileId: null, height: 0 }); // the film's height, once known
  const playerVideoRef = useRef(null);

  // ─── UI state ───────────────────────────────────────────────────
  const mode = useLayoutMode(); // 'side' | 'stacked' | 'compact'
  const compact = mode === 'compact';
  const [sidePanel, setSidePanel] = useState('chat');
  const [drawerOpen, setDrawerOpen] = useState(false); // the sliding panel in the compact layout
  const [unreadChat, setUnreadChat] = useState(0);
  const [notice, setNotice] = useState(null); // { id, text }
  const [copied, setCopied] = useState(false);

  const othersPresent = members.length > 0;
  const peerIds = useMemo(() => members.map((m) => m.socketId), [members]);
  const membersRef = useRef(members);
  membersRef.current = members;
  const nameOf = useCallback(
    (socketId) => seatName(membersRef.current.find((m) => m.socketId === socketId)?.seat),
    []
  );
  const mediaRef = useRef(media);
  mediaRef.current = media;
  const isPlayingRef = useRef(false);
  const isInCallRef = useRef(false);
  const chatVisible = sidePanel === 'chat' && (!compact || drawerOpen);
  const chatVisibleRef = useRef(chatVisible);
  chatVisibleRef.current = chatVisible;
  const compactRef = useRef(compact);
  compactRef.current = compact;
  const noticeId = useRef(0);

  const showNotice = useCallback((text) => {
    noticeId.current += 1;
    setNotice({ id: noticeId.current, text });
  }, []);

  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice((n) => (n && n.id === notice.id ? null : n)), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);

  // ─── Lower qualities ────────────────────────────────────────────
  useEffect(() => {
    setQuality(loadQuality());
  }, []);

  const isVideo = Boolean(media) && !(media.type || '').startsWith('audio');
  const senderHere = Boolean(media && media.source === 'remote' && media.from)
    && members.some((m) => m.socketId === media.from);
  const sourceHeight = media && source.fileId === media.fileId ? source.height : 0;
  // Only qualities below the film's own: a 720p film offers 480p, not 1080p.
  const qualityOptions = qualitiesFor(sourceHeight);
  const viewQuality = qualityOptions.some((q) => q.id === quality) ? quality : 'original';
  const watch = joined && senderHere && isVideo && isLiveQuality(viewQuality)
    ? { fileId: media.fileId, from: media.from, quality: viewQuality }
    : null;
  const viewQualityRef = useRef(viewQuality);
  viewQualityRef.current = viewQuality;

  const chooseQuality = useCallback((id) => {
    setQuality(id);
    saveQuality(id);
  }, []);

  const handleSourceHeight = useCallback((height) => {
    const current = mediaRef.current;
    if (current) setSource({ fileId: current.fileId, height });
  }, []);

  // The sharer can't stream, or the stream kept failing: back to the file, for this visit.
  const handleLiveFallback = useCallback((reason) => {
    const from = mediaRef.current && mediaRef.current.from;
    const label = qualityLabel(viewQualityRef.current);
    setQuality('original');
    showNotice(reason === 'unsupported'
      ? `${nameOf(from)}'s browser can't send lower qualities, playing the original`
      : `Couldn't keep ${label} going, back to the original`);
  }, [showNotice, nameOf]);

  const live = useLiveStream({
    socket: joined ? socket : null,
    selfId: mySocketId,
    peers: joined ? peerIds : [],
    localFileId: media && media.source === 'local' && isVideo ? media.fileId : null,
    mediaElementRef: playerVideoRef,
    watch,
    onFallback: handleLiveFallback,
  });
  const watchingLive = Boolean(watch) && live.view.status === 'live';

  // ─── File sharing ───────────────────────────────────────────────
  const { outgoing, incoming, sendFile, clearFile, discardIncoming } = useFileStream({
    socket,
    selfId: mySocketId,
    peers: joined ? peerIds : [],
    serverNow,
    // While you watch a lower quality the file waits, so your connection carries only the stream.
    holdIncoming: watchingLive,
    onIncoming: ({ fileId, from, name, size, mimeType, url }) => {
      setMedia((prev) => {
        // The same file resuming: keep whatever URL is already playing.
        if (prev && prev.source === 'remote' && prev.fileId === fileId && prev.url) return { ...prev, from };
        return { url, name, type: mimeType, size, source: 'remote', from, fileId };
      });
    },
    onIncomingReady: ({ fileId, url }) => {
      const current = mediaRef.current;
      if (!current || current.source !== 'remote' || current.fileId !== fileId) {
        URL.revokeObjectURL(url);
        return;
      }
      setMedia((prev) => (prev && prev.fileId === fileId ? { ...prev, url } : prev));
    },
    onIncomingCancelled: ({ fileId, from }) => {
      const current = mediaRef.current;
      if (!current || current.source !== 'remote' || (fileId && current.fileId !== fileId)) return;
      showNotice(`${nameOf(from)} stopped sharing their file`);
      setMedia(null);
    },
  });

  // Release object URLs once nothing plays them.
  const mediaUrl = media ? media.url : null;
  useEffect(() => {
    if (!mediaUrl || !mediaUrl.startsWith('blob:')) return undefined;
    return () => URL.revokeObjectURL(mediaUrl);
  }, [mediaUrl]);

  // ─── Video call ─────────────────────────────────────────────────
  const call = useWebRTC({ socket, joined, selfId: mySocketId, onNotice: showNotice });
  isInCallRef.current = call.inCall;
  const callMemberIds = new Set(call.members.map((m) => m.socketId));

  useActivityHeartbeat({ socket: joined ? socket : null, isPlayingRef, isInCallRef });

  // ─── Joining and room events ────────────────────────────────────
  useEffect(() => {
    if (!socket) return undefined;

    const join = () => socket.emit('join-room', { roomCode, clientId: getClientId() });

    const onRoomJoined = ({ socketId, seat, maxUsers: max, members: others }) => {
      setJoined(true);
      setMySocketId(socketId);
      setMySeat(seat);
      if (max) setMaxUsers(max);
      setMembers(Array.isArray(others) ? [...others].sort(bySeat) : []);
      setBufferingPeers([]);
      setIdleWarning(null);
    };
    const onUserJoined = ({ socketId, seat, replacedSocketId }) => {
      setMembers((prev) => [
        ...prev.filter((m) => m.socketId !== socketId && m.socketId !== replacedSocketId && m.seat !== seat),
        { socketId, seat },
      ].sort(bySeat));
      if (replacedSocketId) setBufferingPeers((prev) => prev.filter((id) => id !== replacedSocketId));
    };
    const onUserLeft = ({ socketId }) => {
      setMembers((prev) => prev.filter((m) => m.socketId !== socketId));
      setBufferingPeers((prev) => prev.filter((id) => id !== socketId));
    };
    const onRoomError = ({ message, fatal: isFatal } = {}) => {
      if (isFatal) setFatal({ message: message || 'Could not join the room', redirect: true });
      else if (message) showNotice(message);
    };
    const onKicked = ({ reason } = {}) => {
      setFatal({ message: reason ? `Disconnected: ${reason}` : 'Disconnected from the room', redirect: false });
    };
    const onIdleWarning = ({ secondsLeft } = {}) => setIdleWarning(secondsLeft || 120);
    const onPeerBuffering = ({ fromSocketId, buffering } = {}) => {
      if (!fromSocketId) return;
      setBufferingPeers((prev) => {
        const rest = prev.filter((id) => id !== fromSocketId);
        return buffering ? [...rest, fromSocketId] : rest;
      });
    };
    const onDisconnect = () => {
      // Socket.io reconnects by itself; 'connect' then joins again with the same client id.
      setJoined(false);
      setMembers([]);
      setBufferingPeers([]);
    };

    socket.on('connect', join);
    socket.on('disconnect', onDisconnect);
    socket.on('room-joined', onRoomJoined);
    socket.on('user-joined', onUserJoined);
    socket.on('user-left', onUserLeft);
    socket.on('room-error', onRoomError);
    socket.on('kicked', onKicked);
    socket.on('idle-warning', onIdleWarning);
    socket.on('media-buffering', onPeerBuffering);
    if (socket.connected) join();

    return () => {
      socket.off('connect', join);
      socket.off('disconnect', onDisconnect);
      socket.off('room-joined', onRoomJoined);
      socket.off('user-joined', onUserJoined);
      socket.off('user-left', onUserLeft);
      socket.off('room-error', onRoomError);
      socket.off('kicked', onKicked);
      socket.off('idle-warning', onIdleWarning);
      socket.off('media-buffering', onPeerBuffering);
    };
  }, [socket, roomCode, showNotice]);

  // Disconnected for good: hang up so the camera doesn't stay on behind the message.
  const { leaveCall } = call;
  useEffect(() => {
    if (fatal) leaveCall();
  }, [fatal, leaveCall]);

  // A room that can't be joined sends you home after a moment.
  useEffect(() => {
    if (!fatal || !fatal.redirect) return undefined;
    const t = setTimeout(() => router.push('/'), REDIRECT_MS);
    return () => clearTimeout(t);
  }, [fatal, router]);

  // ─── Media actions ──────────────────────────────────────────────
  const handleFileSelected = useCallback((file, mimeType) => {
    const fileId = sendFile(file, mimeType);
    setMedia({
      url: URL.createObjectURL(file),
      name: file.name,
      type: mimeType,
      size: file.size,
      source: 'local',
      from: null,
      fileId,
    });
  }, [sendFile]);

  const clearLocalMedia = useCallback(() => {
    clearFile();
    setMedia((prev) => (prev && prev.source === 'local' ? null : prev));
  }, [clearFile]);

  const stopIncoming = useCallback(() => {
    discardIncoming({ notify: true });
    setMedia((prev) => (prev && prev.source === 'remote' ? null : prev));
  }, [discardIncoming]);

  // ─── Call actions ───────────────────────────────────────────────
  const { joinCall, dismissInvite, refreshDevices } = call;

  const handleJoinCall = useCallback((withVideo) => {
    setSidePanel('call');
    if (compactRef.current) setDrawerOpen(true);
    joinCall(withVideo);
  }, [joinCall]);

  useEffect(() => {
    if (sidePanel === 'call') refreshDevices();
  }, [sidePanel, refreshDevices]);

  // ─── UI actions ─────────────────────────────────────────────────
  // In the compact layout the tabs also open and close the sliding panel.
  const openPanel = useCallback((id) => {
    if (compact && drawerOpen && sidePanel === id) {
      setDrawerOpen(false);
      return;
    }
    setSidePanel(id);
    if (compact) setDrawerOpen(true);
  }, [compact, drawerOpen, sidePanel]);

  useEffect(() => {
    if (chatVisible) setUnreadChat(0);
  }, [chatVisible]);

  const handleIncomingChat = useCallback(() => {
    if (!chatVisibleRef.current) setUnreadChat((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!compact || !drawerOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [compact, drawerOpen]);

  const handleCopyCode = useCallback(async () => {
    if (!roomCode) return;
    if (await copyText(roomCode)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } else {
      showNotice(`Couldn't copy, the room code is ${roomCode}`);
    }
  }, [roomCode, showNotice]);

  const stayActive = useCallback(() => {
    if (socket && socket.connected) socket.emit('activity');
    setIdleWarning(null);
  }, [socket]);

  const leaveRoom = useCallback(() => {
    leaveCall();
    discardIncoming({ notify: false });
    if (socket && socket.connected) socket.emit('leave-room');
    router.push('/');
  }, [leaveCall, discardIncoming, socket, router]);

  // ─── Screens before the room ────────────────────────────────────
  if (router.isReady && !validCode) {
    return (
      <FullScreenMessage
        title="That isn't a room code"
        detail="Room codes are 5 digits"
        actions={<button type="button" onClick={() => router.push('/')} className="btn btn-md btn-primary">Go home</button>}
      />
    );
  }

  if (fatal) {
    return (
      <FullScreenMessage
        title={fatal.message}
        detail={fatal.redirect ? 'Taking you home in a moment' : null}
        actions={
          <>
            {!fatal.redirect && (
              <button type="button" onClick={() => window.location.reload()} className="btn btn-md btn-primary">
                Rejoin
              </button>
            )}
            <button type="button" onClick={() => router.push('/')} className="btn btn-md btn-secondary">
              Home
            </button>
          </>
        }
      />
    );
  }

  if (!router.isReady) {
    return (
      <div className="min-app-h flex items-center justify-center bg-page" role="status" aria-label="Loading">
        <LoaderCircle size={18} strokeWidth={1.5} className="animate-spin text-fg-3" />
      </div>
    );
  }

  // ─── Derived view state ─────────────────────────────────────────
  const watchingRemoteFile = media && media.source === 'remote';
  const incomingForMedia = watchingRemoteFile && incoming.fileId === media.fileId ? incoming : null;
  const isReceiving = ['connecting', 'receiving'].includes(incoming.status);
  const senderName = nameOf(watchingRemoteFile ? media.from : incoming.from);
  const peopleCount = members.length + 1;

  // The transfer that belongs to what's on screen: yours while you play your file, theirs while you play theirs.
  const transfer = transferView({
    outgoing: media && media.source === 'remote' ? null : outgoing,
    incoming: media && media.source === 'local' ? null : incoming,
    senderName,
    hosting: live.hosting,
    live: watch ? live.view : null,
  });
  const fileBarShown = Boolean(media) || Boolean(transfer);

  let statusText;
  let connecting = false;
  if (!joined) {
    statusText = connectionState === 'reconnecting' ? 'Reconnecting' : 'Connecting';
    connecting = true;
  } else if (outgoing.status === 'sending') {
    statusText = `Sending ${outgoing.progress}%`;
  } else if (isReceiving && !watchingLive) {
    statusText = `Receiving ${incoming.progress}%`;
  } else if (othersPresent) {
    statusText = `${peopleCount} watching`;
  } else {
    statusText = 'Waiting for others';
  }

  const people = joined
    ? [{ socketId: mySocketId, seat: mySeat, isMe: true }, ...members]
      .sort(bySeat)
      .map((p) => ({
        ...p,
        buffering: p.isMe ? isBuffering : bufferingPeers.includes(p.socketId),
        inCall: p.isMe ? call.inCall : callMemberIds.has(p.socketId),
      }))
    : [];

  const { invite } = call;
  let inviteTitle = '';
  if (invite) {
    inviteTitle = invite.members.length === 1
      ? `${seatName(invite.members[0].seat)} started a ${invite.hasVideo ? 'video' : 'voice'} call`
      : `${invite.members.length} people are on a ${invite.hasVideo ? 'video' : 'voice'} call`;
  }

  // ─── Layout ─────────────────────────────────────────────────────
  // One tree for every layout, so turning the phone never restarts the film, the chat or the call.
  const side = mode === 'side';
  const stacked = mode === 'stacked';
  const callLive = call.inCall || call.members.length > 0;
  const activePanel = PANELS.find((p) => p.id === sidePanel) || PANELS[0];

  const tabButtons = (rail) => PANELS.map(({ id, label, Icon }) => {
    const active = sidePanel === id && (!compact || drawerOpen);
    return (
      <button
        key={id}
        type="button"
        onClick={() => openPanel(id)}
        title={label}
        aria-label={label}
        aria-pressed={active}
        className={rail
          ? `relative flex h-10 w-10 items-center justify-center rounded-lg transition-colors ${active ? 'bg-raised text-fg' : 'text-fg-3 hover:bg-raised hover:text-fg'}`
          : `flex h-8 flex-1 items-center justify-center gap-2 rounded-md text-sm transition-colors ${active ? 'bg-raised text-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]' : 'text-fg-3 hover:text-fg'}`}
      >
        <Icon size={16} strokeWidth={1.5} />
        {!rail && label}
        {id === 'chat' && unreadChat > 0 && (
          <span
            className={`min-w-[18px] rounded-full bg-accent px-1 text-center text-xs leading-[18px] tabular-nums text-accent-ink ${rail ? 'absolute -right-1 -top-1' : ''}`}
          >
            {unreadChat > 9 ? '9+' : unreadChat}
          </span>
        )}
        {id === 'call' && callLive && (
          <span className={`h-1.5 w-1.5 rounded-full ${call.inCall ? 'bg-positive' : 'bg-fg-2'} ${rail ? 'absolute right-1.5 top-1.5' : ''}`} />
        )}
      </button>
    );
  });

  const fileBar = fileBarShown && (
    <MediaUpload
      variant="row"
      localFile={media && media.source === 'local' ? { name: media.name, size: media.size, type: media.type } : null}
      remoteFile={watchingRemoteFile ? { name: media.name, size: media.size, type: media.type } : null}
      senderName={senderName}
      transfer={transfer}
      onFileSelected={handleFileSelected}
      onClear={clearLocalMedia}
      onCancelTransfer={transfer && transfer.direction === 'out' ? clearLocalMedia : stopIncoming}
      othersPresent={othersPresent}
      narrow={compact}
      className={stacked ? 'px-4 sm:px-1' : 'px-1'}
    />
  );

  let bodyClass;
  let mainClass;
  let groupClass;
  let playerClass;
  let asideClass;
  if (side) {
    bodyClass = 'flex min-h-0 flex-1';
    mainClass = 'fit-area relative flex min-h-0 min-w-0 flex-1 flex-col items-center overflow-y-auto p-4 lg:p-6';
    groupClass = 'fit-player my-auto';
    playerClass = 'rounded-xl';
    asideClass = 'flex min-h-0 w-[clamp(20rem,32vw,26rem)] flex-shrink-0 flex-col border-l border-line bg-sunk';
  } else if (stacked) {
    bodyClass = 'flex min-h-0 flex-1 flex-col';
    mainClass = 'relative flex-shrink-0 sm:px-4 sm:pt-4';
    groupClass = 'fit-stacked mx-auto';
    playerClass = 'sm:rounded-xl';
    asideClass = 'flex min-h-0 flex-1 flex-col';
  } else {
    bodyClass = 'relative flex min-h-0 flex-1';
    mainClass = 'fit-area relative flex min-h-0 min-w-0 flex-1 flex-col items-center overflow-hidden bg-black';
    groupClass = 'fit-player my-auto';
    playerClass = '';
    asideClass = `absolute inset-y-0 right-14 z-20 flex w-[min(22rem,calc(100%-3.5rem))] flex-col border-l border-line bg-sunk shadow-[0_0_48px_-8px_rgba(0,0,0,0.7)] transition-[transform,visibility] duration-200 ease-soft ${
      drawerOpen ? 'visible translate-x-0' : 'invisible translate-x-full'
    }`;
  }

  let inviteClass;
  if (side) inviteClass = 'right-4 top-[6.5rem] w-72';
  else if (stacked) inviteClass = 'inset-x-3 bottom-3 sm:inset-x-auto sm:right-4 sm:w-80';
  else inviteClass = 'right-[4.25rem] top-3 w-72 max-w-[calc(100%-5rem)]';

  return (
    <>
      <Head><title>{`Room ${roomCode} · WatchTogether`}</title></Head>

      <div className="app-shell flex flex-col overflow-hidden bg-page">

        {/* ── Header (the compact layout keeps these in the side rail and the People panel) ── */}
        {!compact && (
          <header className="flex h-12 flex-shrink-0 items-center gap-1 border-b border-line bg-sunk px-2 sm:gap-2 sm:px-3">
            <button type="button" onClick={leaveRoom} className="btn btn-sm btn-ghost px-2" aria-label="Leave room">
              <ArrowLeft size={16} strokeWidth={1.5} />
              <span className="hidden sm:inline">Leave</span>
            </button>
            <Wordmark className="ml-1 mr-2 hidden lg:inline-flex" />
            <button
              type="button"
              onClick={handleCopyCode}
              title="Copy room code"
              aria-label={copied ? 'Room code copied' : `Copy room code ${roomCode}`}
              className="btn btn-sm btn-ghost px-2 tabular-nums tracking-[0.06em] text-fg"
            >
              {roomCode}
              {copied
                ? <Check size={16} strokeWidth={1.5} className="text-positive" />
                : <Copy size={16} strokeWidth={1.5} className="text-fg-3" />}
            </button>

            <div className="ml-auto flex min-w-0 items-center gap-2 pr-1 text-sm text-fg-2" role="status">
              {connecting
                ? <LoaderCircle size={16} strokeWidth={1.5} className="flex-shrink-0 animate-spin text-fg-3" />
                : (
                  <>
                    <Seats filled={peopleCount} total={maxUsers} size={12} className="sm:hidden" />
                    <Seats filled={peopleCount} total={maxUsers} size={14} className="hidden sm:inline-flex" />
                  </>
                )}
              <span className="truncate tabular-nums">{statusText}</span>
            </div>
          </header>
        )}

        <div className={bodyClass}>

          {/* ── The film ── */}
          <main className={mainClass}>
            {(idleWarning !== null || notice) && (
              <div className="pointer-events-none absolute inset-x-0 top-3 z-20 flex flex-col items-center gap-2 px-3">
                {idleWarning !== null && (
                  <div className="pointer-events-auto flex w-full max-w-md animate-rise items-center gap-3 rounded-xl border border-line-strong bg-card py-2 pl-4 pr-2 shadow-[0_12px_32px_-12px_rgba(0,0,0,0.7)]">
                    <p className="flex-1 text-sm text-fg">
                      Still there? You&apos;ll be disconnected in about {Math.max(1, Math.round(idleWarning / 60))} min
                    </p>
                    <button type="button" onClick={stayActive} className="btn btn-sm btn-primary">
                      I&apos;m here
                    </button>
                  </div>
                )}
                {notice && (
                  <div role="status" className="pointer-events-auto flex w-full max-w-md animate-rise items-center gap-3 rounded-xl border border-line-strong bg-card py-1.5 pl-4 pr-1.5 shadow-[0_12px_32px_-12px_rgba(0,0,0,0.7)]">
                    <p className="flex-1 text-sm text-fg-2">{notice.text}</p>
                    <button type="button" onClick={() => setNotice(null)} className="btn btn-icon btn-ghost" aria-label="Dismiss">
                      <X size={16} strokeWidth={1.5} />
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className={groupClass} style={{ '--below': side && fileBarShown ? '64px' : '0px' }}>
              <VideoPlayer
                className={playerClass}
                mediaUrl={media ? media.url : null}
                mediaType={media ? media.type : null}
                mediaKey={media ? media.fileId : null}
                socket={joined ? socket : null}
                serverNow={serverNow}
                members={members}
                mySeat={mySeat}
                labelFor={nameOf}
                receivedRanges={incomingForMedia && incomingForMedia.mode === 'stream' ? incomingForMedia.ranges : null}
                receivedPercent={incomingForMedia ? incomingForMedia.progress : null}
                waitingFor={watchingRemoteFile && !media.url ? { name: media.name, progress: incomingForMedia ? incomingForMedia.progress : 0 } : null}
                emptyState={
                  <MediaUpload variant="stage" onFileSelected={handleFileSelected} othersPresent={othersPresent} />
                }
                qualities={joined && senderHere && isVideo ? qualityOptions : null}
                quality={viewQuality}
                onQualityChange={chooseQuality}
                live={watch ? live.view : null}
                onSourceHeight={handleSourceHeight}
                mediaElementRef={playerVideoRef}
                onBufferingChange={setIsBuffering}
                onPlayingChange={(playing) => { isPlayingRef.current = playing; }}
              />
              {!compact && fileBar && <div className={side ? 'mt-2' : ''}>{fileBar}</div>}
            </div>
          </main>

          {/* ── Chat, call and people. They stay mounted so history and the call survive switching. ── */}
          <aside className={asideClass} aria-label={compact ? activePanel.label : undefined}>
            {compact ? (
              <div className="flex h-12 flex-shrink-0 items-center justify-between pl-4 pr-2">
                <span className="text-sm font-medium text-fg">{activePanel.label}</span>
                <button type="button" onClick={() => setDrawerOpen(false)} className="btn btn-icon btn-ghost" aria-label="Close panel">
                  <X size={16} strokeWidth={1.5} />
                </button>
              </div>
            ) : (
              <nav className={`flex-shrink-0 p-2 ${stacked ? 'border-y border-line bg-sunk' : ''}`} aria-label="Side panels">
                <div className="flex gap-0.5 rounded-lg bg-page p-0.5">{tabButtons(false)}</div>
              </nav>
            )}
            {compact && fileBar && <div className="flex-shrink-0 border-b border-line px-3">{fileBar}</div>}
            <div className={`relative min-h-0 flex-1 ${stacked ? 'bg-sunk' : ''}`}>
              <div className={sidePanel === 'chat' ? 'flex h-full flex-col pt-1' : 'hidden'}>
                <ChatPanel
                  socket={joined ? socket : null}
                  mySocketId={mySocketId}
                  othersPresent={othersPresent}
                  onIncomingMessage={handleIncomingChat}
                />
              </div>
              <div className={sidePanel === 'call' ? 'h-full overflow-y-auto pt-1' : 'hidden'}>
                <VideoCallPanel
                  localStream={call.localStream}
                  remotes={call.remotes}
                  callStatus={call.callStatus}
                  inCall={call.inCall}
                  callMembers={call.members}
                  mySeat={mySeat}
                  othersInRoom={members.length}
                  isMuted={call.isMuted}
                  isCameraOff={call.isCameraOff}
                  availableDevices={call.availableDevices}
                  selectedCamera={call.selectedCamera}
                  selectedMic={call.selectedMic}
                  setSelectedCamera={call.setSelectedCamera}
                  setSelectedMic={call.setSelectedMic}
                  onJoin={handleJoinCall}
                  onLeave={leaveCall}
                  onToggleMute={call.toggleMute}
                  onToggleCamera={call.toggleCamera}
                  onOpenSettings={refreshDevices}
                />
              </div>
              <div className={sidePanel === 'status' ? 'h-full overflow-y-auto pt-1' : 'hidden'}>
                <UserStatus
                  connectionState={connectionState}
                  people={people}
                  maxUsers={maxUsers}
                  latency={latency}
                  roomCode={roomCode}
                  onCopyCode={handleCopyCode}
                  copied={copied}
                />
              </div>
            </div>
          </aside>

          {/* ── Compact layout: the panel switcher and Leave, down the right edge ── */}
          {compact && (
            <nav className="relative z-30 flex w-14 flex-shrink-0 flex-col items-center gap-1 border-l border-line bg-sunk py-2" aria-label="Side panels">
              {tabButtons(true)}
              <span className="mt-auto pb-1 text-xs tabular-nums text-fg-3" role="status" title={statusText} aria-label={statusText}>
                {connecting
                  ? <LoaderCircle size={16} strokeWidth={1.5} className="animate-spin" />
                  : `${peopleCount}/${maxUsers}`}
              </span>
              <button
                type="button"
                onClick={leaveRoom}
                className="flex h-10 w-10 items-center justify-center rounded-lg text-fg-3 transition-colors hover:bg-raised hover:text-fg"
                aria-label="Leave room"
                title="Leave room"
              >
                <ArrowLeft size={16} strokeWidth={1.5} />
              </button>
            </nav>
          )}
        </div>
      </div>

      {/* ── A call started without you ── */}
      {invite && (
        <div role="dialog" aria-label="Call in progress" className={`fixed z-50 animate-rise ${inviteClass}`}>
          <div className="rounded-xl border border-line-strong bg-card p-3 shadow-[0_16px_48px_-12px_rgba(0,0,0,0.7)]">
            <div className="flex items-center gap-3 px-1">
              <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-raised text-fg-2">
                {invite.hasVideo ? <Video size={16} strokeWidth={1.5} /> : <Phone size={16} strokeWidth={1.5} />}
              </span>
              <p className="min-w-0 text-sm text-fg">{inviteTitle}</p>
            </div>
            <div className="mt-3 flex gap-2">
              <button type="button" onClick={() => handleJoinCall(invite.hasVideo)} className="btn btn-sm btn-primary flex-1">Join</button>
              <button type="button" onClick={dismissInvite} className="btn btn-sm btn-secondary flex-1">Not now</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
