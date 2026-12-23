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
has a white orientation dot. Short pale dotted marks use a 3.5 mm x-height,
6 mm cap-height, baseline alignment for periods and commas, and 3.5 mm / 6 mm
heights for colon-semicolon centers and quotes.

## Scan to glyph

Select **02 · Scan to glyph**, then upload photos to the two standard and two
variant sheet slots. The scanner waits for OpenCV.js to initialize, detects the
four markers, aligns the page to A4, and displays the extracted glyphs and
their real millimeter dimensions. Variant scans merge into the existing glyph
library. The ink-threshold slider reruns extraction without repeating page
alignment. Scanned pages and glyph PNGs are kept in the browser's IndexedDB.

Open **04 · Library** to review saved variants grouped by character and delete
individual glyphs.

For local scanner testing, add JPG, JPEG, PNG, or WebP images to the ignored
root `samples/Stencils/` and `samples/Variant_Sheets/` folders. In `npm run
dev`, use **Load from samples folder** to load the first two naturally sorted
files from each folder into the two stencil and two variant sheet slots.
The loader is development-only; it is unavailable in production builds, and
local sample files are not bundled with the app.

### Harvesting handwriting from notes

The development-only **05 · Harvest** page accepts local PDF, PNG, JPEG, and
WebP notes. PDF pages are rendered sequentially at 300 dpi. Raster images are
kept at their original pixel dimensions and interpreted at 300 dpi because
image files do not provide a reliable physical scale. Tune the blue hue,
saturation, and darkness mask; inspect the per-page mask preview; then review,
relabel, accept, or reject candidates before saving. Candidate labels are
nearest-neighbour comparisons with the saved stencil glyphs, using normalized
32 × 32 shapes and relative height. This is a review aid, not AI or automatic
transcription. Up to 40 notes variants per character are saved with source
page, line, order, word position, and neighbour labels. Notes variants are
included in library backups and can be filtered or deleted in **04 · Library**.

All rendering, masking, comparison, and storage happen in the browser. Notes
files and their page images are not uploaded or copied into the production
build. The notes directory is optional and git-ignored: place local PDFs and
JPG, JPEG, PNG, or WebP images in `samples/Notes/`, then choose one from the
sample selector on the Harvest page while running `npm run dev`. The
development middleware permits only those file types and the three sample
folders. Raster note images are assumed to be 300 dpi; use cropped, flat
scans for meaningful millimetre measurements. Diagram-sized candidates and
components smaller than 1.2 mm are filtered, so this is not a document
reconstruction tool. Tables, equations, diagrams, and non-blue annotations are
not converted into glyphs. The current renderer intentionally continues to
use stencil glyphs only; harvested notes variants remain in the library for
review and future work.

The Library shows an approximate IndexedDB usage and a local storage-cap
setting (50–2,000 MB). The estimate includes saved scan pages and glyph blobs;
it is a browser-side estimate, not a reservation of disk space.

## Text to handwriting

Select **03 · Write** to render text using the glyphs saved in IndexedDB.
The preview uses A4-sized canvases at 8 px/mm, with ruled or plain paper,
adjustable margins and spacing, ink colour, size, and deterministic jitter.
The **Word gap (× x-height)** defaults to 3.0 measured lowercase x-heights
(range 1–5), with seeded ±25% variation per gap and no gap before sentence
punctuation. **Letter gap (× x-height)** defaults to 0.30; with Smart spacing,
it sets minimum silhouette distance and limits tuck to 15% of glyph width.
Without Smart spacing it controls the bounding-box gap. Per-letter baseline
wobble defaults to a standard deviation of 0.12 × measured x-height and shares
a variation budget with the existing slow line drift. Use **Auto-fit** to wrap
whole words when possible, and enable **Show glyph boxes** to debug placement.
**Realism v2** adds seeded drift,
slant, word sizing, layout and ink effects, with **Neat**, **Normal**, and
**Rushed** presets; fatigue is optional. The scan filter is shared by the live
preview and the **Download PDF** export. Use **Reseed** to generate a new
variation. Characters without stored glyphs are skipped and listed below the
preview with occurrence counts.

