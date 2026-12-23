import { STENCIL_LAYOUT } from '../stencilLayout'
import { type LocalStyleProfile } from './localStyleProfile'
import type { ExtractedGlyph } from './scanStencil'
import { PIXELS_PER_MM } from './stencilCoordinates'
import type { GlyphMetrics } from './glyphMetrics'
import {
  drawGridLines,
  drawPaperFibre,
  drawRuledLines,
  paperBaseColor,
  processPenGlyph,
  type PenPaperSettings,
} from './penPaper'

export type RealismEffect = {
  enabled: boolean
  strength: number
}

export type RealismSettings = {
  baselineDrift: RealismEffect
  lineSlant: RealismEffect
  wordSize: RealismEffect
  layoutIrregularity: RealismEffect
  variantChoice: RealismEffect
  ink: RealismEffect
  fatigue: RealismEffect
  correlation: RealismEffect
  scanFilter: RealismEffect & {
    varyInkColor: boolean
  }
}

export type GlyphSourceMix = 'stencil' | 'notes' | 'blended'

export type HandwritingSettings = {
  paper: 'plain' | 'ruled' | 'grid'
  gridSizeMm: number
  sourceMix: GlyphSourceMix
  lineSpacingMm: number
  marginsMm: {
    left: number
    right: number
    top: number
    bottom: number
  }
  wordGapXHeight: number
  letterGapXHeight: number
  smartSpacing: boolean
  autoFit: boolean
  showGlyphBoxes: boolean
  baselineWobbleXHeight: number
  rotationDeg: number
  sizeJitterPct: number
  sizeScale: number
  inkWeightMm: number
  physicalCalibration: {
    realLowercaseHeightMm: number
    measuredMedianXHeightMm: number
    appliedSizeScale: number
  } | null
  inkColor: string
  penPaper: PenPaperSettings
  localStyleProfile: LocalStyleProfile
  realism: RealismSettings
}

export type HandwritingRender = {
  pages: HTMLCanvasElement[]
  pageCount: number
  missingCharacters: string[]
}

export type HandwritingRenderOptions = {
  pixelsPerMm?: number
  collectPages?: boolean
  pageIndexes?: number[]
  onPageRendered?: (
    page: HTMLCanvasElement,
    pageIndex: number,
    pageCount: number,
  ) => void | Promise<void>
  glyphMetrics?: GlyphMetrics | null
}

export type HandwritingContentBlock =
  | { kind: 'text'; text: string }
  | { kind: 'image'; blob: Blob; widthMm: number }

type EdgeRow = {
  topMm: number
  bottomMm: number
  leftEdgeMm: number
  rightEdgeMm: number
}

type EdgeProfile = EdgeRow[]

type WordStyle = {
  id: number
  sizeFactor: number
  rotationDeg: number
  inkDensity: number
  inkColor: string
}

type GlyphInstance = {
  glyph: ExtractedGlyph
  instanceSeed: number
  wordId: number
  wordRotationDeg: number
  wordInkDensity: number
  wordInkColor: string
  widthMm: number
  heightMm: number
  leftPadMm: number
  offsetBelowBaselineMm: number
  sizeFactor: number
  gapMm: number
  rotationDeg: number
  edgeProfile?: EdgeProfile
}

type PlacedGlyph = {
  instance: GlyphInstance
  xMm: number
  wordStartMm: number
}

type TextLine = {
  placements: PlacedGlyph[]
  cursorMm: number
  rightEdgeMm: number
  startOffsetMm: number
  lastGlyph?: PlacedGlyph
}

type DriftWave = {
  amplitude: number
  periodMm: number
  phase: number
}

type TintedGlyph = {
  canvas: HTMLCanvasElement
  rawWidth: number
  rawHeight: number
  paddingPx: number
}

type FlowItem =
  | { kind: 'line'; line: TextLine }
  | { kind: 'image'; bitmap: ImageBitmap; widthMm: number; heightMm: number }

type PositionedFlowItem =
  | { kind: 'line'; line: TextLine; baselineY: number }
  | {
      kind: 'image'
      bitmap: ImageBitmap
      xMm: number
      topMm: number
      widthMm: number
      heightMm: number
    }

const edgeProfileCache = new WeakMap<Blob, Promise<EdgeProfile>>()
const diagramBitmapCache = new WeakMap<Blob, Promise<ImageBitmap>>()
const PUNCTUATION = /^[.,;:!?]+$/u
const ENDS_WITH_PUNCTUATION = /[.,;:!?]+$/u

