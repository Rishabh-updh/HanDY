import type { GlyphMetrics } from './glyphMetrics'
import type { ExtractedGlyph } from './scanStencil'

export type PenPreset =
  | 'Blue ballpoint'
  | 'Gel black'
  | 'Fountain (soft)'
  | 'Graphite'

export type PenPaperSettings = {
  enabled: boolean
  preset: PenPreset
  lineWidthMm: number
  strokeWidth: { enabled: boolean; strength: number }
  widthVariation: { enabled: boolean; strength: number }
  edgeRoughness: { enabled: boolean; strength: number }
  handWobble: { enabled: boolean; strength: number }
  shapeChange: { enabled: boolean; strength: number }
  inkSkipPooling: {
    enabled: boolean
    strength: number
    skipProbability: number
  }
  paperFibre: { enabled: boolean; strength: number }
  paperWarmth: { enabled: boolean; strength: number }
  printedLines: { enabled: boolean; strength: number }
}

export const DEFAULT_PEN_PAPER_SETTINGS: PenPaperSettings = {
  enabled: true,
  preset: 'Blue ballpoint',
  lineWidthMm: 0.45,
  strokeWidth: { enabled: true, strength: 1 },
  widthVariation: { enabled: true, strength: 0.85 },
  edgeRoughness: { enabled: true, strength: 0.65 },
  handWobble: { enabled: true, strength: 1 },
  shapeChange: { enabled: true, strength: 1 },
  inkSkipPooling: {
    enabled: true,
    strength: 0.7,
    skipProbability: 0.015,
  },
  paperFibre: { enabled: true, strength: 0.05 },
  paperWarmth: { enabled: true, strength: 0.12 },
  printedLines: { enabled: true, strength: 0.7 },
}

export const PEN_PRESETS: Record<
  PenPreset,
  {
    lineWidthMm: number
    widthVariationStrength: number
    edgeColor: string
    coreColor: string
    opacity: number
    edgeSoftnessMm: number
  }
> = {
  'Blue ballpoint': {
    lineWidthMm: 0.45,
    widthVariationStrength: 0.85,
    edgeColor: '#4b98ed',
    coreColor: '#063d9b',
    opacity: 0.68,
    edgeSoftnessMm: 0,
  },
  'Gel black': {
    lineWidthMm: 0.42,
    widthVariationStrength: 0.55,
    edgeColor: '#66666a',
    coreColor: '#101014',
    opacity: 0.76,
    edgeSoftnessMm: 0,
  },
  'Fountain (soft)': {
    lineWidthMm: 0.55,
    widthVariationStrength: 1.1,
    edgeColor: '#7398c7',
    coreColor: '#183765',
    opacity: 0.64,
    edgeSoftnessMm: 0.025,
  },
  Graphite: {
    lineWidthMm: 0.45,
    widthVariationStrength: 0.7,
    edgeColor: '#88888d',
    coreColor: '#3b3b44',
    opacity: 0.85,
    edgeSoftnessMm: 0.035,
  },
}

export type PenGlyphBitmap = {
  canvas: HTMLCanvasElement
  rawWidth: number
  rawHeight: number
  paddingPx: number
}

const WORK_SCALE = 2
const MAX_CACHE_SIZE = 256
const imageBitmapCache = new WeakMap<Blob, Promise<ImageBitmap>>()
const blobTokens = new WeakMap<Blob, number>()
const penGlyphCache = new Map<string, Promise<PenGlyphBitmap>>()
let nextBlobToken = 0

function getImageBitmap(blob: Blob) {
  const cached = imageBitmapCache.get(blob)
  if (cached) return cached
  const promise = createImageBitmap(blob)
  imageBitmapCache.set(blob, promise)
  return promise
}

function getBlobToken(blob: Blob) {
  const existing = blobTokens.get(blob)
  if (existing !== undefined) return existing
  nextBlobToken += 1
  blobTokens.set(blob, nextBlobToken)
  return nextBlobToken
}

