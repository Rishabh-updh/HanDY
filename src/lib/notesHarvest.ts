import * as pdfjs from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { ExtractedGlyph } from './scanStencil'

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

const DPI = 300
const PIXELS_PER_MM = DPI / 25.4
const MASK_PREVIEW_MAX_SIDE = 1100
const LOWERCASE_X_HEIGHT = new Set([...'acemnorsuvwxz'])
const FEATURE_SIZE = 32

export type InkMaskSettings = {
  penHueDegrees: number
  hueToleranceDegrees: number
  saturationFloor: number
  darknessThreshold: number
}

export const DEFAULT_INK_MASK_SETTINGS: InkMaskSettings = {
  penHueDegrees: 220,
  hueToleranceDegrees: 32,
  saturationFloor: 32,
  darknessThreshold: 175,
}

export type NotePageImage = {
  pageNumber: number
  width: number
  height: number
  pixelsPerMm: number
  blob: Blob
}

export type LabelPrediction = {
  label: string
  distance: number
}

export type HarvestCandidate = {
  id: string
  pageNumber: number
  lineNumber: number
  indexInLine: number
  xMm: number
  widthMm: number
  heightMm: number
  offsetBelowBaselineMm: number
  inkAreaPx: number
  positionInWord: 'start' | 'middle' | 'end'
  leftNeighborLabel?: string
  rightNeighborLabel?: string
  predictions: LabelPrediction[]
  confidence: number
  confidenceMargin: number
  blob: Blob
}

export type NotesPageAnalysis = {
  pageNumber: number
  maskPreviewBlob: Blob
  candidates: HarvestCandidate[]
}

export type GlyphTemplate = {
  char: string
  widthMm: number
  heightMm: number
  offsetBelowBaselineMm: number
  blob: Blob
}

type Bounds = {
  left: number
  top: number
  right: number
  bottom: number
}

type Component = Bounds & {
  area: number
}

type RawCandidate = Bounds & {
  area: number
  blob: Blob
  widthMm: number
  heightMm: number
  inkHeightMm: number
  paddingPx: number
  xCenter: number
  predictions: LabelPrediction[]
  confidence: number
  confidenceMargin: number
}

type LineGroup = {
  candidates: RawCandidate[]
  bottomY: number
  xHeightMm: number
  baselineYAt: (x: number) => number
}

export type PreparedGlyphTemplate = GlyphTemplate & {
  features: Float32Array
  xHeightRatio: number
}

const featureCache = new WeakMap<Blob, Promise<Float32Array>>()

export function isSupportedNotesFile(file: File) {
  return /\.(?:pdf|png|jpe?g|webp)$/iu.test(file.name)
}

function median(values: number[]) {
  const sorted = values.filter(Number.isFinite).sort((left, right) => left - right)
  if (sorted.length === 0) return 0
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
    : sorted[middle] ?? 0
}

function canvasBlob(canvas: HTMLCanvasElement, type = 'image/png') {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error('Could not encode a local notes page.'))
      },
      type,
    )
  })
}

export async function renderNotesFile(
  file: File,
  onProgress?: (complete: number, total: number) => void,
): Promise<NotePageImage[]> {
  if (!isSupportedNotesFile(file)) {
    throw new Error('Choose a PDF, PNG, JPEG, or WebP notes file.')
  }

  if (/\.pdf$/iu.test(file.name)) {
    const loadingTask = pdfjs.getDocument({ data: await file.arrayBuffer() })
    try {
      const document = await loadingTask.promise
      const pages: NotePageImage[] = []
      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
        const page = await document.getPage(pageNumber)
        const viewport = page.getViewport({ scale: DPI / 72 })
        const canvas = window.document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        const context = canvas.getContext('2d', { alpha: false })
        if (!context) throw new Error('Could not render a notes PDF page.')
        context.fillStyle = '#fff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        await page.render({ canvas, canvasContext: context, viewport }).promise
        pages.push({
          pageNumber,
          width: canvas.width,
          height: canvas.height,
          pixelsPerMm: PIXELS_PER_MM,
          blob: await canvasBlob(canvas),
        })
        page.cleanup()
        canvas.width = 0
        canvas.height = 0
        onProgress?.(pageNumber, document.numPages)
      }
      return pages
    } finally {
      await loadingTask.destroy()
    }
  }

  const bitmap = await createImageBitmap(file)
  try {
    const canvas = window.document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('Could not decode the notes image.')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0)
    const page = {
      pageNumber: 1,
      width: canvas.width,
      height: canvas.height,
      pixelsPerMm: PIXELS_PER_MM,
      blob: await canvasBlob(canvas),
    }
    canvas.width = 0
    canvas.height = 0
    onProgress?.(1, 1)
    return [page]
  } finally {
    bitmap.close()
  }
}

