import '../styles/globals.css';
import Head from 'next/head';
import { DM_Sans } from 'next/font/google';
import localFont from 'next/font/local';

// The app's text font. Self-hosted at build time by next/font; no request to Google from the
// browser. Its optical sizes keep small text open and large text tight. The headline font is
// in lib/displayFont.js, loaded only by the pages that use it.
const sans = DM_Sans({
  subsets: ['latin'],
  axes: ['opsz'],
  display: 'swap',
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
});

// DM Sans has no tabular figures, so the digits come from the headline font, Bricolage
// Grotesque: this file holds only 0-9 and sits first in the stack. Where the app asks for
// tabular-nums (the clock, percentages, room codes) the digits keep one width as they change.
// See fonts/README.md.
const figures = localFont({
  src: '../fonts/figures.woff2',
  weight: '200 800',
  display: 'swap',
  adjustFontFallback: false,
  declarations: [{ prop: 'unicode-range', value: 'U+0030-0039' }],
});

export default function App({ Component, pageProps }) {
  return (
    <>
      <Head>
        <title>WatchTogether</title>
        <meta
          name="description"
          content="Play a video file from your computer on everyone's screen in the room, in sync, with chat and a group call alongside."
        />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <meta name="theme-color" content="#141415" />
      </Head>
      <style jsx global>{`
        :root {
          --font-sans: ${figures.style.fontFamily}, ${sans.style.fontFamily};
        }
      `}</style>
      <Component {...pageProps} />
    </>
  );
}
