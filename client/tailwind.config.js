/** @type {import('tailwindcss').Config} */

// Colors come from CSS variables (space-separated RGB) in styles/globals.css, so a page can
// switch ramps with one class (.theme-warm) and Tailwind's opacity modifiers still work.
const rgb = (name) => `rgb(var(--${name}) / <alpha-value>)`;

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

module.exports = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx}',
    './components/**/*.{js,ts,jsx,tsx}',
    './hooks/**/*.{js,ts,jsx,tsx}',
  ],
  theme: {
    extend: {
      screens: {
        // Phones held sideways and other short, wide windows. Listed last, so it wins over sm to 2xl.
        short: { raw: '(orientation: landscape) and (max-height: 560px)' },
      },
      colors: {
        sunk: rgb('bg-sunk'),
        page: rgb('bg'),
        card: rgb('bg-card'),
        raised: rgb('bg-raised'),
        lift: rgb('bg-lift'),
        fg: {
          DEFAULT: rgb('fg'),
          2: rgb('fg-2'),
          3: rgb('fg-3'),
        },
        line: {
          DEFAULT: 'rgb(var(--fg) / 0.08)',
          strong: 'rgb(var(--fg) / 0.14)',
        },
        accent: {
          DEFAULT: rgb('accent'),
          ink: rgb('accent-ink'),
        },
        positive: rgb('positive'),
        negative: rgb('negative'),
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['var(--font-display)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      transitionTimingFunction: {
        DEFAULT: EASE,
        soft: EASE,
      },
      transitionDuration: {
        DEFAULT: '150ms',
      },
      animation: {
        rise: `rise 420ms ${EASE} both`,
        fade: `fade 200ms ${EASE} both`,
      },
      keyframes: {
        rise: {
          from: { opacity: '0', transform: 'translateY(8px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        fade: {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
      },
    },
  },
  plugins: [],
};
