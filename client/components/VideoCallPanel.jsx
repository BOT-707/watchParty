import { useEffect, useRef, useState } from 'react';
import {
  LoaderCircle, Mic, MicOff, Phone, PhoneOff, Settings, User, Video, VideoOff,
} from 'lucide-react';
import SeatDot from './SeatDot';
import { seatName } from '../lib/seats';

const ICON = { size: 16, strokeWidth: 1.5 };

/** A <video> bound to a stream. Remote tiles always render one so their audio plays. */
function StreamVideo({ stream, muted = false, className = '' }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream || null;
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} className={className} />;
}

const hasLiveVideo = (stream) => Boolean(stream && stream.getVideoTracks().some((t) => t.readyState === 'live'));

function Tile({ label, seat, stream, showVideo, muted, state, mirrored, className = '' }) {
  const pending = state === 'connecting' || state === 'reconnecting';
  return (
    <div className={`relative overflow-hidden bg-card ${className}`}>
      <StreamVideo
        stream={stream}
        muted={muted}
        className={`h-full w-full object-cover ${showVideo ? '' : 'invisible'} ${mirrored ? '-scale-x-100' : ''}`}
      />
      {!showVideo && (
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="flex h-10 w-10 items-center justify-center rounded-full border border-line bg-raised text-fg-3">
            <User {...ICON} />
          </span>
        </div>
      )}
      <span className="absolute bottom-1.5 left-1.5 flex items-center gap-1.5 rounded-md bg-black/60 px-1.5 py-0.5 text-xs text-fg">
        {seat ? <SeatDot seat={seat} className="h-1.5 w-1.5" /> : null}
        {label}
        {pending && <LoaderCircle size={12} strokeWidth={1.5} className="animate-spin text-fg-2" />}
      </span>
    </div>
  );
}

/**
 * The room's group call. Before joining it offers video or voice; in the call it shows
 * one tile per person: one other person fills the frame with you in the corner, more
 * people share a two-column grid.
 */
