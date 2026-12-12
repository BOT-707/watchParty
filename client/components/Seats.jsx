/**
 * The room's seats: one armchair per place, taken seats filled, free seats outlined.
 * Color comes from the parent's text color. `total` is the room size (up to six).
 */
function Seat({ taken, size }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" className="flex-shrink-0">
      {taken ? (
        <>
          <rect x="4" y="2" width="8" height="7" rx="2" fill="currentColor" fillOpacity="0.5" />
          <rect x="2" y="8.5" width="12" height="4" rx="1.5" fill="currentColor" />
          <rect x="3" y="12.5" width="1.5" height="1.5" rx="0.5" fill="currentColor" />
          <rect x="11.5" y="12.5" width="1.5" height="1.5" rx="0.5" fill="currentColor" />
        </>
      ) : (
        <g fill="none" stroke="currentColor" strokeWidth="1.2" strokeOpacity="0.7">
          <path d="M4.6 8.5V4.6a2 2 0 0 1 2-2h2.8a2 2 0 0 1 2 2v3.9" />
          <rect x="2.6" y="8.6" width="10.8" height="3.4" rx="1.2" />
          <path d="M3.75 12.4v1.2M12.25 12.4v1.2" strokeLinecap="round" />
        </g>
      )}
    </svg>
  );
}

export default function Seats({ filled = 0, total = 6, size = 16, className = '', label }) {
  const taken = Math.max(0, Math.min(filled, total));
  return (
    <span
      role="img"
      aria-label={label || `${taken} of ${total} seats taken`}
      className={`inline-flex items-center gap-0.5 ${className}`}
    >
      {Array.from({ length: total }, (_, i) => (
        <Seat key={i} taken={i < taken} size={size} />
      ))}
    </span>
  );
}
