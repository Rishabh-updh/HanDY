import { SCAN_PAGE_INDICES } from '../stencilLayout'
import type { ExtractedGlyph, PageIndex } from './scanStencil'

type DatasetSample = {
  id?: unknown
  character?: unknown
  label?: unknown
  variant?: unknown
  pageIndex?: unknown
  source?: unknown
  sourcePage?: unknown
  sourceLine?: unknown
  indexInLine?: unknown
  positionInWord?: unknown
  leftNeighborLabel?: unknown
  rightNeighborLabel?: unknown
  row?: unknown
  column?: unknown
  widthMm?: unknown
  heightMm?: unknown
  baselineOffsetMm?: unknown
  leftPadMm?: unknown
  inkAreaPx?: unknown
  missing?: unknown
  touchesEdge?: unknown
  mimeType?: unknown
  imageDataUrl?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function finiteNumber(value: unknown, fallback?: number) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return fallback
}

function decodeImageData(dataUrl: unknown, mimeType: unknown) {
  if (typeof dataUrl !== 'string') {
    throw new Error('A glyph image is missing from the library backup.')
  }
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([a-z\d+/=\s]+)$/iu.exec(
    dataUrl,
  )
  if (!match) {
    throw new Error('A glyph image in the backup has an unsupported format.')
  }
  const binary = atob((match[2] ?? '').replace(/\s/gu, ''))
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
  const type =
    typeof mimeType === 'string' && mimeType === match[1]
      ? mimeType
      : (match[1] ?? 'image/png')
  return new Blob([bytes], { type })
}

function variantKey(glyph: Pick<ExtractedGlyph, 'char' | 'variant'>) {
  return `${glyph.char}\u0000${glyph.variant ?? 1}`
}

export async function createGlyphLibraryBackup(glyphs: ExtractedGlyph[]) {
  const samples = await Promise.all(
    glyphs.map(async (glyph) => ({
      id: glyph.id,
      character: glyph.char,
      label: glyph.label,
      variant: glyph.variant ?? 1,
      pageIndex: glyph.pageIndex,
      source: glyph.source ?? 'stencil',
      sourcePage: glyph.sourcePage,
      sourceLine: glyph.sourceLine,
      indexInLine: glyph.indexInLine,
      positionInWord: glyph.positionInWord,
      leftNeighborLabel: glyph.leftNeighborLabel,
      rightNeighborLabel: glyph.rightNeighborLabel,
      row: glyph.row,
      column: glyph.column,
      widthMm: glyph.wMm,
      heightMm: glyph.hMm,
      baselineOffsetMm: glyph.offsetBelowBaselineMm,
      leftPadMm: glyph.leftPadMm,
      inkAreaPx: glyph.inkAreaPx,
      missing: glyph.missing,
      touchesEdge: glyph.touchesEdge,
      mimeType: glyph.blob.type || 'image/png',
      imageDataUrl: await blobAsDataUrl(glyph.blob),
    })),
  )
  return {
    schemaVersion: 3,
    exportedAt: new Date().toISOString(),
    source: 'HanDY local glyph library',
    sampleCount: samples.length,
    samples,
  }
}

function blobAsDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('Could not encode a saved glyph image.'))
    reader.onerror = () =>
      reject(reader.error ?? new Error('Could not read a saved glyph image.'))
    reader.readAsDataURL(blob)
  })
}