export default function VideoCallPanel({
  localStream,
  remotes,
  callStatus,
  inCall,
  callMembers,
  mySeat,
  othersInRoom,
  isMuted,
  isCameraOff,
  availableDevices,
  selectedCamera,
  selectedMic,
  setSelectedCamera,
  setSelectedMic,
  onJoin,
  onLeave,
  onToggleMute,
  onToggleCamera,
  onOpenSettings,
}) {
  const [showSettings, setShowSettings] = useState(false);

  const live = callStatus === 'connected';
  const joining = callStatus === 'joining';
  const inCallCount = callMembers.length;
  const ongoing = !inCall && inCallCount > 0;
  const selfVideo = Boolean(localStream) && !isCameraOff && hasLiveVideo(localStream);
  const remoteTiles = remotes.map((r) => ({
    key: r.socketId,
    label: seatName(r.seat),
    seat: r.seat,
    stream: r.stream,
    showVideo: r.video && hasLiveVideo(r.stream),
    state: r.state,
  }));

  let summary;
  if (joining) summary = 'Joining';
  else if (inCall) summary = `${inCallCount} on the call`;
  else if (ongoing) {
    const names = callMembers.map((m) => seatName(m.seat));
    summary = names.length > 2
      ? `${names.length} people are on a call`
      : `${names.join(' and ')} ${names.length === 1 ? 'is' : 'are'} on a call`;
  } else summary = 'No one is on a call';

  const toggleClass = (off) =>
    `btn btn-md flex-1 px-3 border ${off ? 'border-negative/25 bg-negative/10 text-negative hover:bg-negative/15' : 'border-line bg-raised text-fg hover:bg-lift'}`;

  let stage = null;
  if (inCall && !joining) {
    if (remoteTiles.length <= 1) {
      const other = remoteTiles[0];
      stage = (
        <div className="relative aspect-video w-full bg-card">
          {other ? (
            <Tile {...other} className="h-full w-full" />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-full border border-line bg-raised text-fg-3">
                <User {...ICON} />
              </span>
              <span className="text-xs text-fg-3">Waiting for others to join</span>
            </div>
          )}
          <div className="absolute bottom-2 right-2 w-24 overflow-hidden rounded-md border border-line-strong bg-raised" style={{ aspectRatio: '4/3' }}>
            <StreamVideo stream={localStream} muted className={`h-full w-full -scale-x-100 object-cover ${selfVideo ? '' : 'invisible'}`} />
            {!selfVideo && (
              <div className="absolute inset-0 flex items-center justify-center text-fg-3">
                <VideoOff {...ICON} />
              </div>
            )}
          </div>
        </div>
      );
    } else {
      stage = (
        <div className="grid grid-cols-2 gap-px bg-line">
          {remoteTiles.map((t) => <Tile key={t.key} {...t} className="aspect-video" />)}
          <Tile label="You" seat={mySeat} stream={localStream} showVideo={selfVideo} muted mirrored className="aspect-video" />
        </div>
      );
    }
  }

  // The panel frame and its name come from the room page; this fills it.
  return (
    <div className="space-y-3 px-3 pb-3 pt-1">
      <div className="flex h-8 items-center justify-between gap-2 pl-1">
        <span className="flex min-w-0 items-center gap-2 text-sm text-fg-2">
          {joining
            ? <LoaderCircle {...ICON} className="flex-shrink-0 animate-spin text-fg-3" />
            : <span className={`h-1.5 w-1.5 flex-shrink-0 rounded-full ${live || ongoing ? 'bg-positive' : 'bg-fg-3'}`} />}
          <span className="truncate tabular-nums">{summary}</span>
        </span>
        <button
          type="button"
          onClick={() => {
            if (!showSettings) onOpenSettings?.();
            setShowSettings((v) => !v);
          }}
          aria-label="Device settings"
          aria-expanded={showSettings}
          className={`btn btn-icon btn-ghost ${showSettings ? 'bg-raised text-fg' : ''}`}
        >
          <Settings {...ICON} />
        </button>
      </div>

      {showSettings && (
        <div className="space-y-3 rounded-lg bg-card p-3">
          <div>
            <label htmlFor="call-camera" className="mb-1.5 block text-xs text-fg-3">Camera</label>
            <select id="call-camera" value={selectedCamera} onChange={(e) => setSelectedCamera(e.target.value)} className="select">
              <option value="">Default camera</option>
              {availableDevices.cameras.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="call-mic" className="mb-1.5 block text-xs text-fg-3">Microphone</label>
            <select id="call-mic" value={selectedMic} onChange={(e) => setSelectedMic(e.target.value)} className="select">
              <option value="">Default microphone</option>
              {availableDevices.microphones.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>
              ))}
            </select>
          </div>
        </div>
      )}

      {stage && <div className="overflow-hidden rounded-lg">{stage}</div>}

      {inCall ? (
        <div className="flex gap-2">
          <button type="button" onClick={onToggleMute} aria-pressed={isMuted} className={toggleClass(isMuted)}>
            {isMuted ? <MicOff {...ICON} /> : <Mic {...ICON} />}
            {isMuted ? 'Unmute' : 'Mute'}
          </button>
          <button type="button" onClick={onToggleCamera} aria-pressed={isCameraOff} className={toggleClass(isCameraOff)}>
            {isCameraOff ? <VideoOff {...ICON} /> : <Video {...ICON} />}
            Camera
          </button>
          <button type="button" onClick={onLeave} className="btn btn-md btn-danger flex-1 px-3">
            <PhoneOff {...ICON} />
            Leave
          </button>
        </div>
      ) : (
        <>
          <div className="flex gap-2">
            <button type="button" onClick={() => onJoin(true)} disabled={!othersInRoom} className="btn btn-md btn-secondary flex-1 px-3">
              <Video {...ICON} />
              {ongoing ? 'Join with video' : 'Video call'}
            </button>
            <button type="button" onClick={() => onJoin(false)} disabled={!othersInRoom} className="btn btn-md btn-secondary flex-1 px-3">
              <Phone {...ICON} />
              {ongoing ? 'Join with voice' : 'Voice call'}
            </button>
          </div>
          {!othersInRoom && <p className="text-center text-xs text-fg-3">Calls open when someone else joins</p>}
        </>
      )}
    </div>
  );
}
