const POINTS_PER_MM = 72 / 25.4

const page = {
  widthMm: 210,
  heightMm: 297,
  count: 2,
  widthPt: 210 * POINTS_PER_MM,
  heightPt: 297 * POINTS_PER_MM,
}

const grid = {
  columns: 6,
  rows: 8,
  xMm: 15,
  yMm: 28.5,
  cellSizeMm: 30,
  labelStripRatio: 0.12,
  baselineFromBottomRatio: 0.3,
  labelSizePt: 6.5,
  labelColorHex: '#a3a3a8',
  borderColorHex: '#d1d1d6',
  borderThicknessPt: 0.55,
  dividerColorHex: '#d1d1d6',
  dividerThicknessPt: 0.35,
  baselineColorHex: '#9fb8d6',
  baselineThicknessPt: 0.55,
}

type StencilCell = {
  character: string
  label: string
  variant?: number
}

type AlignmentGuideKind =
  | 'xHeight'
  | 'capHeight'
  | 'punctuationBaseline'
  | 'punctuationMidline'

type StencilZoneGeometry = {
  pageNumber: number
  row: number
  column: number
  cellRectPt: ReturnType<typeof rectangleInPdfPoints>
  writingZoneRectPt: ReturnType<typeof rectangleInPdfPoints>
  baselineYPt: number
  alignmentGuide?: {
    kind: AlignmentGuideKind
    yPt: number
    offsetMmAboveBaseline: number
  }
}

export type StencilWritingZone = StencilZoneGeometry & {
  character: string
  label: string
  variant?: number
}

type VariantStencilWritingZone = StencilZoneGeometry & {
  character?: string
  label?: string
  variant?: number
  drawBorder: boolean
}

