# Fonts

`figures.woff2` holds only the digits 0–9 of [Bricolage Grotesque](https://github.com/ateliertriay/bricolage), the headline font, with their tabular (equal-width) forms. The app's text font, DM Sans, has no tabular figures, so these digits come first in the text font stack: clocks, percentages and room codes keep their width as they change.

It was made from the variable font `BricolageGrotesque[opsz,wdth,wght].ttf` in [google/fonts](https://github.com/google/fonts/tree/main/ofl/bricolagegrotesque) with fontTools: width fixed at 100, weight and optical size kept, subset to U+0030–0039 with the `tnum` feature, renamed "WatchTogether Figures". Licensed under the SIL Open Font License 1.1 (`OFL.txt`).

DM Sans and Bricolage Grotesque themselves are loaded with `next/font/google` (`pages/_app.js`, `lib/displayFont.js`) and self-hosted at build time.