function mulberry32(seed: number) {
  let state = seed >>> 0
  return () => {
    state += 0x6d2b79f5
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function signedRandom(random: () => number) {
  return random() * 2 - 1
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value))
}

function hexChannels(color: string) {
  const value = Number.parseInt(color.slice(1), 16)
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff]
}

function sampleAlpha(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
) {
  if (x < 0 || y < 0 || x >= width - 1 || y >= height - 1) return 0
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = x - x0
  const fy = y - y0
  const alphaAt = (sampleX: number, sampleY: number) =>
    data[(sampleY * width + sampleX) * 4 + 3] ?? 0
  const top =
    alphaAt(x0, y0) * (1 - fx) + alphaAt(x0 + 1, y0) * fx
  const bottom =
    alphaAt(x0, y0 + 1) * (1 - fx) + alphaAt(x0 + 1, y0 + 1) * fx
  return top * (1 - fy) + bottom * fy
}

function cacheKey(
  glyph: ExtractedGlyph,
  seed: number,
  sizeFactor: number,
  settings: PenPaperSettings,
  wordInkDensity: number,
  baseDilationMm: number,
  inkWeightMm: number,
  measuredStrokeWidthMm: number | null,
) {
  return [
    glyph.id,
    getBlobToken(glyph.blob),
    seed,
    sizeFactor.toFixed(5),
    wordInkDensity.toFixed(4),
    baseDilationMm.toFixed(4),
    inkWeightMm.toFixed(4),
    measuredStrokeWidthMm?.toFixed(4) ?? 'unmeasured',
    JSON.stringify(settings),
  ].join(':')
}

export function processPenGlyph(
  glyph: ExtractedGlyph,
  instanceSeed: number,
  sizeFactor: number,
  settings: PenPaperSettings,
  metrics: GlyphMetrics | null,
  wordInkDensity: number,
  baseDilationMm: number,
  inkWeightMm: number,
): Promise<PenGlyphBitmap> {
  const measuredStrokeWidthMm =
    metrics?.strokeWidthByGlyphId.get(glyph.id) ??
    metrics?.averageStrokeWidthMm ??
    null
  const key = cacheKey(
    glyph,
    instanceSeed,
    sizeFactor,
    settings,
    wordInkDensity,
    baseDilationMm,
    inkWeightMm,
    measuredStrokeWidthMm,
  )
  const cached = penGlyphCache.get(key)
  if (cached) {
    penGlyphCache.delete(key)
    penGlyphCache.set(key, cached)
    return cached
  }

  const promise = createPenGlyph(
    glyph,
    instanceSeed,
    sizeFactor,
    settings,
    metrics,
    wordInkDensity,
    baseDilationMm,
    inkWeightMm,
  ).catch((error: unknown) => {
    penGlyphCache.delete(key)
    throw error
  })
  penGlyphCache.set(key, promise)
  if (penGlyphCache.size > MAX_CACHE_SIZE) {
    const oldestKey = penGlyphCache.keys().next().value
    if (oldestKey !== undefined) penGlyphCache.delete(oldestKey)
  }
  return promise
}