The optional **Pen & Paper** layer processes glyphs only while rendering and
never changes the saved scans. Seeded per-instance pressure, edge texture,
hand wobble, shape variation, and occasional ink skips are cached for reuse.
Choose **Blue ballpoint**, **Gel black**, **Fountain (soft)**, or **Graphite**,
then tune the individual effects, ink width, paper warmth/fibre, and ruled-line
variation. Blue ballpoint remains the default.
Use **Compare paragraph** to inspect the first paragraph with the layer off and
on side by side at 100% pixel scale. PDF export can render at 200 or 300 dpi;
pages are rendered, encoded, and added to the PDF sequentially to limit peak
memory. Higher export resolution does not add detail to the original scanned
glyphs (the stencil scans contain about 8.7 px/mm).

The **Calibrate to my real handwriting** panel measures saved variants in
millimeters: x-height from `a c e m n o r s u v w x z`, ascender height from
`b d f h k l t`, capital height from `A–Z`, and descender depth from
`g j p q y`. It reports medians and quartile spread across variants, plus
average stroke width estimated as twice alpha-mask ink area divided by its edge
perimeter and x-height IQR as a percentage of the median. Measurements refresh when
glyphs are scanned, imported, or deleted. Enter your measured lowercase height
and notebook line spacing (8 mm by default), optionally add a real stroke
width, then choose **Apply**. The renderer sets the line spacing and scale,
caps the full glyph envelope at 90% of a line, and uses the **Ink weight**
control for render-time erosion or dilation. A side-by-side comparison renders
the three approved lines before and after calibration. No saved glyph image or
library record is modified; the measured x-height variation also sets the
default word-size variation, bounded to 1–6%.

The **Write** page accepts `.docx`, `.txt`, and `.pdf` files by file chooser or
drag and drop. Word headings, paragraphs, and numbered or bulleted list items
are converted into the existing editable text workflow. Plain text is loaded
directly. PDF text is extracted locally with PDF.js, grouping positioned items
into lines and paragraphs; scanned pages and image-only PDFs have no selectable
text to import. PDF images, equations, and diagrams are not converted. Export
the rendered pages with **Export PDF**; the file uses the document name with
`-handwritten.pdf` appended. Pages are encoded sequentially to limit memory use.
Upload PNG, JPEG, or WebP diagrams to insert image blocks between document
blocks. Move them in the flow and adjust their width; aspect ratio is preserved
and oversized images are fitted to the printable page area.

On **04 · Library**, use **Export library** to save all available glyphs,
including their PNG data, labels, variants, dimensions, and baseline offsets,
as one JSON backup. **Import library** merges it with this browser's library by
character and variant. When variants conflict, choose whether to overwrite
those existing glyphs; declining keeps them and still imports new variants.
Both operations run locally. Move the downloaded JSON file yourself to transfer
the library to another browser or device.
The library flags a character’s variants when a glyph is more than 25% taller
or shorter than that character’s median height. It also shows connected alpha
components separately for `!`, `?`, `:`, `;`, and `"` variants, making stray
guide marks easier to spot.

## Local handwriting-style proof of concept

The **Write** page includes an optional local style profile measured from the
approved three-line sample:

1. `Hi my name is Rishabh`
2. `This is my winter project HanDY.`
3. `I would love for this to work`

The approved-photo measurements are approximate image-analysis signals, not a
generative AI model:
about 4.6° right slant, 82 px average ink-band height, 6 px median horizontal
stroke run (about 7.3% of the ink-band height), 1.3× word-gap-to-character
advance, and 2.9% variation in line-band height. The photo suggests an ink band
about 29% of its rule spacing, but that image has no known physical scale and
does not identify the lowercase x-height precisely. The renderer therefore
uses a separate adjustable print target: 42% of selected line spacing by
default (3.36 mm at 8 mm), with a cap keeping the full glyph envelope within
90% of line spacing. The profile can add a consistent glyph slant, tunes ink spread, and keeps
baseline and size variation restrained. Its measured 4.6° sample slant is not
applied by default: a fresh session starts at 0°, and **Calibrate from saved
lowercase scans** remains available. The three
lines also do not cover the full alphabet or punctuation.

