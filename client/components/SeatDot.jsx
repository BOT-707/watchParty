import { seatColor } from '../lib/seats';

/** The small colored dot that marks a seat wherever its person appears. */
export default function SeatDot({ seat, className = '' }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block h-2 w-2 flex-shrink-0 rounded-full ${className}`}
      style={{ backgroundColor: seatColor(seat) }}
    />
  );
}