function hueAndSaturation(red: number, green: number, blue: number) {
  const r = red / 255
  const g = green / 255
  const b = blue / 255
  const maximum = Math.max(r, g, b)
  const minimum = Math.min(r, g, b)
  const delta = maximum - minimum
  let hue = 0

  if (delta > 0) {
    if (maximum === r) hue = 60 * (((g - b) / delta) % 6)
    else if (maximum === g) hue = 60 * ((b - r) / delta + 2)
    else hue = 60 * ((r - g) / delta + 4)
  }
  if (hue < 0) hue += 360
  const saturation = maximum === 0 ? 0 : delta / maximum
  return { hue, saturation, brightness: maximum * 255 }
}

function circularHueDistance(left: number, right: number) {
  const distance = Math.abs(left - right) % 360
  return Math.min(distance, 360 - distance)
}

function createInkMask(
  pixels: Uint8ClampedArray,
  settings: InkMaskSettings,
) {
  const mask = new Uint8Array(pixels.length / 4)
  for (let index = 0; index < mask.length; index += 1) {
    const offset = index * 4
    const { hue, saturation, brightness } = hueAndSaturation(
      pixels[offset] ?? 255,
      pixels[offset + 1] ?? 255,
      pixels[offset + 2] ?? 255,
    )
    if (
      saturation * 100 >= settings.saturationFloor &&
      brightness <= settings.darknessThreshold &&
      circularHueDistance(hue, settings.penHueDegrees) <=
        settings.hueToleranceDegrees
    ) {
      mask[index] = 1
    }
  }
  return mask
}

function componentsFromMask(
  mask: Uint8Array,
  width: number,
  height: number,
): Component[] {
  const components: Component[] = []
  for (let seed = 0; seed < mask.length; seed += 1) {
    if (mask[seed] !== 1) continue
    const stack = [seed]
    mask[seed] = 2
    let left = width
    let top = height
    let right = 0
    let bottom = 0
    let area = 0

    while (stack.length > 0) {
      const pixel = stack.pop()
      if (pixel === undefined) continue
      const x = pixel % width
      const y = Math.floor(pixel / width)
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + 1)
      bottom = Math.max(bottom, y + 1)
      area += 1

      for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
        const nextY = y + offsetY
        if (nextY < 0 || nextY >= height) continue
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          if (offsetX === 0 && offsetY === 0) continue
          const nextX = x + offsetX
          if (nextX < 0 || nextX >= width) continue
          const nextIndex = nextY * width + nextX
          if (mask[nextIndex] !== 1) continue
          mask[nextIndex] = 2
          stack.push(nextIndex)
        }
      }
    }
    components.push({ left, top, right, bottom, area })
  }
  return components
}

function horizontalGap(left: Bounds, right: Bounds) {
  return left.right < right.left
    ? right.left - left.right
    : right.right < left.left
      ? left.left - right.right
      : 0
}

function verticalGap(top: Bounds, bottom: Bounds) {
  return top.bottom < bottom.top
    ? bottom.top - top.bottom
    : bottom.bottom < top.top
      ? top.top - bottom.bottom
      : 0
}