async function createPenGlyph(
  glyph: ExtractedGlyph,
  instanceSeed: number,
  sizeFactor: number,
  settings: PenPaperSettings,
  metrics: GlyphMetrics | null,
  wordInkDensity: number,
  baseDilationMm: number,
  inkWeightMm: number,
): Promise<PenGlyphBitmap> {
  const bitmap = await getImageBitmap(glyph.blob)
  const rawWidth = bitmap.width
  const rawHeight = bitmap.height
  const measuredStrokeWidthMm =
    metrics?.strokeWidthByGlyphId.get(glyph.id) ??
    metrics?.averageStrokeWidthMm ??
    null
  const workingPixelsPerMm =
    (rawWidth * WORK_SCALE) / (glyph.wMm * Math.max(sizeFactor, 0.01))
  const random = mulberry32(instanceSeed)
  const { preset } = settings
  const pen = PEN_PRESETS[preset]
  const shapeStrength = settings.shapeChange.enabled
    ? settings.shapeChange.strength
    : 0
  const scaleX = 1 + signedRandom(random) * 0.03 * shapeStrength
  const scaleY = 1 + signedRandom(random) * 0.03 * shapeStrength
  const shear = Math.tan(
    (signedRandom(random) * 2 * shapeStrength * Math.PI) / 180,
  )
  const wobbleStrength = settings.handWobble.enabled
    ? settings.handWobble.strength
    : 0
  const pressureStrength = settings.widthVariation.enabled
    ? settings.widthVariation.strength
    : 0
  const roughnessStrength = settings.edgeRoughness.enabled
    ? settings.edgeRoughness.strength
    : 0
  const skipStrength = settings.inkSkipPooling.enabled
    ? settings.inkSkipPooling.strength
    : 0
  const strokeWidthStrength = settings.strokeWidth.enabled
    ? settings.strokeWidth.strength
    : 0
  const strokeWidthMm =
    measuredStrokeWidthMm ?? settings.lineWidthMm
  const currentStrokeWidthMm =
    strokeWidthMm * sizeFactor +
    2 * baseDilationMm +
    2 * inkWeightMm
  const targetWidthDeltaMm =
    (settings.lineWidthMm - currentStrokeWidthMm) * strokeWidthStrength
  const blurRadiusPx = clamp(
    (0.1 * strokeWidthStrength + pen.edgeSoftnessMm) *
      workingPixelsPerMm,
    0,
    2.5,
  )
  const dilationPx = Math.max(0, baseDilationMm + inkWeightMm) *
    workingPixelsPerMm
  const maxWobblePx = 0.08 * workingPixelsPerMm * wobbleStrength
  const shapePaddingPx =
    rawWidth * WORK_SCALE * 0.035 +
    rawHeight * WORK_SCALE * (Math.abs(shear) + Math.abs(1 - scaleY))
  const paddingPx = Math.ceil(
    dilationPx + blurRadiusPx * 2 + maxWobblePx + shapePaddingPx + 3,
  )
  const width = rawWidth * WORK_SCALE + paddingPx * 2
  const height = rawHeight * WORK_SCALE + paddingPx * 2
  const maskCanvas = document.createElement('canvas')
  maskCanvas.width = width
  maskCanvas.height = height
  const maskContext = maskCanvas.getContext('2d', {
    willReadFrequently: true,
  })
  if (!maskContext) throw new Error('Could not create the pen texture canvas.')

  if (blurRadiusPx > 0) {
    maskContext.filter = `blur(${blurRadiusPx}px)`
  }
  maskContext.drawImage(
    bitmap,
    paddingPx,
    paddingPx,
    rawWidth * WORK_SCALE,
    rawHeight * WORK_SCALE,
  )
  if (dilationPx > 0) {
    for (let step = 0; step < 8; step += 1) {
      const angle = (step / 8) * Math.PI * 2
      maskContext.drawImage(
        bitmap,
        paddingPx + Math.cos(angle) * dilationPx,
        paddingPx + Math.sin(angle) * dilationPx,
        rawWidth * WORK_SCALE,
        rawHeight * WORK_SCALE,
      )
    }
  }
  maskContext.filter = 'none'

  const source = maskContext.getImageData(0, 0, width, height)
  const sourceAlpha = source.data
  const resultAlpha = new Uint8ClampedArray(width * height)
  const centerX = width / 2
  const centerY = height / 2
  const pressurePhase = random() * Math.PI * 2
  const pressurePhaseY = random() * Math.PI * 2
  const pressureOctavePhase = random() * Math.PI * 2
  const pressureOctavePhaseY = random() * Math.PI * 2
  const wobblePhaseX = random() * Math.PI * 2
  const wobblePhaseY = random() * Math.PI * 2
  const wobblePhaseX2 = random() * Math.PI * 2
  const wobblePhaseY2 = random() * Math.PI * 2
  const skipCellPx = Math.max(1, 0.5 * workingPixelsPerMm)
  const skipColumns = Math.ceil(width / skipCellPx)
  const skipRows = Math.ceil(height / skipCellPx)
  const skipMap = new Float32Array(skipColumns * skipRows)
  for (let index = 0; index < skipMap.length; index += 1) {
    skipMap[index] = random()
  }
  const xPressureBase = new Float32Array(width)
  const xPressureOctave = new Float32Array(width)
  for (let x = 0; x < width; x += 1) {
    const xMm = (x - centerX) / workingPixelsPerMm
    xPressureBase[x] = Math.sin(
      (Math.PI * 2 * xMm) / 1.5 + pressurePhase,
    )
    xPressureOctave[x] = Math.sin(
      (Math.PI * 2 * xMm) / 0.75 + pressureOctavePhase,
    )
  }

  const edgeColor = hexChannels(pen.edgeColor)
  const coreColor = hexChannels(pen.coreColor)
  const skipProbability = clamp(
    settings.inkSkipPooling.skipProbability * skipStrength,
    0,
    0.25,
  )
  const thresholdBase =
    128 - targetWidthDeltaMm * workingPixelsPerMm * 40

  for (let y = 0; y < height; y += 1) {
    const yMm = (y - centerY) / workingPixelsPerMm
    const pressureY =
      Math.sin((Math.PI * 2 * yMm) / 1.5 + pressurePhaseY) * 0.68 +
      Math.sin((Math.PI * 2 * yMm) / 0.75 + pressureOctavePhaseY) * 0.32
    for (let x = 0; x < width; x += 1) {
      const xMm = (x - centerX) / workingPixelsPerMm
      let sourceXmm = xMm
      let sourceYmm = yMm
      if (wobbleStrength > 0) {
        sourceXmm -=
          (0.045 *
            Math.sin(
              (Math.PI * 2 * yMm) / 2.5 + wobblePhaseX,
            ) +
            0.025 *
              Math.sin(
                (Math.PI * 2 * (xMm + yMm)) / 2.5 + wobblePhaseX2,
              )) *
          wobbleStrength
        sourceYmm -=
          (0.045 *
            Math.sin(
              (Math.PI * 2 * xMm) / 2.5 + wobblePhaseY,
            ) +
            0.025 *
              Math.sin(
                (Math.PI * 2 * (xMm - yMm)) / 2.5 + wobblePhaseY2,
              )) *
          wobbleStrength
      }

      const transformedX = sourceXmm / scaleX
      const transformedY =
        (sourceYmm - (shear * transformedX)) / scaleY
      const sourcePixelX = centerX + transformedX * workingPixelsPerMm
      const sourcePixelY = centerY + transformedY * workingPixelsPerMm
      const sourceCoverage =
        sampleAlpha(sourceAlpha, width, height, sourcePixelX, sourcePixelY) / 255
      if (sourceCoverage <= 0) continue

      const pressureNoise =
        xPressureBase[x] * pressureY * 0.68 +
        xPressureOctave[x] *
          Math.sin((Math.PI * 2 * yMm) / 0.75 + pressureOctavePhaseY) *
          0.32
      const edgeNoise = signedRandom(random)
      const threshold =
        thresholdBase -
        pressureNoise *
          settings.lineWidthMm *
          0.18 *
          pressureStrength *
          workingPixelsPerMm *
          40 -
        edgeNoise *
          0.04 *
          roughnessStrength *
          workingPixelsPerMm *
          32
      const alphaValue = sourceCoverage * 255
      const remappedAlpha = clamp(
        ((alphaValue - threshold) / Math.max(1, 255 - threshold)) * 255,
        0,
        255,
      )
      const skipIndex =
        Math.floor(y / skipCellPx) * skipColumns +
        Math.floor(x / skipCellPx)
      const skip = (skipMap[skipIndex] ?? 1) < skipProbability
      resultAlpha[y * width + x] = Math.round(
        remappedAlpha * (skip && alphaValue < 230 ? 0.18 : 1),
      )
    }
  }

  const output = document.createElement('canvas')
  output.width = width
  output.height = height
  const outputContext = output.getContext('2d', { willReadFrequently: true })
  if (!outputContext) throw new Error('Could not create the pen ink canvas.')
  const outputData = outputContext.createImageData(width, height)
  const poolingEnabled = settings.inkSkipPooling.enabled && skipStrength > 0
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x
      let alpha = resultAlpha[index] ?? 0
      if (alpha === 0) continue
      if (poolingEnabled) {
        let neighbors = 0
        for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
          for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
            if (offsetX === 0 && offsetY === 0) continue
            const neighborX = x + offsetX
            const neighborY = y + offsetY
            if (
              neighborX >= 0 &&
              neighborX < width &&
              neighborY >= 0 &&
              neighborY < height &&
              (resultAlpha[neighborY * width + neighborX] ?? 0) > 110
            ) {
              neighbors += 1
            }
          }
        }
        if (neighbors >= 6 || (neighbors <= 2 && alpha > 180)) {
          alpha = Math.min(255, alpha * (1 + 0.08 * skipStrength))
        }
      }

      const coverage = alpha / 255
      const colorBlend = clamp(coverage * 1.15, 0, 1)
      const outputOffset = index * 4
      outputData.data[outputOffset] = Math.round(
        (edgeColor[0] ?? 0) * (1 - colorBlend) +
          (coreColor[0] ?? 0) * colorBlend,
      )
      outputData.data[outputOffset + 1] = Math.round(
        (edgeColor[1] ?? 0) * (1 - colorBlend) +
          (coreColor[1] ?? 0) * colorBlend,
      )
      outputData.data[outputOffset + 2] = Math.round(
        (edgeColor[2] ?? 0) * (1 - colorBlend) +
          (coreColor[2] ?? 0) * colorBlend,
      )
      outputData.data[outputOffset + 3] = Math.round(
        alpha * pen.opacity * clamp(wordInkDensity, 0.5, 1.2),
      )
    }
  }
  outputContext.putImageData(outputData, 0, 0)
  return {
    canvas: output,
    rawWidth: rawWidth * WORK_SCALE,
    rawHeight: rawHeight * WORK_SCALE,
    paddingPx,
  }
}