export async function parseGlyphLibraryBackup(file: File) {
  let backup: unknown
  try {
    backup = JSON.parse(await file.text())
  } catch {
    throw new Error('This file is not valid library backup JSON.')
  }
  if (
    !isRecord(backup) ||
    (backup.schemaVersion !== 1 &&
      backup.schemaVersion !== 2 &&
      backup.schemaVersion !== 3) ||
    !Array.isArray(backup.samples)
  ) {
    throw new Error('This file is not a supported HanDY glyph library backup.')
  }

  const glyphs = backup.samples.map((rawSample, index): ExtractedGlyph => {
    if (!isRecord(rawSample)) {
      throw new Error(`Glyph sample ${index + 1} is not valid.`)
    }
    const sample = rawSample as DatasetSample
    const char = sample.character
    const label = sample.label
    const variant = finiteNumber(sample.variant, 1)
    const rawPageIndex = sample.pageIndex
    const pageIndex =
      rawPageIndex === 'notes' ? 'notes' : finiteNumber(rawPageIndex)
    const source = sample.source === 'notes' ? 'notes' : 'stencil'
    const widthMm = finiteNumber(sample.widthMm)
    const heightMm = finiteNumber(sample.heightMm)
    const offsetBelowBaselineMm = finiteNumber(sample.baselineOffsetMm)
    if (
      typeof char !== 'string' ||
      char.length === 0 ||
      typeof label !== 'string' ||
      (sample.source !== undefined &&
        sample.source !== 'stencil' &&
        sample.source !== 'notes') ||
      variant === undefined ||
      variant < 1 ||
      !Number.isInteger(variant) ||
      pageIndex === undefined ||
      (pageIndex !== 'notes' &&
        !SCAN_PAGE_INDICES.includes(pageIndex as PageIndex)) ||
      (source === 'notes' && pageIndex !== 'notes') ||
      (source === 'stencil' && pageIndex === 'notes') ||
      widthMm === undefined ||
      widthMm < 0 ||
      heightMm === undefined ||
      heightMm < 0 ||
      offsetBelowBaselineMm === undefined
    ) {
      throw new Error(`Glyph sample ${index + 1} has invalid metadata.`)
    }

    const row = finiteNumber(sample.row, 0)
    const column = finiteNumber(sample.column, 0)
    const leftPadMm = finiteNumber(sample.leftPadMm, 0)
    const inkAreaPx = finiteNumber(sample.inkAreaPx, 0)
    const sourcePage = finiteNumber(sample.sourcePage)
    const sourceLine = finiteNumber(sample.sourceLine)
    const indexInLine = finiteNumber(sample.indexInLine)
    const positionInWord =
      sample.positionInWord === 'start' ||
      sample.positionInWord === 'middle' ||
      sample.positionInWord === 'end'
        ? sample.positionInWord
        : undefined
    if (
      row === undefined ||
      column === undefined ||
      leftPadMm === undefined ||
      inkAreaPx === undefined
    ) {
      throw new Error(`Glyph sample ${index + 1} has invalid dimensions.`)
    }
    if (
      source === 'notes' &&
      (sourcePage === undefined ||
        sourcePage < 1 ||
        !Number.isInteger(sourcePage) ||
        sourceLine === undefined ||
        sourceLine < 1 ||
        !Number.isInteger(sourceLine) ||
        indexInLine === undefined ||
        indexInLine < 1 ||
        !Number.isInteger(indexInLine) ||
        positionInWord === undefined)
    ) {
      throw new Error(`Glyph sample ${index + 1} has invalid notes provenance.`)
    }

    return {
      id:
        typeof sample.id === 'string'
          ? sample.id
          : `import:${crypto.randomUUID()}`,
      pageIndex: pageIndex === 'notes' ? 'notes' : (pageIndex as PageIndex),
      row,
      column,
      char,
      label,
      variant,
      source,
      ...(source === 'notes'
        ? {
            sourcePage,
            sourceLine,
            indexInLine,
            positionInWord,
            ...(typeof sample.leftNeighborLabel === 'string'
              ? { leftNeighborLabel: sample.leftNeighborLabel }
              : {}),
            ...(typeof sample.rightNeighborLabel === 'string'
              ? { rightNeighborLabel: sample.rightNeighborLabel }
              : {}),
          }
        : {}),
      blob: decodeImageData(sample.imageDataUrl, sample.mimeType),
      wMm: widthMm,
      hMm: heightMm,
      offsetBelowBaselineMm,
      leftPadMm,
      inkAreaPx,
      missing: sample.missing === true,
      touchesEdge: sample.touchesEdge === true,
    }
  })

  const identities = new Set<string>()
  for (const glyph of glyphs) {
    const identity = variantKey(glyph)
    if (identities.has(identity)) {
      throw new Error(
        `The backup contains multiple entries for ${glyph.label} variant ${glyph.variant ?? 1}.`,
      )
    }
    identities.add(identity)
  }

  return glyphs
}

export function getGlyphVariantKey(
  glyph: Pick<ExtractedGlyph, 'char' | 'variant'>,
) {
  return variantKey(glyph)
}