function mergeNearbyComponents(
  components: Component[],
  xHeightPx: number,
) {
  const parent = components.map((_, index) => index)
  const find = (index: number): number => {
    const current = parent[index]
    if (current === undefined || current === index) return index
    const root = find(current)
    parent[index] = root
    return root
  }
  const union = (left: number, right: number) => {
    const leftRoot = find(left)
    const rightRoot = find(right)
    if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot
  }
  const typicalArea = median(
    components
      .filter((component) => component.bottom - component.top >= xHeightPx * 0.55)
      .map((component) => component.area),
  )
  const sorted = components
    .map((component, index) => ({ component, index }))
    .sort((left, right) => left.component.top - right.component.top)
  const active: typeof sorted = []
  const maximumVerticalGap = xHeightPx * 0.8
  const maximumHorizontalGap = xHeightPx * 0.3

  for (const current of sorted) {
    for (let index = active.length - 1; index >= 0; index -= 1) {
      const prior = active[index]
      if (
        prior &&
        prior.component.bottom + maximumVerticalGap < current.component.top
      ) {
        active.splice(index, 1)
      }
    }
    for (const prior of active) {
      const xGap = horizontalGap(prior.component, current.component)
      if (xGap > maximumHorizontalGap) continue
      const yGap = verticalGap(prior.component, current.component)
      const bothSmall =
        typicalArea > 0 &&
        prior.component.area < typicalArea * 0.3 &&
        current.component.area < typicalArea * 0.3 &&
        prior.component.bottom - prior.component.top < xHeightPx * 0.55 &&
        current.component.bottom - current.component.top < xHeightPx * 0.55
      if (yGap < maximumVerticalGap && (yGap > 0 || bothSmall)) {
        union(prior.index, current.index)
      }
    }
    active.push(current)
  }

  const merged = new Map<number, Component>()
  components.forEach((component, index) => {
    const root = find(index)
    const existing = merged.get(root)
    if (!existing) {
      merged.set(root, { ...component })
      return
    }
    existing.left = Math.min(existing.left, component.left)
    existing.top = Math.min(existing.top, component.top)
    existing.right = Math.max(existing.right, component.right)
    existing.bottom = Math.max(existing.bottom, component.bottom)
    existing.area += component.area
  })
  return [...merged.values()]
}

function groupByBaseline(
  candidates: RawCandidate[],
  xHeightPx: number,
): LineGroup[] {
  const groups: { candidates: RawCandidate[]; bottomY: number }[] = []
  const tolerance = xHeightPx * 0.8
  for (const candidate of [...candidates].sort(
    (left, right) => left.bottom - right.bottom,
  )) {
    let closest: (typeof groups)[number] | undefined
    let closestDistance = Number.POSITIVE_INFINITY
    for (const group of groups) {
      const distance = Math.abs(candidate.bottom - group.bottomY)
      if (distance <= tolerance && distance < closestDistance) {
        closest = group
        closestDistance = distance
      }
    }
    if (closest) {
      closest.candidates.push(candidate)
      closest.bottomY = median(closest.candidates.map((item) => item.bottom))
    } else {
      groups.push({ candidates: [candidate], bottomY: candidate.bottom })
    }
  }
  return groups
    .sort((left, right) => left.bottomY - right.bottomY)
    .map((group) => {
      const plausibleHeights = group.candidates
        .map((candidate) => candidate.inkHeightMm)
        .filter((height) => height >= 1.5 && height <= 8)
      return {
        ...group,
        xHeightMm: median(plausibleHeights) || 3.2,
        baselineYAt: () => group.bottomY,
      }
    })
}

function cachedFeatures(blob: Blob) {
  const cached = featureCache.get(blob)
  if (cached) return cached
  const promise = createNormalizedFeatures(blob).catch((error: unknown) => {
    featureCache.delete(blob)
    throw error
  })
  featureCache.set(blob, promise)
  return promise
}

async function createNormalizedFeatures(blob: Blob) {
  const bitmap = await createImageBitmap(blob)
  try {
    const sourceCanvas = window.document.createElement('canvas')
    sourceCanvas.width = bitmap.width
    sourceCanvas.height = bitmap.height
    const sourceContext = sourceCanvas.getContext('2d', {
      willReadFrequently: true,
    })
    if (!sourceContext) throw new Error('Could not inspect a glyph image.')
    sourceContext.drawImage(bitmap, 0, 0)
    const source = sourceContext.getImageData(0, 0, bitmap.width, bitmap.height)
    let left = bitmap.width
    let top = bitmap.height
    let right = 0
    let bottom = 0
    for (let y = 0; y < bitmap.height; y += 1) {
      for (let x = 0; x < bitmap.width; x += 1) {
        if ((source.data[(y * bitmap.width + x) * 4 + 3] ?? 0) < 16) continue
        left = Math.min(left, x)
        top = Math.min(top, y)
        right = Math.max(right, x + 1)
        bottom = Math.max(bottom, y + 1)
      }
    }
    sourceCanvas.width = 0
    sourceCanvas.height = 0
    if (right <= left || bottom <= top) return new Float32Array(FEATURE_SIZE ** 2)

    const normalized = window.document.createElement('canvas')
    normalized.width = FEATURE_SIZE
    normalized.height = FEATURE_SIZE
    const context = normalized.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Could not normalize a glyph image.')
    context.clearRect(0, 0, FEATURE_SIZE, FEATURE_SIZE)
    const sourceWidth = right - left
    const sourceHeight = bottom - top
    const scale = 28 / sourceHeight
    const width = Math.max(1, sourceWidth * scale)
    const height = 28
    context.imageSmoothingEnabled = true
    context.drawImage(
      bitmap,
      left,
      top,
      sourceWidth,
      sourceHeight,
      (FEATURE_SIZE - width) / 2,
      (FEATURE_SIZE - height) / 2,
      width,
      height,
    )
    const pixels = context.getImageData(0, 0, FEATURE_SIZE, FEATURE_SIZE)
    const features = new Float32Array(FEATURE_SIZE ** 2)
    for (let index = 0; index < features.length; index += 1) {
      features[index] = (pixels.data[index * 4 + 3] ?? 0) / 255
    }
    return features
  } finally {
    bitmap.close()
  }
}