export function drawPaperFibre(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  random: () => number,
  settings: PenPaperSettings,
) {
  if (
    !settings.enabled ||
    !settings.paperFibre.enabled ||
    settings.paperFibre.strength <= 0
  ) {
    return
  }
  const tile = document.createElement('canvas')
  tile.width = 192
  tile.height = 192
  const tileContext = tile.getContext('2d')
  if (!tileContext) throw new Error('Could not create the paper fibre texture.')
  const imageData = tileContext.createImageData(tile.width, tile.height)
  const variation = 255 * settings.paperFibre.strength
  for (let index = 0; index < imageData.data.length; index += 4) {
    const grain = Math.round(255 + signedRandom(random) * variation)
    imageData.data[index] = grain
    imageData.data[index + 1] = grain
    imageData.data[index + 2] = grain
    imageData.data[index + 3] = 255
  }
  tileContext.putImageData(imageData, 0, 0)
  const pattern = context.createPattern(tile, 'repeat')
  if (!pattern) throw new Error('Could not create the paper fibre pattern.')
  context.save()
  context.globalCompositeOperation = 'multiply'
  context.fillStyle = pattern
  context.fillRect(0, 0, width, height)
  context.restore()
}

export function paperBaseColor(settings: PenPaperSettings) {
  const warmth =
    settings.enabled && settings.paperWarmth.enabled
      ? clamp(settings.paperWarmth.strength, 0, 0.35)
      : 0
  const start = [255, 255, 255]
  const warm = [252, 248, 238]
  const channels = start.map((value, index) =>
    Math.round(value + ((warm[index] ?? value) - value) * (warmth / 0.18)),
  )
  return `rgb(${channels[0]}, ${channels[1]}, ${channels[2]})`
}

