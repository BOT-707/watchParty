import { Check, Copy, LoaderCircle, Video } from 'lucide-react';
import Seats from './Seats';
import { seatColor, seatName } from '../lib/seats';

const CONNECTION = {
  connected: 'Connected',
  connecting: 'Connecting',
  reconnecting: 'Reconnecting',
  disconnected: 'Disconnected',
};

const latencyQuality = (ms) => {
  if (ms < 50) return { text: 'excellent', dot: 'bg-positive' };
  if (ms < 150) return { text: 'good', dot: 'bg-accent' };
  return { text: 'slow', dot: 'bg-negative' };
};

function Person({ seat, isMe, status, buffering, inCall }) {
  return (
    <li className="flex h-12 items-center gap-3 px-1">
      <span
        className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full border border-line bg-raised text-sm font-medium tabular-nums"
        style={{ color: seatColor(seat) }}
        aria-hidden="true"
      >
        {seat}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm text-fg">{isMe ? `You · ${seatName(seat)}` : seatName(seat)}</span>
        <span className="block text-xs text-fg-3">{status}</span>
      </span>
      {buffering ? (
        <span className="flex flex-shrink-0 items-center gap-1.5 text-xs text-fg-2">
          <LoaderCircle size={16} strokeWidth={1.5} className="animate-spin text-fg-3" />
          Buffering
        </span>
      ) : inCall ? (
        <span className="flex flex-shrink-0 items-center gap-1.5 text-xs text-fg-3" title="On the call">
          <Video size={16} strokeWidth={1.5} />
          On the call
        </span>
      ) : null}
    </li>
  );
}

/**
 * Who is in the room, seat by seat, with the room code to invite more people.
 * `people` is everyone including you: [{ socketId, seat, isMe, buffering, inCall }].
 */
export default function UserStatus({
  connectionState,
  people,
  maxUsers,
  latency,
  roomCode,
  onCopyCode,
  copied,
}) {
  const online = connectionState === 'connected';
  const quality = online && latency ? latencyQuality(latency) : null;
  const count = Math.max(1, people.length);
  const free = Math.max(0, maxUsers - count);
  const others = count - 1;

  let seatsText;
  if (!free) seatsText = 'Every seat is taken';
  else if (!others) seatsText = 'Share the code so others can join';
  else seatsText = `${free} ${free === 1 ? 'seat' : 'seats'} free`;

  // The panel frame and its name come from the room page; this fills it.
  return (
    <div className="px-4 pb-4 pt-1">
      <div className="flex items-center justify-between gap-3 rounded-lg bg-card py-3 pl-4 pr-3">
        <div className="min-w-0">
          <p className="text-xs text-fg-3">Room code</p>
          <p className="mt-1 text-2xl font-medium leading-none tabular-nums tracking-[0.06em] text-fg">{roomCode}</p>
        </div>
        <button type="button" onClick={onCopyCode} className="btn btn-sm btn-secondary" aria-label={copied ? 'Room code copied' : 'Copy room code'}>
          {copied ? <Check size={16} strokeWidth={1.5} className="text-positive" /> : <Copy size={16} strokeWidth={1.5} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="mt-3 flex items-center gap-2 px-1 text-sm text-fg-2">
        <Seats filled={count} total={maxUsers} className="text-fg-2" />
        {seatsText}
      </p>

      <ul className="mt-3" aria-label="People in the room">
        {people.map((p) => (
          <Person
            key={p.socketId || 'me'}
            seat={p.seat}
            isMe={p.isMe}
            status={p.isMe ? CONNECTION[connectionState] || 'Connecting' : 'Connected'}
            buffering={p.buffering}
            inCall={p.inCall}
          />
        ))}
      </ul>

      <dl className="mt-3 space-y-2 border-t border-line px-1 pt-3 text-sm">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-fg-3">Latency</dt>
          <dd className="flex items-center gap-2 tabular-nums text-fg-2">
            {quality ? (
              <>
                <span className={`h-1.5 w-1.5 rounded-full ${quality.dot}`} />
                {latency} ms, {quality.text}
              </>
            ) : online ? 'Measuring' : 'Offline'}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-fg-3">Playback</dt>
          <dd className="tabular-nums text-fg-2">
            {others && online ? `In sync with ${others} ${others === 1 ? 'person' : 'people'}` : 'Just you'}
          </dd>
        </div>
      </dl>
    </div>
  );
}