export async function prepareGlyphTemplates(glyphs: ExtractedGlyph[]) {
  const stencils = glyphs.filter(
    (glyph) =>
      !glyph.missing &&
      (glyph.source ?? 'stencil') === 'stencil' &&
      glyph.char.length > 0,
  )
  const xHeightMm =
    median(
      stencils
        .filter((glyph) => LOWERCASE_X_HEIGHT.has(glyph.char))
        .map((glyph) => glyph.hMm),
    ) || 3.2
  return Promise.all(
    stencils.map(async (glyph): Promise<PreparedGlyphTemplate> => ({
      char: glyph.char,
      widthMm: glyph.wMm,
      heightMm: glyph.hMm,
      offsetBelowBaselineMm: glyph.offsetBelowBaselineMm,
      blob: glyph.blob,
      features: await cachedFeatures(glyph.blob),
      xHeightRatio: glyph.hMm / xHeightMm,
    })),
  )
}

function predictLabels(
  candidate: RawCandidate,
  xHeightMm: number,
  templates: PreparedGlyphTemplate[],
) {
  const distancesByLabel = new Map<string, number>()
  return cachedFeatures(candidate.blob).then((features) => {
    for (const template of templates) {
      let overlap = 0
      let union = 0
      for (let index = 0; index < features.length; index += 1) {
        const candidateInk = features[index] ?? 0
        const templateInk = template.features[index] ?? 0
        overlap += Math.min(candidateInk, templateInk)
        union += Math.max(candidateInk, templateInk)
      }
      const shapeDistance = union > 0 ? 1 - overlap / union : 1
      const heightRatio = candidate.inkHeightMm / xHeightMm
      const heightDistance =
        Math.min(Math.abs(heightRatio - template.xHeightRatio), 2) * 0.12
      const distance = shapeDistance + heightDistance
      const previous = distancesByLabel.get(template.char)
      if (previous === undefined || distance < previous) {
        distancesByLabel.set(template.char, distance)
      }
    }
    const predictions = [...distancesByLabel.entries()]
      .map(([label, distance]) => ({ label, distance }))
      .sort((left, right) => left.distance - right.distance)
      .slice(0, 3)
    candidate.predictions = predictions
    const best = predictions[0]?.distance ?? 1
    candidate.confidence = Math.max(0, Math.min(1, 1 - best))
    candidate.confidenceMargin =
      (predictions[1]?.distance ?? 1) - best
    return predictions
  })
}

function fittedBaseline(
  candidates: RawCandidate[],
  templates: PreparedGlyphTemplate[],
  pixelsPerMm: number,
  fallbackBottom: number,
) {
  const points = candidates.flatMap((candidate) => {
    const label = candidate.predictions[0]?.label
    if (!label || !LOWERCASE_X_HEIGHT.has(label)) return []
    const offsets = templates
      .filter((template) => template.char === label)
      .map((template) => template.offsetBelowBaselineMm)
    return [{
      x: candidate.xCenter,
      y: candidate.bottom - median(offsets) * pixelsPerMm,
    }]
  })
  const fitCandidates =
    points.length >= 2
      ? points
      : candidates
          .filter((candidate) => candidate.inkHeightMm <= 5)
          .map((candidate) => ({ x: candidate.xCenter, y: candidate.bottom }))
  if (fitCandidates.length < 2) return (_x: number) => fallbackBottom

  const meanX =
    fitCandidates.reduce((total, point) => total + point.x, 0) /
    fitCandidates.length
  const meanY =
    fitCandidates.reduce((total, point) => total + point.y, 0) /
    fitCandidates.length
  const numerator = fitCandidates.reduce(
    (total, point) => total + (point.x - meanX) * (point.y - meanY),
    0,
  )
  const denominator = fitCandidates.reduce(
    (total, point) => total + (point.x - meanX) ** 2,
    0,
  )
  const slope =
    denominator > 0
      ? Math.max(-0.25, Math.min(0.25, numerator / denominator))
      : 0
  const intercept = meanY - slope * meanX
  return (x: number) => intercept + slope * x
}

