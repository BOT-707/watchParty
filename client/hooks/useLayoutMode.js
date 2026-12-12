import { useEffect, useState } from 'react';

// Short landscape screens (phones turned sideways, very short windows): the film takes the
// whole height and the panels slide in from the side.
const COMPACT = '(orientation: landscape) and (max-height: 560px)';
// Wide enough, and wide rather than tall, for the film and a panel side by side.
const SIDE = '(min-width: 640px) and (min-aspect-ratio: 5/4)';

const current = () => {
  if (typeof window === 'undefined' || !window.matchMedia) return 'side';
  if (window.matchMedia(COMPACT).matches) return 'compact';
  if (window.matchMedia(SIDE).matches) return 'side';
  return 'stacked';
};

/**
 * The room's layout for this screen, following rotation and window resizing:
 * - 'side': the film with the panel beside it (laptops, desktops, tablets held sideways)
 * - 'stacked': the film on top, the panel below (phones and tablets held upright)
 * - 'compact': the film fills the screen, the panel slides over it (phones held sideways)
 */
export const useLayoutMode = () => {
  const [mode, setMode] = useState(current);
  useEffect(() => {
    const update = () => setMode(current());
    const queries = [COMPACT, SIDE].map((q) => window.matchMedia(q));
    queries.forEach((q) => q.addEventListener('change', update));
    update();
    return () => queries.forEach((q) => q.removeEventListener('change', update));
  }, []);
  return mode;
};