function getDiagramBitmap(blob: Blob) {
  const cached = diagramBitmapCache.get(blob)
  if (cached) return cached

  const bitmapPromise = createImageBitmap(blob).catch((error: unknown) => {
    diagramBitmapCache.delete(blob)
    const detail =
      error instanceof Error ? error.message : 'The image could not be decoded.'
    throw new Error(`Could not render the uploaded diagram. ${detail}`)
  })
  diagramBitmapCache.set(blob, bitmapPromise)
  return bitmapPromise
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

function randomSigned(random: () => number, magnitude: number) {
  return (random() * 2 - 1) * magnitude
}

function deriveInstanceSeed(seed: number, identity: string, index: number) {
  let value = seed >>> 0
  for (const character of identity) {
    value = Math.imul(value ^ character.charCodeAt(0), 16777619)
  }
  value = Math.imul(value ^ index, 2246822519)
  return value >>> 0
}

function validateSettings(settings: HandwritingSettings) {
  const { widthMm, heightMm } = STENCIL_LAYOUT.page
  const { marginsMm, realism } = settings
  const numericValues = [
    settings.lineSpacingMm,
    settings.gridSizeMm,
    settings.wordGapXHeight,
    settings.letterGapXHeight,
    settings.baselineWobbleXHeight,
    settings.rotationDeg,
    settings.sizeJitterPct,
    settings.sizeScale,
    settings.inkWeightMm,
    settings.penPaper.lineWidthMm,
    settings.penPaper.inkSkipPooling.skipProbability,
    ...[
      settings.penPaper.strokeWidth,
      settings.penPaper.widthVariation,
      settings.penPaper.edgeRoughness,
      settings.penPaper.handWobble,
      settings.penPaper.shapeChange,
      settings.penPaper.inkSkipPooling,
      settings.penPaper.paperFibre,
      settings.penPaper.paperWarmth,
      settings.penPaper.printedLines,
    ].flatMap((effect) => [effect.strength]),
    settings.localStyleProfile.slantDeg,
    settings.localStyleProfile.baselineDriftRatio,
    settings.localStyleProfile.wordSizeVariationPct,
    settings.localStyleProfile.inkSpreadRatio,
    ...(settings.physicalCalibration
      ? [
          settings.physicalCalibration.realLowercaseHeightMm,
          settings.physicalCalibration.measuredMedianXHeightMm,
          settings.physicalCalibration.appliedSizeScale,
        ]
      : []),
    marginsMm.left,
    marginsMm.right,
    marginsMm.top,
    marginsMm.bottom,
    ...Object.values(realism).map((effect) => effect.strength),
  ]
  if (numericValues.some((value) => !Number.isFinite(value))) {
    throw new Error('All handwriting settings must be valid numbers.')
  }
  if (settings.lineSpacingMm <= 0) {
    throw new Error('Line spacing must be greater than zero.')
  }
  if (settings.gridSizeMm < 2 || settings.gridSizeMm > 25) {
    throw new Error('Grid square size must be between 2 mm and 25 mm.')
  }
  if (
    settings.inkWeightMm < -0.3 ||
    settings.inkWeightMm > 0.3 ||
    settings.penPaper.lineWidthMm <= 0 ||
    settings.penPaper.inkSkipPooling.skipProbability < 0 ||
    settings.penPaper.inkSkipPooling.skipProbability > 0.25 ||
    settings.penPaper.paperFibre.strength < 0 ||
    settings.penPaper.paperFibre.strength > 0.2 ||
    settings.penPaper.paperWarmth.strength < 0 ||
    settings.penPaper.paperWarmth.strength > 0.35 ||
    [
      settings.penPaper.strokeWidth,
      settings.penPaper.widthVariation,
      settings.penPaper.edgeRoughness,
      settings.penPaper.handWobble,
      settings.penPaper.shapeChange,
      settings.penPaper.inkSkipPooling,
      settings.penPaper.printedLines,
    ].some((effect) => effect.strength < 0 || effect.strength > 2) ||
    settings.wordGapXHeight < 1 ||
    settings.wordGapXHeight > 5 ||
    settings.letterGapXHeight < 0 ||
    settings.letterGapXHeight > 0.8 ||
    settings.baselineWobbleXHeight < 0 ||
    settings.baselineWobbleXHeight > 0.8 ||
    settings.rotationDeg < 0 ||
    settings.sizeJitterPct < 0 ||
    settings.sizeJitterPct >= 100 ||
    settings.localStyleProfile.slantDeg < 0 ||
    settings.localStyleProfile.slantDeg > 12 ||
    settings.localStyleProfile.baselineDriftRatio < 0 ||
    settings.localStyleProfile.baselineDriftRatio > 0.1 ||
    settings.localStyleProfile.wordSizeVariationPct < 0 ||
    settings.localStyleProfile.wordSizeVariationPct > 10 ||
    settings.localStyleProfile.inkSpreadRatio < 0 ||
    settings.localStyleProfile.inkSpreadRatio > 0.04 ||
    (settings.physicalCalibration
      ? settings.localStyleProfile.lowercaseHeightRatio <= 0
      : settings.localStyleProfile.lowercaseHeightRatio < 0.3 ||
        settings.localStyleProfile.lowercaseHeightRatio > 0.55) ||
    Object.values(realism).some(
      (effect) => effect.strength < 0 || effect.strength > 2,
    )
  ) {
    throw new Error('Spacing and realism settings are outside the supported range.')
  }
  if (
    marginsMm.left < 0 ||
    marginsMm.right < 0 ||
    marginsMm.top < 0 ||
    marginsMm.bottom < 0 ||
    marginsMm.left + marginsMm.right >= widthMm ||
    marginsMm.top + marginsMm.bottom >= heightMm
  ) {
    throw new Error('Page margins must leave room for handwriting.')
  }
  if (settings.sizeScale <= 0) {
    throw new Error('Glyph size must be greater than zero.')
  }
  if (
    settings.physicalCalibration &&
    (settings.physicalCalibration.realLowercaseHeightMm <= 0 ||
      settings.physicalCalibration.measuredMedianXHeightMm <= 0 ||
      settings.physicalCalibration.appliedSizeScale <= 0)
  ) {
    throw new Error('Physical glyph calibration must contain positive measurements.')
  }
}

function enabledAmount(effect: RealismEffect, amount: number) {
  return effect.enabled ? amount * effect.strength : 0
}

async function createTintedGlyph(
  blob: Blob,
  color: string,
  dilationPx: number,
  blurPx: number,
  density: number,
  inkWeightMm: number,
  glyphHeightMm: number,
  sizeFactor: number,
): Promise<TintedGlyph> {
  const image = new Image()
  const objectUrl = URL.createObjectURL(blob)
  try {
    image.src = objectUrl
    await image.decode()
    const rawWidth = image.naturalWidth
    const rawHeight = image.naturalHeight
    const erosionPx =
      inkWeightMm < 0 && glyphHeightMm > 0 && sizeFactor > 0
        ? (Math.abs(inkWeightMm) * rawHeight) /
          (glyphHeightMm * sizeFactor)
        : 0
    const effectiveDilationPx =
      dilationPx +
      (inkWeightMm > 0 && glyphHeightMm > 0
        ? (inkWeightMm * rawHeight) / (glyphHeightMm * sizeFactor)
        : 0)
    const paddingPx = Math.ceil(
      effectiveDilationPx + blurPx * 2 + 1,
    )
    const canvas = document.createElement('canvas')
    canvas.width = rawWidth + paddingPx * 2
    canvas.height = rawHeight + paddingPx * 2
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Could not create an ink canvas.')

    context.drawImage(image, paddingPx, paddingPx)
    if (effectiveDilationPx > 0) {
      for (let step = 0; step < 8; step += 1) {
        const angle = (step / 8) * Math.PI * 2
        context.drawImage(
          image,
          paddingPx + Math.cos(angle) * effectiveDilationPx,
          paddingPx + Math.sin(angle) * effectiveDilationPx,
        )
      }
    }

    context.globalCompositeOperation = 'source-in'
    context.fillStyle = color
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.globalCompositeOperation = 'source-over'
    if (erosionPx > 0) {
      const imageData = context.getImageData(0, 0, canvas.width, canvas.height)
      const sourceAlpha = new Uint8ClampedArray(imageData.data)
      const lowerRadius = Math.floor(erosionPx)
      const upperRadius = Math.ceil(erosionPx)
      const radiusFraction = erosionPx - lowerRadius
      function minimumAlphaAt(x: number, y: number, radius: number) {
        let minimumAlpha = 255
        for (let offsetY = -radius; offsetY <= radius; offsetY += 1) {
          for (let offsetX = -radius; offsetX <= radius; offsetX += 1) {
            if (offsetX * offsetX + offsetY * offsetY > radius ** 2) continue
            const sampleX = x + offsetX
            const sampleY = y + offsetY
            const sampleAlpha =
              sampleX < 0 ||
              sampleX >= canvas.width ||
              sampleY < 0 ||
              sampleY >= canvas.height
                ? 0
                : sourceAlpha[(sampleY * canvas.width + sampleX) * 4 + 3] ?? 0
            minimumAlpha = Math.min(minimumAlpha, sampleAlpha)
            if (minimumAlpha === 0) return 0
          }
        }
        return minimumAlpha
      }

      for (let y = 0; y < canvas.height; y += 1) {
        for (let x = 0; x < canvas.width; x += 1) {
          const lowerAlpha = minimumAlphaAt(x, y, lowerRadius)
          const upperAlpha = minimumAlphaAt(x, y, upperRadius)
          imageData.data[(y * canvas.width + x) * 4 + 3] = Math.round(
            lowerAlpha * (1 - radiusFraction) + upperAlpha * radiusFraction,
          )
        }
      }
      context.putImageData(imageData, 0, 0)
    }
    if (density !== 1) {
      const imageData = context.getImageData(0, 0, canvas.width, canvas.height)
      for (let index = 3; index < imageData.data.length; index += 4) {
        imageData.data[index] = Math.min(
          255,
          Math.round((imageData.data[index] ?? 0) * density),
        )
      }
      context.putImageData(imageData, 0, 0)
    }
    return { canvas, rawWidth, rawHeight, paddingPx }
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

async function createEdgeProfile(glyph: ExtractedGlyph): Promise<EdgeProfile> {
  const image = new Image()
  const objectUrl = URL.createObjectURL(glyph.blob)
  try {
    image.src = objectUrl
    await image.decode()
    const width = image.naturalWidth
    const height = image.naturalHeight
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context || width === 0 || height === 0) {
      throw new Error(`Could not read the ink bitmap for “${glyph.label}”.`)
    }

    context.drawImage(image, 0, 0)
    const alpha = context.getImageData(0, 0, width, height).data
    const rowHeightMm = glyph.hMm / height
    const glyphTopMm = glyph.offsetBelowBaselineMm - glyph.hMm
    const profile: EdgeProfile = []

    for (let y = 0; y < height; y += 1) {
      let left = width
      let right = -1
      for (let x = 0; x < width; x += 1) {
        if ((alpha[(y * width + x) * 4 + 3] ?? 0) === 0) continue
        left = Math.min(left, x)
        right = Math.max(right, x)
      }
      if (right < left) continue

      profile.push({
        topMm: glyphTopMm + y * rowHeightMm,
        bottomMm: glyphTopMm + (y + 1) * rowHeightMm,
        leftEdgeMm: (left / width) * glyph.wMm,
        rightEdgeMm: ((right + 1) / width) * glyph.wMm,
      })
    }

    return profile
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

function getEdgeProfile(glyph: ExtractedGlyph) {
  const cached = edgeProfileCache.get(glyph.blob)
  if (cached) return cached

  const profilePromise = createEdgeProfile(glyph).catch((error: unknown) => {
    edgeProfileCache.delete(glyph.blob)
    throw error
  })
  edgeProfileCache.set(glyph.blob, profilePromise)
  return profilePromise
}

function silhouetteSeparation(left: GlyphInstance, right: GlyphInstance) {
  const leftProfile = left.edgeProfile ?? []
  const rightProfile = right.edgeProfile ?? []
  let leftIndex = 0
  let rightIndex = 0
  let maximumOverlapMm = Number.NEGATIVE_INFINITY

  while (leftIndex < leftProfile.length && rightIndex < rightProfile.length) {
    const leftRow = leftProfile[leftIndex]
    const rightRow = rightProfile[rightIndex]
    if (!leftRow || !rightRow) break

    const leftTopMm = leftRow.topMm * left.sizeFactor
    const leftBottomMm = leftRow.bottomMm * left.sizeFactor
    const rightTopMm = rightRow.topMm * right.sizeFactor
    const rightBottomMm = rightRow.bottomMm * right.sizeFactor

    if (Math.min(leftBottomMm, rightBottomMm) > Math.max(leftTopMm, rightTopMm)) {
      maximumOverlapMm = Math.max(
        maximumOverlapMm,
        leftRow.rightEdgeMm * left.sizeFactor -
          rightRow.leftEdgeMm * right.sizeFactor,
      )
    }

    if (leftBottomMm <= rightBottomMm) leftIndex += 1
    if (rightBottomMm <= leftBottomMm) rightIndex += 1
  }

  if (!Number.isFinite(maximumOverlapMm)) {
    return left.widthMm + left.gapMm
  }

  const silhouetteGapMm = maximumOverlapMm + left.gapMm
  const minimumSeparationMm = left.widthMm - right.widthMm * 0.15
  return Math.max(silhouetteGapMm, minimumSeparationMm)
}

function createDriftWaves(random: () => number, amplitudeMm: number): DriftWave[] {
  const periods = [82, 47, 29]
  const weights = [0.5, 0.3, 0.2]
  return periods.map((periodMm, index) => ({
    amplitude: amplitudeMm * (weights[index] ?? 0),
    periodMm: periodMm * (0.85 + random() * 0.3),
    phase: random() * Math.PI * 2,
  }))
}

function driftAt(waves: DriftWave[], xMm: number) {
  return waves.reduce(
    (sum, wave) =>
      sum +
      wave.amplitude * Math.sin((Math.PI * 2 * xMm) / wave.periodMm + wave.phase),
    0,
  )
}

function randomNormal(random: () => number) {
  const first = Math.max(random(), Number.EPSILON)
  const second = random()
  return Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * second)
}

function combineBaselineDrift(
  waves: DriftWave[],
  xMm: number,
  targetDeviationMm: number,
  random: () => number,
) {
  const lineDeviationMm = Math.sqrt(
    waves.reduce((sum, wave) => sum + wave.amplitude ** 2 / 2, 0),
  )
  const lineScale =
    lineDeviationMm > targetDeviationMm && lineDeviationMm > 0
      ? targetDeviationMm / lineDeviationMm
      : 1
  const remainingDeviationMm = Math.sqrt(
    Math.max(
      0,
      targetDeviationMm ** 2 - (lineDeviationMm * lineScale) ** 2,
    ),
  )

  return (
    driftAt(waves, xMm) * lineScale +
    randomNormal(random) * remainingDeviationMm
  )
}

function varyColorBrightness(hex: string, factor: number) {
  const value = Number.parseInt(hex.slice(1), 16)
  const channels = [
    (value >> 16) & 0xff,
    (value >> 8) & 0xff,
    value & 0xff,
  ]
  return `#${channels
    .map((channel) =>
      Math.max(0, Math.min(255, Math.round(channel * factor)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`
}

function emptyLine(startOffsetMm: number): TextLine {
  return {
    placements: [],
    cursorMm: 0,
    rightEdgeMm: 0,
    startOffsetMm,
  }
}

function copyLine(line: TextLine): TextLine {
  return {
    placements: [...line.placements],
    cursorMm: line.cursorMm,
    rightEdgeMm: line.rightEdgeMm,
    startOffsetMm: line.startOffsetMm,
    lastGlyph: line.lastGlyph,
  }
}

function appendSpace(line: TextLine, widthMm: number) {
  if (line.lastGlyph) {
    line.cursorMm -= line.lastGlyph.instance.gapMm
  }
  line.cursorMm += widthMm
  line.lastGlyph = undefined
}

function appendGlyph(
  line: TextLine,
  instance: GlyphInstance,
  smartSpacing: boolean,
) {
  let xMm = line.cursorMm + instance.leftPadMm
  if (smartSpacing && line.lastGlyph) {
    xMm =
      line.lastGlyph.xMm +
      silhouetteSeparation(line.lastGlyph.instance, instance)
  }

  const sameWord = line.lastGlyph?.instance.wordId === instance.wordId
  const placedGlyph: PlacedGlyph = {
    instance,
    xMm,
    wordStartMm: sameWord ? line.lastGlyph?.wordStartMm ?? xMm : xMm,
  }
  line.placements.push(placedGlyph)
  line.rightEdgeMm = Math.max(line.rightEdgeMm, xMm + instance.widthMm)
  line.cursorMm =
    xMm - instance.leftPadMm + instance.widthMm + instance.gapMm
  line.lastGlyph = placedGlyph
}

type WritingStateSnapshot = {
  /** Smoothly drifting neat (-1) to quick (+1) latent state */
  pace: number
  /** Smooth multiplicative size factor */
  sizeFactor: number
  /** Smooth slant offset in degrees */
  slantDeg: number
  /** Smooth spacing multiplier */
  spacingFactor: number
  /** True during occasional brief rushed bursts */
  rushedBurst: boolean
}

function createWritingStateProcess(random: () => number, strength: number) {
  let pace = 0
  let sizeDrift = 0
  let slantDrift = 0
  let spacingDrift = 0
  let burstRemaining = 0

  return {
    stepWord(): WritingStateSnapshot {
      if (strength <= 0) {
        return {
          pace: 0,
          sizeFactor: 1,
          slantDeg: 0,
          spacingFactor: 1,
          rushedBurst: false,
        }
      }
      // AR(1) / Ornstein-Uhlenbeck updates so adjacent words and lines correlate
      pace = 0.86 * pace + Math.sqrt(1 - 0.86 ** 2) * randomNormal(random)
      sizeDrift = 0.82 * sizeDrift + Math.sqrt(1 - 0.82 ** 2) * randomNormal(random)
      slantDrift = 0.85 * slantDrift + Math.sqrt(1 - 0.85 ** 2) * randomNormal(random)
      spacingDrift = 0.8 * spacingDrift + Math.sqrt(1 - 0.8 ** 2) * randomNormal(random)

      if (burstRemaining > 0) {
        burstRemaining -= 1
      } else if (random() < 0.055 * strength) {
        burstRemaining = 2 + Math.floor(random() * 4)
      }
      const rushedBurst = burstRemaining > 0
      const effectivePace = Math.max(
        -2,
        Math.min(2, pace + (rushedBurst ? 0.95 : 0)),
      )
      return {
        pace: effectivePace,
        sizeFactor: 1 + (sizeDrift * 0.028 - effectivePace * 0.012) * strength,
        slantDeg: (slantDrift * 0.55 + effectivePace * 0.45) * strength,
        spacingFactor: Math.max(
          0.78,
          Math.min(1.3, 1 + (spacingDrift * 0.06 - effectivePace * 0.05) * strength),
        ),
        rushedBurst,
      }
    },
  }
}

function makeWordStyle(
  random: () => number,
  wordId: number,
  settings: HandwritingSettings,
  state?: WritingStateSnapshot,
): WordStyle {
  const { realism } = settings
  const wordSize = enabledAmount(
    realism.wordSize,
    settings.localStyleProfile.wordSizeVariationPct / 100,
  )
  const slant = enabledAmount(realism.lineSlant, 0.8)
  const inkDensity = enabledAmount(realism.ink, 0.08)
  const varyInk =
    realism.scanFilter.enabled && realism.scanFilter.varyInkColor
      ? enabledAmount(realism.scanFilter, 0.05)
      : 0

  return {
    id: wordId,
    sizeFactor:
      (1 + randomSigned(random, wordSize)) * (state?.sizeFactor ?? 1),
    rotationDeg: randomSigned(random, slant) + (state?.slantDeg ?? 0),
    inkDensity: 1 + randomSigned(random, inkDensity),
    inkColor: varyColorBrightness(
      settings.inkColor,
      1 + randomSigned(random, varyInk),
    ),
  }
}

function applyScanFilter(
  source: HTMLCanvasElement,
  random: () => number,
  settings: HandwritingSettings,
) {
  const effect = settings.realism.scanFilter
  if (!effect.enabled || effect.strength === 0) return source

  const strength = effect.strength
  const rotationDeg = randomSigned(random, 0.3 * strength)
  const canvas = document.createElement('canvas')
  canvas.width = source.width
  canvas.height = source.height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Could not apply the page scan filter.')

  context.fillStyle = '#f6f6f6'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.translate(canvas.width / 2, canvas.height / 2)
  context.rotate((rotationDeg * Math.PI) / 180)
  context.drawImage(source, -canvas.width / 2, -canvas.height / 2)
  context.setTransform(1, 0, 0, 1, 0, 0)

  context.fillStyle = `rgba(105, 105, 112, ${0.025 * strength})`
  context.fillRect(0, 0, canvas.width, canvas.height)
  const vignette = context.createRadialGradient(
    canvas.width / 2,
    canvas.height / 2,
    Math.min(canvas.width, canvas.height) * 0.25,
    canvas.width / 2,
    canvas.height / 2,
    Math.hypot(canvas.width / 2, canvas.height / 2),
  )
  vignette.addColorStop(0, 'rgba(25, 27, 35, 0)')
  vignette.addColorStop(1, `rgba(25, 27, 35, ${0.055 * strength})`)
  context.fillStyle = vignette
  context.fillRect(0, 0, canvas.width, canvas.height)

  const imageData = context.getImageData(0, 0, canvas.width, canvas.height)
  const noiseLimit = 3 * strength
  for (let index = 0; index < imageData.data.length; index += 4) {
    const noise = Math.round(randomSigned(random, noiseLimit))
    for (let channel = 0; channel < 3; channel += 1) {
      const channelIndex = index + channel
      imageData.data[channelIndex] = Math.max(
        0,
        Math.min(
          255,
          (imageData.data[channelIndex] ?? 255) + noise,
        ),
      )
    }
  }
  context.putImageData(imageData, 0, 0)
  return canvas
}

export async function renderPage(
  content: string | HandwritingContentBlock[],
  settings: HandwritingSettings,
  glyphs: ExtractedGlyph[],
  seed: number,
  options: HandwritingRenderOptions = {},
): Promise<HandwritingRender> {
  validateSettings(settings)

  const pixelsPerMm = options.pixelsPerMm ?? PIXELS_PER_MM
  const collectPages = options.collectPages ?? true
  const random = mulberry32(seed)
  const glyphsByCharacter = new Map<string, ExtractedGlyph[]>()
  for (const glyph of glyphs) {
    if (glyph.missing || glyph.wMm <= 0 || glyph.hMm <= 0) continue
    const variants = glyphsByCharacter.get(glyph.char) ?? []
    variants.push(glyph)
    glyphsByCharacter.set(glyph.char, variants)
  }
  for (const variants of glyphsByCharacter.values()) {
    variants.sort((a, b) => (a.variant ?? 1) - (b.variant ?? 1))
  }

  const lowercaseHeights = glyphs
    .filter(
      (glyph) =>
        !glyph.missing &&
        /^[acemnorsuvwxz]$/u.test(glyph.char) &&
        Number.isFinite(glyph.hMm) &&
        glyph.hMm > 0,
    )
    .map((glyph) => glyph.hMm)
    .sort((a, b) => a - b)
  const middleHeightIndex = Math.floor(lowercaseHeights.length / 2)
  const typicalGlyphHeightMm =
    lowercaseHeights.length % 2 === 0 && lowercaseHeights.length > 0
      ? ((lowercaseHeights[middleHeightIndex - 1] ?? 0) +
          (lowercaseHeights[middleHeightIndex] ?? 0)) /
        2
      : lowercaseHeights[middleHeightIndex] ?? 4.5
  const sampleBandEnvelopeMm = (() => {
    let topMm = 0
    let bottomMm = 0
    for (const variants of glyphsByCharacter.values()) {
      for (const glyph of variants) {
        topMm = Math.min(topMm, glyph.offsetBelowBaselineMm - glyph.hMm)
        bottomMm = Math.max(bottomMm, glyph.offsetBelowBaselineMm)
      }
    }
    return bottomMm - topMm
  })()
  const requestedXHeightMm =
    settings.lineSpacingMm * settings.localStyleProfile.lowercaseHeightRatio
  const xHeightScale =
    (settings.localStyleProfile.enabled || settings.physicalCalibration) &&
    typicalGlyphHeightMm > 0
      ? requestedXHeightMm / typicalGlyphHeightMm
      : 1
  // Keep some vertical breathing room for neighboring lines, including tails.
  const envelopeScale =
    settings.localStyleProfile.enabled && sampleBandEnvelopeMm > 0
      ? (settings.lineSpacingMm * 0.9) / sampleBandEnvelopeMm
      : 1
  const profileSizeScale = Math.min(xHeightScale, envelopeScale)
  const effectiveSizeScale = settings.physicalCalibration
    ? Math.min(
        profileSizeScale *
          (settings.sizeScale / settings.physicalCalibration.appliedSizeScale),
        envelopeScale,
      )
    : settings.sizeScale * profileSizeScale

  const missingCharacters = new Set<string>()
  const variantHistory = new Map<string, string[]>()
  let glyphInstanceIndex = 0
  const measuredXHeightMm = options.glyphMetrics?.xHeight.medianMm ?? 0
  const xHeightMm =
    (measuredXHeightMm > 0 ? measuredXHeightMm : typicalGlyphHeightMm) *
    effectiveSizeScale
  const letterGapMm = settings.letterGapXHeight * xHeightMm
  const wordGapMm = settings.wordGapXHeight * xHeightMm
  const maxLineWidthMm =
    STENCIL_LAYOUT.page.widthMm - settings.marginsMm.left - settings.marginsMm.right

  function makeLine() {
    const startOffsetMm = enabledAmount(
      settings.realism.layoutIrregularity,
      randomSigned(random, 1),
    )
    return emptyLine(startOffsetMm)
  }

  function poolForCharacter(character: string): ExtractedGlyph[] {
    const all = glyphsByCharacter.get(character)
    if (!all || all.length === 0) return []
    if (settings.sourceMix === 'stencil') {
      const stencilOnly = all.filter((g) => (g.source ?? 'stencil') === 'stencil')
      return stencilOnly.length > 0 ? stencilOnly : all
    }
    if (settings.sourceMix === 'notes') {
      const notesOnly = all.filter((g) => (g.source ?? 'stencil') === 'notes')
      return notesOnly.length > 0 ? notesOnly : all
    }
    return all
  }

  function pickWeightedVariant(
    candidates: ExtractedGlyph[],
    context: {
      positionInWord: 'start' | 'middle' | 'end'
      leftNeighborLabel?: string
      rightNeighborLabel?: string
      targetHeightFactor?: number
    },
  ): ExtractedGlyph | undefined {
    if (candidates.length === 0) return undefined
    if (candidates.length === 1) return candidates[0]

    const meanHeight =
      candidates.reduce((sum, g) => sum + g.hMm, 0) / candidates.length
    const targetHeight = meanHeight * (context.targetHeightFactor ?? 1)
    const weights = candidates.map((glyph) => {
      let weight = 1
      if (glyph.positionInWord && glyph.positionInWord === context.positionInWord) {
        weight *= 2.2
      }
      if (
        context.leftNeighborLabel &&
        glyph.leftNeighborLabel === context.leftNeighborLabel
      ) {
        weight *= 1.8
      }
      if (
        context.rightNeighborLabel &&
        glyph.rightNeighborLabel === context.rightNeighborLabel
      ) {
        weight *= 1.8
      }
      if (targetHeight > 0 && glyph.hMm > 0) {
        const relativeDiff = Math.abs(glyph.hMm - targetHeight) / targetHeight
        weight *= Math.max(0.4, 1.3 - relativeDiff)
      }
      return weight
    })
    const totalWeight = weights.reduce((sum, w) => sum + w, 0)
    if (totalWeight <= 0) {
      return candidates[Math.floor(random() * candidates.length)]
    }
    let pick = random() * totalWeight
    for (let i = 0; i < candidates.length; i += 1) {
      pick -= weights[i] ?? 0
      if (pick <= 0) return candidates[i]
    }
    return candidates[candidates.length - 1]
  }

  function makeGlyphInstance(
    character: string,
    word: WordStyle,
    context: {
      positionInWord: 'start' | 'middle' | 'end'
      leftNeighborLabel?: string
      rightNeighborLabel?: string
    },
  ): GlyphInstance | undefined {
    const variants = poolForCharacter(character)
    if (variants.length === 0) {
      missingCharacters.add(character)
      return undefined
    }

    let candidates = variants
    if (settings.realism.variantChoice.enabled) {
      const history = variantHistory.get(character) ?? []
      const historyDepth = Math.round(
        settings.realism.variantChoice.strength * 2,
      )
      const recent = historyDepth > 0 ? history.slice(-historyDepth) : []
      const notRecentlyUsed = variants.filter(
        (glyph) => !recent.includes(glyph.id),
      )
      if (notRecentlyUsed.length > 0) {
        candidates = notRecentlyUsed
      } else {
        const notAdjacent = variants.filter(
          (glyph) => glyph.id !== recent[recent.length - 1],
        )
        if (notAdjacent.length > 0) candidates = notAdjacent
      }
    }
    const chosen = pickWeightedVariant(candidates, {
      ...context,
      targetHeightFactor: word.sizeFactor,
    })
    if (!chosen) return undefined

    const instanceSeed = deriveInstanceSeed(
      seed,
      `${chosen.id}:${character}`,
      glyphInstanceIndex,
    )
    glyphInstanceIndex += 1
    if (settings.realism.variantChoice.enabled) {
      const recent = variantHistory.get(character) ?? []
      variantHistory.set(character, [...recent, chosen.id].slice(-6))
    }

    const wordGlyphSize = enabledAmount(settings.realism.wordSize, 0.015)
    const sizeFactor =
      effectiveSizeScale *
      word.sizeFactor *
      (1 + randomSigned(random, wordGlyphSize)) *
      (1 + randomSigned(random, settings.sizeJitterPct / 100))
    return {
      glyph: chosen,
      instanceSeed,
      wordId: word.id,
      wordRotationDeg: word.rotationDeg,
      wordInkDensity: word.inkDensity,
      wordInkColor: word.inkColor,
      widthMm: chosen.wMm * sizeFactor,
      heightMm: chosen.hMm * sizeFactor,
      leftPadMm: chosen.leftPadMm * sizeFactor,
      offsetBelowBaselineMm: chosen.offsetBelowBaselineMm * sizeFactor,
      sizeFactor,
      gapMm: letterGapMm,
      rotationDeg: randomSigned(random, settings.rotationDeg),
    }
  }

  function measureSpaces(count: number) {
    let width = 0
    for (let index = 0; index < count; index += 1) {
      width += wordGapMm * (1 + randomSigned(random, 0.25))
    }
    return width
  }

  const contentBlocks: HandwritingContentBlock[] =
    typeof content === 'string' ? [{ kind: 'text', text: content }] : content
  const flowItems: FlowItem[] = []
  let currentLine = makeLine()
  let pendingSpaces = 0
  let punctuationNeedsSingleSpace = false
  let nextWordId = 0
  const layoutStrength = settings.realism.layoutIrregularity.enabled
    ? settings.realism.layoutIrregularity.strength
    : 0
  const maximumLineSpacing = settings.lineSpacingMm + 0.3 * layoutStrength
  const bottomLimitMm = STENCIL_LAYOUT.page.heightMm - settings.marginsMm.bottom
  const printableHeightMm = bottomLimitMm - settings.marginsMm.top

  function flushCurrentLine() {
    flowItems.push({ kind: 'line', line: currentLine })
    currentLine = makeLine()
  }

  const correlationStrength = enabledAmount(settings.realism.correlation, 1)
  const writingStateProcess = createWritingStateProcess(
    random,
    correlationStrength,
  )

  async function appendTextBlock(text: string) {
    const normalizedText = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ')
    const tokens = normalizedText.match(/\n| +|[^ \n]+/gu) ?? []

    for (const token of tokens) {
      if (token === '\n') {
        flushCurrentLine()
        pendingSpaces = 0
        punctuationNeedsSingleSpace = false
        continue
      }
      if (/^ +$/u.test(token)) {
        pendingSpaces = punctuationNeedsSingleSpace
          ? 1
          : pendingSpaces + token.length
        continue
      }

      const wordParts = token.match(/[^.,;:!?]+[.,;:!?]*|[.,;:!?]+/gu) ?? []
      for (const part of wordParts) {
        if (PUNCTUATION.test(part)) {
          pendingSpaces = 0
          punctuationNeedsSingleSpace = false
        }

        const writingState = writingStateProcess.stepWord()
        const word = makeWordStyle(random, nextWordId++, settings, writingState)
        const partChars = Array.from(part)
        const wordInstances: GlyphInstance[] = []
        for (const [charIndex, character] of partChars.entries()) {
          const positionInWord: 'start' | 'middle' | 'end' =
            charIndex === 0
              ? 'start'
              : charIndex === partChars.length - 1
                ? 'end'
                : 'middle'
          const instance = makeGlyphInstance(character, word, {
            positionInWord,
            leftNeighborLabel: partChars[charIndex - 1],
            rightNeighborLabel: partChars[charIndex + 1],
          })
          if (instance) {
            instance.gapMm = letterGapMm * writingState.spacingFactor
            wordInstances.push(instance)
          }
        }
        if (wordInstances.length === 0) {
          pendingSpaces = ENDS_WITH_PUNCTUATION.test(part) ? 1 : 0
          punctuationNeedsSingleSpace = pendingSpaces === 1
          continue
        }
        if (settings.smartSpacing) {
          const profiles = await Promise.all(
            wordInstances.map((instance) => getEdgeProfile(instance.glyph)),
          )
          wordInstances.forEach((instance, index) => {
            instance.edgeProfile = profiles[index]
          })
        }

        const leadingSpaceMm = measureSpaces(pendingSpaces)
        pendingSpaces = 0
        punctuationNeedsSingleSpace = false

        if (settings.autoFit && currentLine.placements.length > 0) {
          const measuredWord = copyLine(currentLine)
          if (leadingSpaceMm > 0) appendSpace(measuredWord, leadingSpaceMm)
          for (const instance of wordInstances) {
            appendGlyph(measuredWord, instance, settings.smartSpacing)
          }
          if (
            measuredWord.rightEdgeMm >
            maxLineWidthMm - measuredWord.startOffsetMm
          ) {
            flushCurrentLine()
          }
        }

        let spacesForNextGlyph = leadingSpaceMm
        for (const instance of wordInstances) {
          const measuredGlyph = copyLine(currentLine)
          if (spacesForNextGlyph > 0) appendSpace(measuredGlyph, spacesForNextGlyph)
          appendGlyph(measuredGlyph, instance, settings.smartSpacing)

          if (
            currentLine.placements.length > 0 &&
            measuredGlyph.rightEdgeMm >
              maxLineWidthMm - measuredGlyph.startOffsetMm
          ) {
            flushCurrentLine()
            appendGlyph(currentLine, instance, settings.smartSpacing)
          } else {
            currentLine = measuredGlyph
          }
          spacesForNextGlyph = 0
        }

        if (ENDS_WITH_PUNCTUATION.test(part)) {
          pendingSpaces = 1
          punctuationNeedsSingleSpace = true
        }
      }
    }
  }

  for (const [index, block] of contentBlocks.entries()) {
    const nextBlock = contentBlocks[index + 1]
    if (block.kind === 'image') {
      if (currentLine.placements.length > 0) flushCurrentLine()
      pendingSpaces = 0
      punctuationNeedsSingleSpace = false
      const bitmap = await getDiagramBitmap(block.blob)
      const requestedWidthMm = Math.min(
        Math.max(block.widthMm, 1),
        STENCIL_LAYOUT.page.widthMm -
          settings.marginsMm.left -
          settings.marginsMm.right,
      )
      const aspectRatio = bitmap.height / bitmap.width
      let widthMm = requestedWidthMm
      let heightMm = widthMm * aspectRatio
      if (heightMm > printableHeightMm) {
        const scale = printableHeightMm / heightMm
        widthMm *= scale
        heightMm = printableHeightMm
      }
      flowItems.push({ kind: 'image', bitmap, widthMm, heightMm })
      continue
    }

    await appendTextBlock(block.text)
    if (nextBlock?.kind === 'text') {
      flushCurrentLine()
      flowItems.push({ kind: 'line', line: currentLine })
      currentLine = makeLine()
    } else if (nextBlock?.kind === 'image' && block.text.length > 0) {
      flushCurrentLine()
    }
  }
  const lastBlock = contentBlocks[contentBlocks.length - 1]
  if (lastBlock?.kind !== 'image' || currentLine.placements.length > 0) {
    flowItems.push({ kind: 'line', line: currentLine })
  }

  const printableWidthMm =
    STENCIL_LAYOUT.page.widthMm -
    settings.marginsMm.left -
    settings.marginsMm.right
  const pageContents: PositionedFlowItem[][] = []
  let pageItems: PositionedFlowItem[] = []
  let lineY = settings.marginsMm.top
  let paginationY = settings.marginsMm.top

  function startNextPage() {
    if (pageItems.length > 0) pageContents.push(pageItems)
    pageItems = []
    lineY = settings.marginsMm.top
    paginationY = settings.marginsMm.top
  }

  for (const item of flowItems) {
    if (item.kind === 'line') {
      if (paginationY > bottomLimitMm && pageItems.length > 0) {
        startNextPage()
      }
      pageItems.push({ kind: 'line', line: item.line, baselineY: lineY })
      const lineAdvance =
        settings.lineSpacingMm +
        randomSigned(random, 0.3 * layoutStrength)
      lineY += lineAdvance
      paginationY += maximumLineSpacing
      continue
    }

    if (
      paginationY + item.heightMm > bottomLimitMm &&
      pageItems.length > 0
    ) {
      startNextPage()
    }
    pageItems.push({
      kind: 'image',
      bitmap: item.bitmap,
      xMm: settings.marginsMm.left + (printableWidthMm - item.widthMm) / 2,
      topMm: lineY,
      widthMm: item.widthMm,
      heightMm: item.heightMm,
    })
    lineY += item.heightMm + maximumLineSpacing
    paginationY += item.heightMm + maximumLineSpacing
  }
  if (pageItems.length > 0) pageContents.push(pageItems)

  const tintedGlyphs = new Map<
    Blob,
    Map<string, Promise<TintedGlyph>>
  >()
  const pages: HTMLCanvasElement[] = []

  for (const [pageIndex, pageContent] of pageContents.entries()) {
    if (
      options.pageIndexes &&
      !options.pageIndexes.includes(pageIndex)
    ) {
      continue
    }
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(STENCIL_LAYOUT.page.widthMm * pixelsPerMm)
    canvas.height = Math.round(STENCIL_LAYOUT.page.heightMm * pixelsPerMm)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not create an A4 preview canvas.')
    const paperRandom = mulberry32(
      deriveInstanceSeed(seed, `paper-${pageIndex}`, 0),
    )
    const scanRandom = mulberry32(
      deriveInstanceSeed(seed, `scan-${pageIndex}`, 0),
    )
    const pageRandom = mulberry32(
      deriveInstanceSeed(seed, `page-${pageIndex}`, 0),
    )
    context.fillStyle = paperBaseColor(settings.penPaper)
    context.fillRect(0, 0, canvas.width, canvas.height)

    if (settings.paper === 'ruled') {
      drawRuledLines(
        context,
        STENCIL_LAYOUT.page,
        settings.marginsMm,
        settings.lineSpacingMm,
        pixelsPerMm,
        paperRandom,
        settings.penPaper,
      )
    } else if (settings.paper === 'grid') {
      drawGridLines(
        context,
        STENCIL_LAYOUT.page,
        settings.marginsMm,
        settings.gridSizeMm,
        pixelsPerMm,
        paperRandom,
        settings.penPaper,
      )
    }

    const pageLineCount = pageContent.filter((item) => item.kind === 'line').length
    const fatigueStrength = enabledAmount(settings.realism.fatigue, 1)
    const fatigueSlantDirection = pageRandom() < 0.5 ? -1 : 1
    let lineIndex = 0
    for (const item of pageContent) {
      if (item.kind === 'image') {
        context.drawImage(
          item.bitmap,
          item.xMm * pixelsPerMm,
          item.topMm * pixelsPerMm,
          item.widthMm * pixelsPerMm,
          item.heightMm * pixelsPerMm,
        )
        continue
      }

      const line = item.line
      const baselineY = item.baselineY
      const pageProgress =
        pageLineCount <= 1 ? 0 : lineIndex / (pageLineCount - 1)
      lineIndex += 1
      const fatigueScale = 1 - pageProgress * 0.04 * fatigueStrength
      const lineRotation =
        randomSigned(
          pageRandom,
          enabledAmount(settings.realism.lineSlant, 0.4),
        ) +
        fatigueSlantDirection *
          pageProgress *
          2 *
          fatigueStrength
      const driftWaves = createDriftWaves(
        pageRandom,
        enabledAmount(
          settings.realism.baselineDrift,
          settings.localStyleProfile.enabled
            ? typicalGlyphHeightMm *
                effectiveSizeScale *
                settings.localStyleProfile.baselineDriftRatio
            : 0.6,
        ),
      )

      context.save()
      context.translate(
        (settings.marginsMm.left + line.startOffsetMm) * pixelsPerMm,
        baselineY * pixelsPerMm,
      )
      context.rotate((lineRotation * Math.PI) / 180)

      for (const { instance, xMm, wordStartMm } of line.placements) {
        const inkEffect = settings.realism.ink
        const baseDilationMm = enabledAmount(
          inkEffect,
          settings.localStyleProfile.enabled
            ? instance.heightMm * settings.localStyleProfile.inkSpreadRatio
            : 0.15,
        )
        const dilationPx = baseDilationMm * pixelsPerMm
        const blurPx =
          enabledAmount(inkEffect, 0.3) *
          (pixelsPerMm / PIXELS_PER_MM)
        const weightScale = instance.sizeFactor
        let tintedGlyph: TintedGlyph | Awaited<ReturnType<typeof processPenGlyph>>
        if (settings.penPaper.enabled) {
          tintedGlyph = await processPenGlyph(
            instance.glyph,
            instance.instanceSeed,
            weightScale,
            settings.penPaper,
            options.glyphMetrics ?? null,
            instance.wordInkDensity,
            baseDilationMm,
            settings.inkWeightMm,
          )
        } else {
          const cacheKey = `${instance.wordInkColor}:${dilationPx}:${blurPx}:${instance.wordInkDensity}:${settings.inkWeightMm}:${weightScale}`
          const glyphCache =
            tintedGlyphs.get(instance.glyph.blob) ?? new Map()
          tintedGlyphs.set(instance.glyph.blob, glyphCache)
          let tintedPromise = glyphCache.get(cacheKey)
          if (!tintedPromise) {
            tintedPromise = createTintedGlyph(
              instance.glyph.blob,
              instance.wordInkColor,
              dilationPx,
              blurPx,
              instance.wordInkDensity,
              settings.inkWeightMm,
              instance.glyph.hMm,
              weightScale,
            )
            glyphCache.set(cacheKey, tintedPromise)
          }
          tintedGlyph = await tintedPromise
        }

        const widthMm = instance.widthMm * fatigueScale
        const heightMm = instance.heightMm * fatigueScale
        const widthPx = widthMm * pixelsPerMm
        const heightPx = heightMm * pixelsPerMm
        const sizeFactor = widthPx / tintedGlyph.rawWidth
        const paddingPx = tintedGlyph.paddingPx * sizeFactor
        const baselineOffsetMm =
          instance.offsetBelowBaselineMm * fatigueScale +
          combineBaselineDrift(
            driftWaves,
            xMm,
            xHeightMm * settings.baselineWobbleXHeight,
            pageRandom,
          )
        const topMm = baselineOffsetMm - heightMm
        const localCenterX =
          (xMm - wordStartMm + widthMm / 2) * pixelsPerMm
        const localCenterY =
          (topMm + heightMm / 2) * pixelsPerMm

        context.save()
        context.translate(wordStartMm * pixelsPerMm, 0)
        context.rotate((instance.wordRotationDeg * Math.PI) / 180)
        context.translate(localCenterX, localCenterY)
        context.rotate((instance.rotationDeg * Math.PI) / 180)
        if (settings.localStyleProfile.enabled) {
          context.transform(
            1,
            0,
            -Math.tan(
              (settings.localStyleProfile.slantDeg * Math.PI) / 180,
            ),
            1,
            0,
            0,
          )
        }
        context.globalAlpha = 1
        context.filter = blurPx > 0 ? `blur(${blurPx}px)` : 'none'
        if (settings.penPaper.enabled) {
          context.globalCompositeOperation = 'multiply'
        }
        context.drawImage(
          tintedGlyph.canvas,
          -widthPx / 2 - paddingPx,
          -heightPx / 2 - paddingPx,
          widthPx + paddingPx * 2,
          heightPx + paddingPx * 2,
        )
        context.filter = 'none'
        context.globalCompositeOperation = 'source-over'
        if (settings.showGlyphBoxes) {
          context.strokeStyle = '#dc2626'
          context.lineWidth = 1
          context.strokeRect(-widthPx / 2, -heightPx / 2, widthPx, heightPx)
        }
        context.restore()
      }
      context.restore()
    }

    drawPaperFibre(
      context,
      canvas.width,
      canvas.height,
      paperRandom,
      settings.penPaper,
    )
    const output = applyScanFilter(canvas, scanRandom, settings)
    if (options.onPageRendered) {
      await options.onPageRendered(output, pageIndex, pageContents.length)
    }
    if (collectPages) {
      pages.push(output)
    } else {
      output.width = 0
      output.height = 0
      canvas.width = 0
      canvas.height = 0
    }
  }

  return {
    pages,
    pageCount: pageContents.length,
    missingCharacters: [...missingCharacters],
  }
}