async function createMaskPreview(
  mask: Uint8Array,
  width: number,
  height: number,
) {
  const scale = Math.min(1, MASK_PREVIEW_MAX_SIDE / Math.max(width, height))
  const previewWidth = Math.max(1, Math.round(width * scale))
  const previewHeight = Math.max(1, Math.round(height * scale))
  const canvas = window.document.createElement('canvas')
  canvas.width = previewWidth
  canvas.height = previewHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not create the ink mask preview.')
  const image = context.createImageData(previewWidth, previewHeight)
  for (let y = 0; y < previewHeight; y += 1) {
    for (let x = 0; x < previewWidth; x += 1) {
      const sourceX = Math.min(width - 1, Math.floor((x + 0.5) / scale))
      const sourceY = Math.min(height - 1, Math.floor((y + 0.5) / scale))
      const ink = (mask[sourceY * width + sourceX] ?? 0) > 0
      const offset = (y * previewWidth + x) * 4
      const shade = ink ? 18 : 255
      image.data[offset] = shade
      image.data[offset + 1] = shade
      image.data[offset + 2] = shade
      image.data[offset + 3] = 255
    }
  }
  context.putImageData(image, 0, 0)
  const blob = await canvasBlob(canvas)
  canvas.width = 0
  canvas.height = 0
  return blob
}

async function createCandidateCrop(
  mask: Uint8Array,
  pageWidth: number,
  component: Component,
  pixelsPerMm: number,
) {
  const paddingPx = Math.max(2, Math.round(0.25 * pixelsPerMm))
  const left = Math.max(0, component.left - paddingPx)
  const top = Math.max(0, component.top - paddingPx)
  const right = Math.min(pageWidth, component.right + paddingPx)
  const cropTop = Math.max(0, top)
  const cropBottom = Math.min(
    Math.ceil(mask.length / pageWidth),
    component.bottom + paddingPx,
  )
  const width = Math.max(1, right - left)
  const height = Math.max(1, cropBottom - cropTop)
  const canvas = window.document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not crop a handwriting candidate.')
  const image = context.createImageData(width, height)
  let inkArea = 0
  for (let y = cropTop; y < cropBottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      if ((mask[y * pageWidth + x] ?? 0) === 0) continue
      const offset = ((y - cropTop) * width + x - left) * 4
      image.data[offset] = 15
      image.data[offset + 1] = 30
      image.data[offset + 2] = 55
      image.data[offset + 3] = 255
      inkArea += 1
    }
  }
  context.putImageData(image, 0, 0)
  const blob = await canvasBlob(canvas)
  canvas.width = 0
  canvas.height = 0
  return {
    blob,
    left,
    top: cropTop,
    bottom: cropBottom,
    widthMm: width / pixelsPerMm,
    heightMm: height / pixelsPerMm,
    paddingPx,
    inkArea,
  }
}