const cells: StencilCell[] = [
  ...[...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789']
    .map((character) => ({ character, label: character })),
  ...['.', ',', ';', ':', '!', '?', "'", '"', '(', ')', '-', '+', '=', '/', '@', '#',
    '%', '&', '*', '_', '[', ']', '{', '}', '<', '>', '$', '~']
    .map((character) => ({ character, label: character })),
  ...['e', 'a', 't', 'o', 'i', 'n'].map((character) => ({
    character,
    label: `${character} (2)`,
    variant: 2 as const,
  })),
]

const cellsPerPage = grid.columns * grid.rows
const expectedCellCount = page.count * cellsPerPage
const alignmentGuides = {
  positionsMmAboveBaseline: {
    xHeight: 3.5,
    capHeight: 6,
    punctuationBaseline: 0,
    punctuationMidline: 3.5,
  },
  markLengthMm: 8,
  colorHex: '#d5dee7',
  thicknessPt: 0.35,
  dashArrayPt: [0.25, 1.1],
}

if (cells.length !== expectedCellCount) {
  throw new Error(`Expected ${expectedCellCount} stencil cells, received ${cells.length}.`)
}

const labelStripHeightMm = grid.cellSizeMm * grid.labelStripRatio
const labelStripHeightPt = labelStripHeightMm * POINTS_PER_MM
const cellSizePt = grid.cellSizeMm * POINTS_PER_MM

function rectangleInPdfPoints(xMm: number, yTopMm: number, widthMm: number, heightMm: number) {
  return {
    xPt: xMm * POINTS_PER_MM,
    yPt: page.heightPt - yTopMm * POINTS_PER_MM,
    widthPt: widthMm * POINTS_PER_MM,
    heightPt: heightMm * POINTS_PER_MM,
  }
}

function alignmentGuideForCharacter(character: string, baselineYPt: number) {
  const kind: AlignmentGuideKind =
    /^[a-z]$/u.test(character)
      ? 'xHeight'
      : /^[A-Z0-9]$/u.test(character) || character === "'" || character === '"'
        ? 'capHeight'
        : character === '.' || character === ','
          ? 'punctuationBaseline'
          : 'punctuationMidline'
  const offsetMmAboveBaseline =
    alignmentGuides.positionsMmAboveBaseline[kind]

  return {
    kind,
    yPt: baselineYPt + offsetMmAboveBaseline * POINTS_PER_MM,
    offsetMmAboveBaseline,
  }
}

const writingZones: StencilWritingZone[] = Array.from({ length: expectedCellCount }, (_, index) => {
  const pageIndex = Math.floor(index / cellsPerPage)
  const indexOnPage = index % cellsPerPage
  const row = Math.floor(indexOnPage / grid.columns)
  const column = indexOnPage % grid.columns
  const cell = cells[index]
  const xMm = grid.xMm + column * grid.cellSizeMm
  const cellTopMm = grid.yMm + row * grid.cellSizeMm
  const cellRectPt = rectangleInPdfPoints(xMm, cellTopMm, grid.cellSizeMm, grid.cellSizeMm)
  const writingZoneRectPt = rectangleInPdfPoints(
    xMm,
    cellTopMm + labelStripHeightMm,
    grid.cellSizeMm,
    grid.cellSizeMm - labelStripHeightMm,
  )

  if (!cell) {
    throw new Error(`Missing stencil cell at index ${index}.`)
  }

  const cellBottomPt = cellRectPt.yPt - cellRectPt.heightPt
  const baselineYPt =
    cellBottomPt + cellSizePt * grid.baselineFromBottomRatio

  return {
    pageNumber: pageIndex + 1,
    row: row + 1,
    column: column + 1,
    character: cell.character,
    label: cell.label,
    variant: cell.variant,
    cellRectPt,
    writingZoneRectPt,
    baselineYPt,
    alignmentGuide: alignmentGuideForCharacter(
      cell.character,
      baselineYPt,
    ),
  }
})

const markerSizeMm = 10
const markerSizePt = markerSizeMm * POINTS_PER_MM
const markerInsetMm = 9
const markerLocations = [
  { corner: 'top-left', xMm: markerInsetMm, yMm: markerInsetMm, orientationDot: true },
  {
    corner: 'top-right',
    xMm: page.widthMm - markerInsetMm - markerSizeMm,
    yMm: markerInsetMm,
    orientationDot: false,
  },
  {
    corner: 'bottom-left',
    xMm: markerInsetMm,
    yMm: page.heightMm - markerInsetMm - markerSizeMm,
    orientationDot: false,
  },
  {
    corner: 'bottom-right',
    xMm: page.widthMm - markerInsetMm - markerSizeMm,
    yMm: page.heightMm - markerInsetMm - markerSizeMm,
    orientationDot: false,
  },
]

const variantCharacters = [
  'e', 't', 'a', 'o', 'i', 'n', 's', 'r', 'h', 'l',
  'd', 'c', 'u', 'm', 'g', 'y', 'p', 'b', 'w', 'f',
]
const variantCells: StencilCell[] = variantCharacters.flatMap((character) =>
  [3, 4, 5].map((variant) => ({
    character,
    label: `${character} (${variant})`,
    variant,
  })),
)

if (variantCells.length !== 60) {
  throw new Error(`Expected 60 variant cells, received ${variantCells.length}.`)
}

const variantWritingZones: VariantStencilWritingZone[] = writingZones.map(
  (zone, index) => {
    const cell = variantCells[index]
    return {
      ...zone,
      character: cell?.character,
      label: cell?.label,
      variant: cell?.variant,
      drawBorder: Boolean(cell),
      alignmentGuide: cell
        ? alignmentGuideForCharacter(cell.character, zone.baselineYPt)
        : undefined,
    }
  },
)

export const STENCIL_LAYOUT = {
  coordinateSystem: {
    pageAndPreview: { unit: 'mm', origin: 'top-left' },
    rectangles: {
      unit: 'pt',
      origin: 'bottom-left',
      yAnchor: 'rectangle-top',
    },
  },
  page,
  grid: {
    ...grid,
    cellSizePt,
    labelStripHeightPt,
    writingZones,
  },
  alignmentGuides,
  cells,
  variantSheets: {
    cells: variantCells,
    writingZones: variantWritingZones,
  },
  markers: {
    sizeMm: markerSizeMm,
    sizePt: markerSizePt,
    fillColorHex: '#000000',
    positions: markerLocations.map((marker) => {
      const rectPt = rectangleInPdfPoints(
        marker.xMm,
        marker.yMm,
        markerSizeMm,
        markerSizeMm,
      )

      return {
        ...marker,
        rectPt,
        centerPt: {
          xPt: rectPt.xPt + markerSizePt / 2,
          yPt: rectPt.yPt - markerSizePt / 2,
        },
      }
    }),
    orientationDot: {
      sizeMm: 3,
      colorHex: '#ffffff',
    },
  },
  instruction: {
    text: 'Write each character inside its guide. Use the blue baseline and print at 100% scale.',
    xMm: 24,
    yMm: 22,
    sizePt: 6.5,
    colorHex: '#68686f',
  },
} as const

export const SCAN_PAGE_INDICES = [0, 1, 2, 3] as const
export type ScanPageIndex = (typeof SCAN_PAGE_INDICES)[number]

export function getScanSlotLabel(pageIndex: ScanPageIndex) {
  return pageIndex < 2
    ? `Sheet ${pageIndex + 1}`
    : `Variant sheet ${pageIndex - 1}`
}

export function getScanWritingZones(pageIndex: ScanPageIndex): StencilWritingZone[] {
  if (pageIndex < 2) {
    return STENCIL_LAYOUT.grid.writingZones.filter(
      (zone) => zone.pageNumber === pageIndex + 1,
    )
  }

  const pageNumber = pageIndex - 1
  return STENCIL_LAYOUT.variantSheets.writingZones
    .filter(
      (zone): zone is VariantStencilWritingZone & {
        character: string
        label: string
      } =>
        zone.pageNumber === pageNumber &&
        Boolean(zone.character) &&
        Boolean(zone.label),
    )
    .map((zone) => ({
      ...zone,
      character: zone.character,
      label: zone.label,
    }))
}
