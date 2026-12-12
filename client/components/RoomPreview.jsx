import { Maximize, Pause, Volume2 } from 'lucide-react';
import Seats from './Seats';
import SeatDot from './SeatDot';

// A still of a room mid-film, drawn in code: what the home page promises, shown as it looks.

const REFLECTION = [
  [242, 60, 0.85], [250, 46, 0.7], [259, 72, 0.55], [270, 38, 0.5], [282, 88, 0.38],
  [296, 30, 0.32], [312, 104, 0.22], [330, 44, 0.18], [348, 124, 0.12],
];

const WAVES = [
  [40, 252, 120], [520, 258, 90], [96, 276, 150], [470, 290, 130], [20, 306, 110],
  [300, 322, 160], [560, 334, 70], [120, 346, 180],
];

function EveningSea() {
  return (
    <svg viewBox="0 0 640 360" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full" aria-hidden="true">
      <defs>
        <linearGradient id="wp-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#141831" />
          <stop offset="0.38" stopColor="#2c2445" />
          <stop offset="0.64" stopColor="#6a3a51" />
          <stop offset="0.84" stopColor="#c2654a" />
          <stop offset="1" stopColor="#ee9a56" />
        </linearGradient>
        <linearGradient id="wp-sea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4b2e41" />
          <stop offset="0.3" stopColor="#2a2036" />
          <stop offset="1" stopColor="#0e0f1e" />
        </linearGradient>
        <radialGradient id="wp-sun" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#fff3d6" />
          <stop offset="0.6" stopColor="#ffc879" />
          <stop offset="1" stopColor="#f5a23a" />
        </radialGradient>
        <radialGradient id="wp-haze" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#ffb45e" stopOpacity="0.55" />
          <stop offset="1" stopColor="#ffb45e" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="wp-vignette" cx="0.5" cy="0.45" r="0.75">
          <stop offset="0.55" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.45" />
        </radialGradient>
      </defs>

      <rect width="640" height="236" fill="url(#wp-sky)" />
      <ellipse cx="418" cy="236" rx="190" ry="120" fill="url(#wp-haze)" />
      <g fill="#e39274">
        <ellipse cx="300" cy="178" rx="150" ry="2.6" opacity="0.22" />
        <ellipse cx="486" cy="162" rx="96" ry="2.2" opacity="0.2" />
        <ellipse cx="150" cy="128" rx="120" ry="1.8" opacity="0.12" />
        <ellipse cx="560" cy="196" rx="70" ry="1.6" opacity="0.25" />
      </g>
      <circle cx="418" cy="236" r="22" fill="url(#wp-sun)" />

      <path d="M0 236V202c40-6 70-18 104-16 36 2 56 18 92 26 30 7 54 16 84 24z" fill="#23182a" />
      <path d="M548 236c26-9 56-12 92-13v13z" fill="#3a2536" />

      <rect y="236" width="640" height="124" fill="url(#wp-sea)" />
      <rect y="235.5" width="640" height="1" fill="#f6b26b" opacity="0.35" />

      <g fill="#ffbf6b">
        {REFLECTION.map(([y, w, o]) => (
          <rect key={y} x={418 - w / 2} y={y} width={w} height="2.5" rx="1.25" opacity={o} />
        ))}
      </g>
      <g fill="#fff" opacity="0.05">
        {WAVES.map(([x, y, w]) => (
          <rect key={`${x}-${y}`} x={x} y={y} width={w} height="1.5" rx="0.75" />
        ))}
      </g>

      <g fill="#150f1d">
        <path d="M236 247h26l-4 5h-18z" />
        <rect x="248.6" y="222" width="1.2" height="25" />
        <path d="M250.4 224l13 22h-13z" />
        <path d="M247.8 228l-9 18h9z" opacity="0.85" />
      </g>

      <rect width="640" height="360" fill="url(#wp-vignette)" />
    </svg>
  );
}

// Seek bar figures for a 1:58:03 film playing at 1:08:28, with two stretches received
// (the start, and a later scene someone skipped ahead to).
const PLAYED = 0.58;
const RECEIVED = [[0, 0.62], [0.8, 0.84]];

export default function RoomPreview() {
  return (
    <figure
      className="w-full max-w-[600px] overflow-hidden rounded-2xl 2xl:max-w-[680px] border border-line-strong bg-sunk shadow-[0_32px_80px_-32px_rgba(0,0,0,0.7)]"
      aria-label="A room mid-film: the player, the seek bar with the parts already received, and the chat"
    >
      <div className="flex h-10 items-center justify-between border-b border-line px-4">
        <span className="text-xs tabular-nums tracking-[0.06em] text-fg">48213</span>
        <div className="flex items-center gap-2 text-xs text-fg-2">
          <Seats filled={4} total={6} size={12} />
          4 watching
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_168px] short:grid-cols-1">
        <div className="p-3">
          <div className="relative aspect-video overflow-hidden rounded-lg bg-black">
            <EveningSea />
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/40 to-transparent px-3 pb-2.5 pt-8">
              <div className="relative mb-2 h-1 w-full rounded-full bg-white/20">
                {RECEIVED.map(([s, e]) => (
                  <span key={s} className="absolute inset-y-0 rounded-full bg-white/30" style={{ left: `${s * 100}%`, width: `${(e - s) * 100}%` }} />
                ))}
                <span className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${PLAYED * 100}%` }} />
                <span className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent" style={{ left: `${PLAYED * 100}%` }} />
              </div>
              <div className="flex items-center justify-between text-white/90">
                <div className="flex items-center gap-3">
                  <Pause size={16} strokeWidth={1.5} fill="currentColor" />
                  <Volume2 size={16} strokeWidth={1.5} />
                  <span className="text-xs tabular-nums text-white/80">1:08:28 / 1:58:03</span>
                </div>
                <Maximize size={16} strokeWidth={1.5} />
              </div>
            </div>
          </div>
          <p className="mt-2.5 flex items-center justify-between gap-3 px-1 text-xs tabular-nums text-fg-3">
            <span className="truncate">Evening Sea.mp4 · from Seat 1</span>
            <span className="flex-shrink-0">66% received</span>
          </p>
        </div>

        <aside className="hidden flex-col justify-end gap-3 border-l border-line p-3 sm:flex short:hidden">
          <div className="flex flex-col items-start gap-1">
            <span className="flex items-center gap-1.5 px-1 text-xs text-fg-2">
              <SeatDot seat={3} className="h-1.5 w-1.5" />
              Seat 3
            </span>
            <p className="rounded-xl rounded-tl-[4px] bg-card px-3 py-2 text-xs leading-4 text-fg">The light on the water</p>
          </div>
          <div className="flex flex-col items-end gap-1">
            <p className="rounded-xl rounded-tr-[4px] bg-raised px-3 py-2 text-xs leading-4 text-fg">Pause after this scene?</p>
          </div>
          <div className="flex h-8 items-center rounded-lg border border-line bg-raised px-3 text-xs text-fg-3">Message</div>
        </aside>
      </div>
    </figure>
  );
}
