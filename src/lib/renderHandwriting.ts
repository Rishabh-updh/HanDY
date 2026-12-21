import { STENCIL_LAYOUT } from '../stencilLayout'
import { type LocalStyleProfile } from './localStyleProfile'
import type { ExtractedGlyph } from './scanStencil'
import { PIXELS_PER_MM } from './stencilCoordinates'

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
  scanFilter: RealismEffect & {
    varyInkColor: boolean
  }
}

export type HandwritingSettings = {
  paper: 'plain' | 'ruled'
  lineSpacingMm: number
  marginsMm: {
    left: number
    right: number
    top: number
    bottom: number
  }
  sideGapMm: number
  wordSpaceScale: number
  smartSpacing: boolean
  autoFit: boolean
  showGlyphBoxes: boolean
  baselineJitterMm: number
  rotationDeg: number
  sizeJitterPct: number
  gapJitterPct: number
  sizeScale: number
  inkColor: string
  localStyleProfile: LocalStyleProfile
  realism: RealismSettings
}

export type HandwritingRender = {
  pages: HTMLCanvasElement[]
  missingCharacters: string[]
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

function validateSettings(settings: HandwritingSettings) {
  const { widthMm, heightMm } = STENCIL_LAYOUT.page
  const { marginsMm, realism } = settings
  const numericValues = [
    settings.lineSpacingMm,
    settings.sideGapMm,
    settings.wordSpaceScale,
    settings.baselineJitterMm,
    settings.rotationDeg,
    settings.sizeJitterPct,
    settings.gapJitterPct,
    settings.sizeScale,
    settings.localStyleProfile.slantDeg,
    settings.localStyleProfile.wordSpacingMultiplier,
    settings.localStyleProfile.baselineDriftRatio,
    settings.localStyleProfile.wordSizeVariationPct,
    settings.localStyleProfile.inkSpreadRatio,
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
  if (
    settings.sideGapMm < 0 ||
    settings.wordSpaceScale <= 0 ||
    settings.baselineJitterMm < 0 ||
    settings.rotationDeg < 0 ||
    settings.sizeJitterPct < 0 ||
    settings.sizeJitterPct >= 100 ||
    settings.gapJitterPct < 0 ||
    settings.gapJitterPct >= 100 ||
    settings.localStyleProfile.slantDeg < 0 ||
    settings.localStyleProfile.slantDeg > 12 ||
    settings.localStyleProfile.wordSpacingMultiplier < 0.5 ||
    settings.localStyleProfile.wordSpacingMultiplier > 2 ||
    settings.localStyleProfile.baselineDriftRatio < 0 ||
    settings.localStyleProfile.baselineDriftRatio > 0.1 ||
    settings.localStyleProfile.wordSizeVariationPct < 0 ||
    settings.localStyleProfile.wordSizeVariationPct > 10 ||
    settings.localStyleProfile.inkSpreadRatio < 0 ||
    settings.localStyleProfile.inkSpreadRatio > 0.04 ||
    settings.localStyleProfile.lowercaseHeightRatio < 0.3 ||
    settings.localStyleProfile.lowercaseHeightRatio > 0.55 ||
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
): Promise<TintedGlyph> {
  const image = new Image()
  const objectUrl = URL.createObjectURL(blob)
  try {
    image.src = objectUrl
    await image.decode()
    const rawWidth = image.naturalWidth
    const rawHeight = image.naturalHeight
    const paddingPx = Math.ceil(dilationPx + blurPx * 2 + 1)
    const canvas = document.createElement('canvas')
    canvas.width = rawWidth + paddingPx * 2
    canvas.height = rawHeight + paddingPx * 2
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not create an ink canvas.')

    context.drawImage(image, paddingPx, paddingPx)
    if (dilationPx > 0) {
      for (let step = 0; step < 8; step += 1) {
        const angle = (step / 8) * Math.PI * 2
        context.drawImage(
          image,
          paddingPx + Math.cos(angle) * dilationPx,
          paddingPx + Math.sin(angle) * dilationPx,
        )
      }
    }

    context.globalCompositeOperation = 'source-in'
    context.fillStyle = color
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.globalCompositeOperation = 'source-over'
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
  const minimumSeparationMm = left.widthMm - right.widthMm * 0.3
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

function makeWordStyle(
  random: () => number,
  wordId: number,
  settings: HandwritingSettings,
): WordStyle {
  const { realism } = settings
  const wordSize = enabledAmount(
    realism.wordSize,
    settings.localStyleProfile.enabled
      ? settings.localStyleProfile.wordSizeVariationPct / 100
      : 0.04,
  )
  const slant = enabledAmount(realism.lineSlant, 0.8)
  const inkDensity = enabledAmount(realism.ink, 0.08)
  const varyInk =
    realism.scanFilter.enabled && realism.scanFilter.varyInkColor
      ? enabledAmount(realism.scanFilter, 0.05)
      : 0

  return {
    id: wordId,
    sizeFactor: 1 + randomSigned(random, wordSize),
    rotationDeg: randomSigned(random, slant),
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
): Promise<HandwritingRender> {
  validateSettings(settings)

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
        /^[aceimnorsuvwxz]$/u.test(glyph.char) &&
        Number.isFinite(glyph.hMm) &&
        glyph.hMm > 0,
    )
    .map((glyph) => glyph.hMm)
    .sort((a, b) => a - b)
  const typicalGlyphHeightMm =
    lowercaseHeights[Math.floor(lowercaseHeights.length / 2)] ?? 4.5
  const sampleBandEnvelopeMm = (() => {
    let topMm = 0
    let bottomMm = 0
    for (const variants of glyphsByCharacter.values()) {
      const glyph = variants[0]
      topMm = Math.min(topMm, glyph.offsetBelowBaselineMm - glyph.hMm)
      bottomMm = Math.max(bottomMm, glyph.offsetBelowBaselineMm)
    }
    return bottomMm - topMm
  })()
  const requestedXHeightMm =
    settings.lineSpacingMm * settings.localStyleProfile.lowercaseHeightRatio
  const xHeightScale =
    settings.localStyleProfile.enabled && typicalGlyphHeightMm > 0
      ? requestedXHeightMm / typicalGlyphHeightMm
      : 1
  // Keep some vertical breathing room for neighboring lines, including tails.
  const envelopeScale =
    settings.localStyleProfile.enabled && sampleBandEnvelopeMm > 0
      ? (settings.lineSpacingMm * 0.9) / sampleBandEnvelopeMm
      : 1
  const profileSizeScale = Math.min(xHeightScale, envelopeScale)
  const effectiveSizeScale = settings.sizeScale * profileSizeScale

  const missingCharacters = new Set<string>()
  const variantHistory = new Map<string, number[]>()
  const spaceGlyph = glyphsByCharacter.get('n')?.[0]
  const spaceWidthMm =
    (spaceGlyph?.wMm ?? 4) *
    settings.wordSpaceScale *
    effectiveSizeScale *
    (settings.localStyleProfile.enabled
      ? settings.localStyleProfile.wordSpacingMultiplier
      : 1)
  const maxLineWidthMm =
    STENCIL_LAYOUT.page.widthMm - settings.marginsMm.left - settings.marginsMm.right

  function makeLine() {
    const startOffsetMm = enabledAmount(
      settings.realism.layoutIrregularity,
      randomSigned(random, 1),
    )
    return emptyLine(startOffsetMm)
  }

  function makeGlyphInstance(
    character: string,
    word: WordStyle,
  ): GlyphInstance | undefined {
    const variants = glyphsByCharacter.get(character)
    if (!variants || variants.length === 0) {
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
        (glyph) => !recent.includes(glyph.variant ?? 1),
      )
      if (notRecentlyUsed.length > 0) {
        candidates = notRecentlyUsed
      } else {
        const notAdjacent = variants.filter(
          (glyph) => (glyph.variant ?? 1) !== recent[recent.length - 1],
        )
        if (notAdjacent.length > 0) candidates = notAdjacent
      }
    }
    const chosen = candidates[Math.floor(random() * candidates.length)]
    if (!chosen) return undefined

    if (settings.realism.variantChoice.enabled) {
      const recent = variantHistory.get(character) ?? []
      variantHistory.set(character, [...recent, chosen.variant ?? 1].slice(-4))
    }

    const wordGlyphSize = enabledAmount(settings.realism.wordSize, 0.015)
    const sizeFactor =
      effectiveSizeScale *
      word.sizeFactor *
      (1 + randomSigned(random, wordGlyphSize)) *
      (1 + randomSigned(random, settings.sizeJitterPct / 100))
    return {
      glyph: chosen,
      wordId: word.id,
      wordRotationDeg: word.rotationDeg,
      wordInkDensity: word.inkDensity,
      wordInkColor: word.inkColor,
      widthMm: chosen.wMm * sizeFactor,
      heightMm: chosen.hMm * sizeFactor,
      leftPadMm: chosen.leftPadMm * sizeFactor,
      offsetBelowBaselineMm: chosen.offsetBelowBaselineMm * sizeFactor,
      sizeFactor,
      gapMm:
        settings.sideGapMm *
        (1 + randomSigned(random, settings.gapJitterPct / 100)),
      rotationDeg: randomSigned(random, settings.rotationDeg),
    }
  }

  function measureSpaces(count: number) {
    const spaceVariation = enabledAmount(
      settings.realism.layoutIrregularity,
      0.15,
    )
    let width = 0
    for (let index = 0; index < count; index += 1) {
      width += spaceWidthMm * (1 + randomSigned(random, spaceVariation))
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

        const word = makeWordStyle(random, nextWordId++, settings)
        const wordInstances: GlyphInstance[] = []
        for (const character of Array.from(part)) {
          const instance = makeGlyphInstance(character, word)
          if (instance) wordInstances.push(instance)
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

  for (const pageContent of pageContents) {
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(STENCIL_LAYOUT.page.widthMm * PIXELS_PER_MM)
    canvas.height = Math.round(STENCIL_LAYOUT.page.heightMm * PIXELS_PER_MM)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not create an A4 preview canvas.')
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)

    if (settings.paper === 'ruled') {
      context.strokeStyle = '#d7e5f4'
      context.lineWidth = 1
      for (
        let lineY = settings.marginsMm.top;
        lineY <= STENCIL_LAYOUT.page.heightMm - settings.marginsMm.bottom;
        lineY += settings.lineSpacingMm
      ) {
        const pixelY = lineY * PIXELS_PER_MM
        context.beginPath()
        context.moveTo(settings.marginsMm.left * PIXELS_PER_MM, pixelY)
        context.lineTo(
          (STENCIL_LAYOUT.page.widthMm - settings.marginsMm.right) *
            PIXELS_PER_MM,
          pixelY,
        )
        context.stroke()
      }
    }

    const pageLineCount = pageContent.filter((item) => item.kind === 'line').length
    const fatigueStrength = enabledAmount(settings.realism.fatigue, 1)
    const fatigueSlantDirection = random() < 0.5 ? -1 : 1
    let lineIndex = 0
    for (const item of pageContent) {
      if (item.kind === 'image') {
        context.drawImage(
          item.bitmap,
          item.xMm * PIXELS_PER_MM,
          item.topMm * PIXELS_PER_MM,
          item.widthMm * PIXELS_PER_MM,
          item.heightMm * PIXELS_PER_MM,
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
          random,
          enabledAmount(settings.realism.lineSlant, 0.4),
        ) +
        fatigueSlantDirection *
          pageProgress *
          2 *
          fatigueStrength
      const driftWaves = createDriftWaves(
        random,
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
        (settings.marginsMm.left + line.startOffsetMm) * PIXELS_PER_MM,
        baselineY * PIXELS_PER_MM,
      )
      context.rotate((lineRotation * Math.PI) / 180)

      for (const { instance, xMm, wordStartMm } of line.placements) {
        const inkEffect = settings.realism.ink
        const dilationPx =
          enabledAmount(
            inkEffect,
            settings.localStyleProfile.enabled
              ? instance.heightMm * settings.localStyleProfile.inkSpreadRatio
              : 0.15,
          ) * PIXELS_PER_MM
        const blurPx = enabledAmount(inkEffect, 0.3)
        const cacheKey = `${instance.wordInkColor}:${dilationPx}:${blurPx}:${instance.wordInkDensity}`
        const glyphCache = tintedGlyphs.get(instance.glyph.blob) ?? new Map()
        tintedGlyphs.set(instance.glyph.blob, glyphCache)
        let tintedPromise = glyphCache.get(cacheKey)
        if (!tintedPromise) {
          tintedPromise = createTintedGlyph(
            instance.glyph.blob,
            instance.wordInkColor,
            dilationPx,
            blurPx,
            instance.wordInkDensity,
          )
          glyphCache.set(cacheKey, tintedPromise)
        }
        const tintedGlyph = await tintedPromise

        const widthMm = instance.widthMm * fatigueScale
        const heightMm = instance.heightMm * fatigueScale
        const widthPx = widthMm * PIXELS_PER_MM
        const heightPx = heightMm * PIXELS_PER_MM
        const sizeFactor = widthPx / tintedGlyph.rawWidth
        const paddingPx = tintedGlyph.paddingPx * sizeFactor
        const baselineOffsetMm =
          instance.offsetBelowBaselineMm * fatigueScale +
          driftAt(driftWaves, xMm) +
          randomSigned(random, settings.baselineJitterMm)
        const topMm = baselineOffsetMm - heightMm
        const localCenterX =
          (xMm - wordStartMm + widthMm / 2) * PIXELS_PER_MM
        const localCenterY =
          (topMm + heightMm / 2) * PIXELS_PER_MM

        context.save()
        context.translate(wordStartMm * PIXELS_PER_MM, 0)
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
        context.drawImage(
          tintedGlyph.canvas,
          -widthPx / 2 - paddingPx,
          -heightPx / 2 - paddingPx,
          widthPx + paddingPx * 2,
          heightPx + paddingPx * 2,
        )
        context.filter = 'none'
        if (settings.showGlyphBoxes) {
          context.strokeStyle = '#dc2626'
          context.lineWidth = 1
          context.strokeRect(-widthPx / 2, -heightPx / 2, widthPx, heightPx)
        }
        context.restore()
      }
      context.restore()
    }

    pages.push(applyScanFilter(canvas, random, settings))
  }

  return {
    pages,
    missingCharacters: [...missingCharacters],
  }
}
