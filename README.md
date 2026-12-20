# HanDY

HanDY creates a printable, two-page A4 handwriting stencil as a PDF.
Each page has a 6 × 8 grid with a 12% label strip, a blue practice baseline,
and a writing zone for every labeled cell. The 96 cells include the requested
characters, symbols, and six variant labels. Phase 2 scans completed sheets,
aligns their markers, and saves each extracted glyph in the browser. Download
the separate variant-sheet PDF to collect three additional samples for 20
frequently used characters.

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

Select **02 · Scan to glyph**, then upload photos to the two standard and two
variant sheet slots. The scanner waits for OpenCV.js to initialize, detects the
four markers, aligns the page to A4, and displays the extracted glyphs and
their real millimeter dimensions. Variant scans merge into the existing glyph
library. The ink-threshold slider reruns extraction without repeating page
alignment. Scanned pages and glyph PNGs are kept in the browser's IndexedDB.

Open **04 · Library** to review saved variants grouped by character and delete
individual glyphs.

To use **Load sample photos**, add two JPG, PNG, or WebP images to the root
`fixtures/` directory and restart the Vite server. The first two files in
alphabetical order are loaded as Sheet 1 and Sheet 2.

## Text to handwriting

Select **03 · Write** to render text using the glyphs saved in IndexedDB.
The preview uses A4-sized canvases at 8 px/mm, with ruled or plain paper,
adjustable margins and spacing, ink colour, size, and deterministic jitter.
Smart spacing aligns adjacent glyphs by their ink silhouettes, with a 30%
tuck limit; turn it off to use bounding-box spacing. Adjust **Word space** and
**Side gap**, use **Auto-fit** to wrap whole words when possible, and enable
**Show glyph boxes** to debug placement. **Realism v2** adds seeded drift,
slant, word sizing, layout and ink effects, with **Neat**, **Normal**, and
**Rushed** presets; fatigue is optional. The scan filter is shared by the live
preview and the **Download PDF** export. Use **Reseed** to generate a new
variation. Characters without stored glyphs are skipped and listed below the
preview.
