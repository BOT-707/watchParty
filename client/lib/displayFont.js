import { Bricolage_Grotesque } from 'next/font/google';

// The headline face, for the few large headlines (home and 404). It lives apart from the
// app's text font in _app.js so only the pages that use it load it.
// Self-hosted at build time by next/font. Next 13.5 has no fallback metrics for it, so the
// fallbacks are named here instead.
export const displayFont = Bricolage_Grotesque({
  subsets: ['latin'],
  axes: ['opsz'],
  display: 'swap',
  adjustFontFallback: false,
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
  variable: '--font-display',
});
