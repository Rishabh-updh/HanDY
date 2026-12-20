# HanDY

HanDY creates a printable, two-page A4 handwriting stencil as a PDF.
Each page has a 6 × 8 grid with a 12% label strip, a blue practice baseline,
and a writing zone for every labeled cell. The 96 cells include the requested
characters, symbols, and six variant labels. Phase 2 scans completed sheets,
aligns their markers, and saves each extracted glyph in the browser.

## Run locally

```sh
npm install
npm run dev
```

Use `npm run build` to create a production build and `npm run lint` to lint the
source.

## Stencil layout

The scanner-ready page and grid geometry are exported from
[`src/stencilLayout.ts`](./src/stencilLayout.ts). Page and grid positions are
in millimeters from the top-left; cell and writing-zone rectangles and marker
centres are in PDF points from the bottom-left. The scanner converts these
coordinates through one helper in `src/lib/stencilCoordinates.ts`. The config
includes all 96 writing-zone rectangles, 30 mm cells, the instruction line,
and 10 mm corner markers inset 9 mm from the page edges. The top-left marker
has a white orientation dot.

## Scan to glyph

Select **02 · Scan to glyph**, then upload a photo to each sheet slot. The
scanner waits for OpenCV.js to initialize, detects the four markers, aligns
the page to A4, and displays the extracted glyphs and their real millimeter
dimensions. The ink-threshold slider reruns extraction without repeating page
alignment. Scanned pages and glyph PNGs are kept in the browser's IndexedDB.

To use **Load sample photos**, add two JPG, PNG, or WebP images to the root
`fixtures/` directory and restart the Vite server. The first two files in
alphabetical order are loaded as Sheet 1 and Sheet 2.