export function drawRuledLines(
  context: CanvasRenderingContext2D,
  page: { widthMm: number; heightMm: number },
  margins: { left: number; right: number; top: number; bottom: number },
  lineSpacingMm: number,
  pixelsPerMm: number,
  random: () => number,
  settings: PenPaperSettings,
) {
  const varied =
    settings.enabled && settings.printedLines.enabled
      ? settings.printedLines.strength
      : 0
  for (
    let lineY = margins.top;
    lineY <= page.heightMm - margins.bottom;
    lineY += lineSpacingMm
  ) {
    const pixelY = lineY * pixelsPerMm
    const xStart = margins.left * pixelsPerMm
    const xEnd = (page.widthMm - margins.right) * pixelsPerMm
    const edgeFade = clamp(
      Math.min(
        lineY / 18,
        (page.heightMm - lineY) / 18,
      ),
      0.35,
      1,
    )
    const opacity = edgeFade * (0.44 + random() * 0.08 * varied)
    const lineWidth = pixelsPerMm * (0.1 + random() * 0.025 * varied)
    const gradient = context.createLinearGradient(xStart, pixelY, xEnd, pixelY)
    gradient.addColorStop(0, 'rgba(158, 187, 220, 0.2)')
    gradient.addColorStop(0.08, 'rgba(158, 187, 220, 0.42)')
    gradient.addColorStop(0.92, 'rgba(158, 187, 220, 0.42)')
    gradient.addColorStop(1, 'rgba(158, 187, 220, 0.2)')
    context.save()
    context.globalAlpha = varied > 0 ? opacity : 1
    context.strokeStyle = varied > 0 ? gradient : '#d7e5f4'
    context.lineWidth = varied > 0 ? lineWidth : 1
    context.beginPath()
    context.moveTo(xStart, pixelY)
    context.lineTo(xEnd, pixelY)
    context.stroke()
    context.restore()
  }
}

