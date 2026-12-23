import type { ExtractedGlyph } from './scanStencil'

export type MetricSpread = {
  medianMm: number
  lowerQuartileMm: number
  upperQuartileMm: number
  iqrMm: number
  count: number
}

export type GlyphMetrics = {
  xHeight: MetricSpread
  ascenderHeight: MetricSpread
  capitalHeight: MetricSpread
  descenderDepth: MetricSpread
  averageStrokeWidthMm: number | null
  strokeWidthByGlyphId: Map<string, number>
  xHeightVariationPct: number | null
  maximumTopAboveBaselineMm: number
  maximumDescenderDepthMm: number
  fullEnvelopeHeightMm: number
}

const X_HEIGHT_CHARACTERS = new Set('acemnorsuvwxz')
const ASCENDER_CHARACTERS = /^[bdfhklt]$/u

function quantile(values: number[], fraction: number) {
  const position = (values.length - 1) * fraction
  const lowerIndex = Math.floor(position)
  const upperIndex = Math.ceil(position)
  const lower = values[lowerIndex] ?? 0
  const upper = values[upperIndex] ?? lower
  return lower + (upper - lower) * (position - lowerIndex)
}

function summarize(values: number[]): MetricSpread {
  const ordered = values
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((left, right) => left - right)
  const medianMm = quantile(ordered, 0.5)
  const lowerQuartileMm = quantile(ordered, 0.25)
  const upperQuartileMm = quantile(ordered, 0.75)
  return {
    medianMm,
    lowerQuartileMm,
    upperQuartileMm,
    iqrMm: upperQuartileMm - lowerQuartileMm,
    count: ordered.length,
  }
}

async function measureStrokeWidthMm(glyph: ExtractedGlyph) {
  const bitmap = await createImageBitmap(glyph.blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context || bitmap.width === 0 || bitmap.height === 0) return null

    context.drawImage(bitmap, 0, 0)
    const { data, width, height } = context.getImageData(
      0,
      0,
      bitmap.width,
      bitmap.height,
    )
    const pixelWidthMm = glyph.wMm / width
    const pixelHeightMm = glyph.hMm / height
    let inkAreaMm2 = 0
    let edgePerimeterMm = 0

    function isInk(x: number, y: number) {
      if (x < 0 || x >= width || y < 0 || y >= height) return false
      return (data[(y * width + x) * 4 + 3] ?? 0) >= 128
    }

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const alpha = data[(y * width + x) * 4 + 3] ?? 0
        if (alpha === 0) continue

        inkAreaMm2 += (alpha / 255) * pixelWidthMm * pixelHeightMm
        if (!isInk(x, y)) continue
        if (!isInk(x - 1, y)) edgePerimeterMm += pixelHeightMm
        if (!isInk(x + 1, y)) edgePerimeterMm += pixelHeightMm
        if (!isInk(x, y - 1)) edgePerimeterMm += pixelWidthMm
        if (!isInk(x, y + 1)) edgePerimeterMm += pixelWidthMm
      }
    }

    if (inkAreaMm2 <= 0 || edgePerimeterMm <= 0) return null
    return (2 * inkAreaMm2) / edgePerimeterMm
  } finally {
    bitmap.close()
  }
}

export async function measureGlyphMetrics(
  glyphs: ExtractedGlyph[],
): Promise<GlyphMetrics> {
  const usableGlyphs = glyphs.filter(
    (glyph) =>
      !glyph.missing &&
      glyph.wMm > 0 &&
      glyph.hMm > 0 &&
      Number.isFinite(glyph.wMm) &&
      Number.isFinite(glyph.hMm) &&
      Number.isFinite(glyph.offsetBelowBaselineMm),
  )

  const xHeights: number[] = []
  const ascenderHeights: number[] = []
  const capitalHeights: number[] = []
  const descenderDepths: number[] = []
  const strokeWidths: number[] = []
  const strokeWidthByGlyphId = new Map<string, number>()
  let maximumTopAboveBaselineMm = 0
  let maximumDescenderDepthMm = 0

  for (const glyph of usableGlyphs) {
    const topAboveBaselineMm = Math.max(
      0,
      glyph.hMm - glyph.offsetBelowBaselineMm,
    )
    const descenderDepthMm = Math.max(0, glyph.offsetBelowBaselineMm)
    maximumTopAboveBaselineMm = Math.max(
      maximumTopAboveBaselineMm,
      topAboveBaselineMm,
    )
    maximumDescenderDepthMm = Math.max(
      maximumDescenderDepthMm,
      descenderDepthMm,
    )

    if (X_HEIGHT_CHARACTERS.has(glyph.char)) xHeights.push(glyph.hMm)
    if (ASCENDER_CHARACTERS.test(glyph.char)) {
      ascenderHeights.push(topAboveBaselineMm)
    }
    if (/^[A-Z]$/u.test(glyph.char)) capitalHeights.push(topAboveBaselineMm)
    if (/^[gjpqy]$/u.test(glyph.char)) {
      descenderDepths.push(descenderDepthMm)
    }

    const strokeWidth = await measureStrokeWidthMm(glyph)
    if (strokeWidth !== null && Number.isFinite(strokeWidth)) {
      strokeWidths.push(strokeWidth)
      strokeWidthByGlyphId.set(glyph.id, strokeWidth)
    }
  }

  const xHeight = summarize(xHeights)
  const xHeightVariationPct =
    xHeight.medianMm > 0 ? (xHeight.iqrMm / xHeight.medianMm) * 100 : null
  const fullEnvelopeHeightMm =
    maximumTopAboveBaselineMm + maximumDescenderDepthMm

  return {
    xHeight,
    ascenderHeight: summarize(ascenderHeights),
    capitalHeight: summarize(capitalHeights),
    descenderDepth: summarize(descenderDepths),
    averageStrokeWidthMm:
      strokeWidths.length > 0
        ? strokeWidths.reduce((sum, width) => sum + width, 0) /
          strokeWidths.length
        : null,
    strokeWidthByGlyphId,
    xHeightVariationPct,
    maximumTopAboveBaselineMm,
    maximumDescenderDepthMm,
    fullEnvelopeHeightMm,
  }
}
