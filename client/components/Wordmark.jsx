// The product name with its play mark, as used in the header of every page.
export default function Wordmark({ className = '' }) {
  return (
    <span className={`inline-flex items-center gap-2 text-[15px] font-medium text-fg ${className}`}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="text-accent">
        <path d="M3 1.9v10.2a.9.9 0 0 0 1.37.77l8.1-5.1a.9.9 0 0 0 0-1.54l-8.1-5.1A.9.9 0 0 0 3 1.9z" fill="currentColor" />
      </svg>
      WatchTogether
    </span>
  );
}