export function drawGridLines(
  context: CanvasRenderingContext2D,
  page: { widthMm: number; heightMm: number },
  margins: { left: number; right: number; top: number; bottom: number },
  gridSizeMm: number,
  pixelsPerMm: number,
  random: () => number,
  settings: PenPaperSettings,
) {
  const varied =
    settings.enabled && settings.printedLines.enabled
      ? settings.printedLines.strength
      : 0
  const safeGridSizeMm = Math.max(2, gridSizeMm)
  const xStart = margins.left * pixelsPerMm
  const xEnd = (page.widthMm - margins.right) * pixelsPerMm
  const yStart = margins.top * pixelsPerMm
  const yEnd = (page.heightMm - margins.bottom) * pixelsPerMm

  for (
    let lineY = margins.top;
    lineY <= page.heightMm - margins.bottom + 0.01;
    lineY += safeGridSizeMm
  ) {
    const pixelY = lineY * pixelsPerMm
    const opacity = 0.72 + random() * 0.14 * varied
    const lineWidth = pixelsPerMm * (0.09 + random() * 0.02 * varied)
    context.save()
    context.globalAlpha = varied > 0 ? opacity : 0.85
    context.strokeStyle = '#d5dae3'
    context.lineWidth = varied > 0 ? lineWidth : Math.max(0.75, pixelsPerMm * 0.1)
    context.beginPath()
    context.moveTo(xStart, pixelY)
    context.lineTo(xEnd, pixelY)
    context.stroke()
    context.restore()
  }

  for (
    let lineX = margins.left;
    lineX <= page.widthMm - margins.right + 0.01;
    lineX += safeGridSizeMm
  ) {
    const pixelX = lineX * pixelsPerMm
    const opacity = 0.72 + random() * 0.14 * varied
    const lineWidth = pixelsPerMm * (0.09 + random() * 0.02 * varied)
    context.save()
    context.globalAlpha = varied > 0 ? opacity : 0.85
    context.strokeStyle = '#d5dae3'
    context.lineWidth = varied > 0 ? lineWidth : Math.max(0.75, pixelsPerMm * 0.1)
    context.beginPath()
    context.moveTo(pixelX, yStart)
    context.lineTo(pixelX, yEnd)
    context.stroke()
    context.restore()
  }
}