The 42% target is only the fallback when no physical calibration has been
applied. The Write page can instead derive the lowercase-height ratio from
real measurements in the saved glyph library; this changes render-time scale
and ink weight only.

The profile is deterministic style measurement and renderer control, not
generative AI. Its lowercase print target can be tuned separately from the
photo measurements. The photo is not bundled; the three approved strings are
included only for the preview button, alongside aggregate numeric measurements.
The photo and runtime documents or glyph data are not uploaded or sent to a
service. **Calibrate from saved lowercase scans** estimates the slant of saved
lowercase stem glyphs from their ink pixels on this device and updates the
slant control. It needs scanned glyphs and does not upload them. Turn off **Use
approved handwriting measurements** to return to the existing renderer
settings. Use **Preview the three approved lines** to compare output, and
adjust the profile controls if needed.

No Python package or model is installed or downloaded for this proof of
concept. The current machine is an Apple M2 MacBook Air with 8 GB RAM and
Python 3.14.2. PyTorch 2.16.0 has a 119 MiB macOS arm64 / Python 3.14 wheel and
MLX 0.33.0 has a 0.7 MiB wheel, but neither runtime is installed. A suitable
research model exists: the official [DiffBrush implementation](https://github.com/dailenson/DiffBrush)
is MIT-licensed, but its checked-in environment pins Python 3.8 and PyTorch
1.13.1, its sample command uses four CUDA devices, and it also requires a
Stable Diffusion v1.5 VAE. A [community model listing](https://hyper.ai/en/notebooks/diffbrush-handwritten-text-line-generation)
reports a roughly 1.1 GB DiffBrush checkpoint; the official repository does
not publish a file size, and I found no separate checkpoint license there.
The VAE has its own [CreativeML OpenRAIL-M license](https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5).
This CUDA-oriented setup is not a verified fit for this Mac. Three short lines
are also too little data to train or validate a reliable writer-specific
generator. No model or runtime document data is sent off-device by HanDY.
The photo measurements used the already-installed system NumPy and Pillow;
neither is a HanDY runtime dependency.

The practical next steps toward a real generative model are to collect several
clean standard and variant sheets, check that lowercase, capitals, digits, and
punctuation are represented, then evaluate a small local model/runtime on this
Mac against the renderer. Training or adapting a writer-specific model should
wait until there are enough varied samples to validate it. The current local
calibration is a measured statistical adjustment; it does not train a neural
network or change the scanned letter shapes.

The **Glyph library** now reports saved standard-character coverage and saved
variant coverage. The current stencil provides 96 standard slots and 60 extra
variant slots for 20 lowercase letters. Completing these gives the future
model a stronger personal sample set; the counts are readiness guidance, not a
claim that training is happening. **Download local dataset** packages the
currently saved glyph crops and labels as JSON in the browser. It excludes the
original scanned page photos and does not transmit the data.

## Model feasibility check

Apple's [MLX framework](https://developer.apple.com/videos/play/wwdc2025/315/)
is designed for Apple silicon and supports on-device training and inference,
but it is a runtime, not a ready handwriting generator. DiffBrush is the
closest research match because it generates full text lines conditioned on
content and a handwriting style reference. Its [official setup](https://github.com/dailenson/DiffBrush)
currently pins Python 3.8 and its test command requests four CUDA devices plus
a Stable Diffusion v1.5 VAE, so it is not drop-in for this M2 Mac. The next
technical gate is to check the model checkpoint's license and dependency
requirements, then run a small compatibility benchmark in an isolated local
environment before adding any dependency to HanDY. No runtime or checkpoint
has been installed.