async function analyzePage(
  page: NotePageImage,
  settings: InkMaskSettings,
  templates: PreparedGlyphTemplate[],
): Promise<NotesPageAnalysis> {
  const bitmap = await createImageBitmap(page.blob)
  try {
    const canvas = window.document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Could not inspect a notes page.')
    context.drawImage(bitmap, 0, 0)
    const image = context.getImageData(0, 0, bitmap.width, bitmap.height)
    const mask = createInkMask(image.data, settings)
    const components = componentsFromMask(mask, bitmap.width, bitmap.height)
    const initialXHeightMm =
      median(
        components
          .map((component) => (component.bottom - component.top) / page.pixelsPerMm)
          .filter((height) => height >= 2 && height <= 8),
      ) || 3.2
    const merged = mergeNearbyComponents(
      components,
      initialXHeightMm * page.pixelsPerMm,
    )
    const maskPreviewBlob = await createMaskPreview(
      mask,
      bitmap.width,
      bitmap.height,
    )
    const viable = merged.filter((component) => {
      const widthMm = (component.right - component.left) / page.pixelsPerMm
      const heightMm = (component.bottom - component.top) / page.pixelsPerMm
      return (
        Math.max(widthMm, heightMm) >= 1.2 &&
        widthMm <= 9 &&
        heightMm <= 12
      )
    })

    const rawCandidates: RawCandidate[] = []
    for (const component of viable) {
      const crop = await createCandidateCrop(
        mask,
        bitmap.width,
        component,
        page.pixelsPerMm,
      )
      rawCandidates.push({
        ...component,
        area: crop.inkArea,
        blob: crop.blob,
        widthMm: crop.widthMm,
        heightMm: crop.heightMm,
        inkHeightMm:
          (component.bottom - component.top) / page.pixelsPerMm,
        paddingPx: crop.paddingPx,
        xCenter: (component.left + component.right) / 2,
        predictions: [],
        confidence: 0,
        confidenceMargin: 0,
      })
    }
    canvas.width = 0
    canvas.height = 0

    const lines = groupByBaseline(
      rawCandidates,
      initialXHeightMm * page.pixelsPerMm,
    )
    for (const line of lines) {
      await Promise.all(
        line.candidates.map((candidate) =>
          predictLabels(candidate, line.xHeightMm, templates),
        ),
      )
      const measuredXHeights = line.candidates
        .filter((candidate) => {
          const label = candidate.predictions[0]?.label
          return label !== undefined && LOWERCASE_X_HEIGHT.has(label)
        })
        .map((candidate) => candidate.inkHeightMm)
      if (measuredXHeights.length >= 3) {
        line.xHeightMm = median(measuredXHeights)
        await Promise.all(
          line.candidates.map((candidate) =>
            predictLabels(candidate, line.xHeightMm, templates),
          ),
        )
      }
      line.baselineYAt = fittedBaseline(
        line.candidates,
        templates,
        page.pixelsPerMm,
        line.bottomY,
      )
    }

    const output: HarvestCandidate[] = []
    for (const [lineIndex, line] of lines.entries()) {
      const ordered = [...line.candidates].sort(
        (left, right) => left.left - right.left,
      )
      const neighborThreshold = line.xHeightMm * page.pixelsPerMm * 0.8
      for (const [index, candidate] of ordered.entries()) {
        const leftNeighbor = ordered[index - 1]
        const rightNeighbor = ordered[index + 1]
        const leftLabel = leftNeighbor?.predictions[0]?.label
        const rightLabel = rightNeighbor?.predictions[0]?.label
        const gapBefore = leftNeighbor
          ? candidate.left - leftNeighbor.right
          : Number.POSITIVE_INFINITY
        const gapAfter = rightNeighbor
          ? rightNeighbor.left - candidate.right
          : Number.POSITIVE_INFINITY
        const startsWord = !leftNeighbor || gapBefore > neighborThreshold
        const endsWord = !rightNeighbor || gapAfter > neighborThreshold
        const baseline = line.baselineYAt(candidate.xCenter)
        output.push({
          id: `notes-p${page.pageNumber}-l${lineIndex + 1}-i${index + 1}`,
          pageNumber: page.pageNumber,
          lineNumber: lineIndex + 1,
          indexInLine: index + 1,
          xMm: candidate.left / page.pixelsPerMm,
          widthMm: candidate.widthMm,
          heightMm: candidate.heightMm,
          offsetBelowBaselineMm:
            (candidate.bottom + candidate.paddingPx - baseline) /
            page.pixelsPerMm,
          inkAreaPx: candidate.area,
          positionInWord: startsWord
            ? 'start'
            : endsWord
              ? 'end'
              : 'middle',
          ...(leftLabel ? { leftNeighborLabel: leftLabel } : {}),
          ...(rightLabel ? { rightNeighborLabel: rightLabel } : {}),
          predictions: candidate.predictions,
          confidence: candidate.confidence,
          confidenceMargin: candidate.confidenceMargin,
          blob: candidate.blob,
        })
      }
    }
    return { pageNumber: page.pageNumber, maskPreviewBlob, candidates: output }
  } finally {
    bitmap.close()
  }
}

export async function analyzeNotesPages(
  pages: NotePageImage[],
  settings: InkMaskSettings,
  templates: PreparedGlyphTemplate[],
  onProgress?: (complete: number, total: number) => void,
) {
  const analyses: NotesPageAnalysis[] = []
  for (const [index, page] of pages.entries()) {
    analyses.push(await analyzePage(page, settings, templates))
    onProgress?.(index + 1, pages.length)
  }
  return analyses
}
