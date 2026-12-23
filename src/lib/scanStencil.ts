import {
  getScanSlotLabel,
  getScanWritingZones,
  STENCIL_LAYOUT,
  type ScanPageIndex,
  type StencilWritingZone,
} from '../stencilLayout'
import {
  PIXELS_PER_MM,
  pdfRectToPixels,
  WARPED_PAGE_HEIGHT,
  WARPED_PAGE_WIDTH,
} from './stencilCoordinates'
import { loadOpenCv, type OpenCv } from './openCvRuntime'

export type PageIndex = ScanPageIndex

export type PixelPoint = {
  x: number
  y: number
}

export type PreparedPage = {
  pageIndex: PageIndex
  warpedGray: Uint8Array
  previewBlob: Blob
  detectedMarkers: PixelPoint[]
}

export type ExtractedGlyph = {
  id: string
  pageIndex: PageIndex | 'notes'
  row: number
  column: number
  char: string
  label: string
  variant?: number
  source?: 'stencil' | 'notes'
  sourcePage?: number
  sourceLine?: number
  indexInLine?: number
  positionInWord?: 'start' | 'middle' | 'end'
  leftNeighborLabel?: string
  rightNeighborLabel?: string
  blob: Blob
  wMm: number
  hMm: number
  offsetBelowBaselineMm: number
  leftPadMm: number
  inkAreaPx: number
  missing: boolean
  touchesEdge: boolean
}

type MarkerCandidate = {
  center: PixelPoint
  area: number
  hasOrientationDot: boolean
  quadrant: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
}

const CORNER_ORDER = ['top-left', 'top-right', 'bottom-right', 'bottom-left'] as const
const QUADRANTS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const

function oddKernelSize(value: number, maximum: number) {
  const bounded = Math.min(maximum, Math.max(3, Math.round(value)))
  return bounded % 2 === 0 ? bounded + 1 : bounded
}

function normalizeBackground(cv: OpenCv, gray: InstanceType<OpenCv['Mat']>) {
  const closed = new cv.Mat()
  const background = new cv.Mat()
  const normalized = new cv.Mat()
  const shortestSide = Math.min(gray.cols, gray.rows)
  const closeSize = oddKernelSize(shortestSide * 0.025, 151)
  const blurSize = oddKernelSize(shortestSide * 0.08, 301)
  const kernel = cv.getStructuringElement(
    cv.MORPH_ELLIPSE,
    new cv.Size(closeSize, closeSize),
  )

  try {
    cv.morphologyEx(gray, closed, cv.MORPH_CLOSE, kernel)
    cv.GaussianBlur(closed, background, new cv.Size(blurSize, blurSize), 0)
    cv.divide(gray, background, normalized, 255, cv.CV_8U)
    return normalized
  } catch (error) {
    normalized.delete()
    throw error
  } finally {
    closed.delete()
    background.delete()
    kernel.delete()
  }
}

function quadrantFor(point: PixelPoint, width: number, height: number) {
  const horizontal = point.x < width / 2 ? 'left' : 'right'
  const vertical = point.y < height / 2 ? 'top' : 'bottom'
  return `${vertical}-${horizontal}` as MarkerCandidate['quadrant']
}

function expectedMarkerAreas(imageWidth: number, imageHeight: number) {
  const { widthMm, heightMm } = STENCIL_LAYOUT.page
  const markerSizeMm = STENCIL_LAYOUT.markers.sizeMm
  const portraitScale = Math.min(imageWidth / widthMm, imageHeight / heightMm)
  const landscapeScale = Math.min(imageWidth / heightMm, imageHeight / widthMm)
  return [portraitScale, landscapeScale].map((scale) =>
    (scale * markerSizeMm) ** 2,
  )
}

function detectCornerMarkers(cv: OpenCv, normalized: InstanceType<OpenCv['Mat']>) {
  const threshold = new cv.Mat()
  const contours = new cv.MatVector()
  const hierarchy = new cv.Mat()
  const candidates: MarkerCandidate[] = []

  try {
    cv.threshold(
      normalized,
      threshold,
      0,
      255,
      cv.THRESH_BINARY_INV | cv.THRESH_OTSU,
    )
    cv.findContours(
      threshold,
      contours,
      hierarchy,
      cv.RETR_CCOMP,
      cv.CHAIN_APPROX_SIMPLE,
    )

    const hierarchyData = hierarchy.data32S
    const expectedAreas = expectedMarkerAreas(normalized.cols, normalized.rows)

    for (let index = 0; index < contours.size(); index += 1) {
      const contour = contours.get(index)
      const hull = new cv.Mat()

      try {
        if (hierarchyData[index * 4 + 3] !== -1) continue

        const area = Math.abs(cv.contourArea(contour))
        const bounds = cv.boundingRect(contour)
        const aspectRatio = bounds.width / bounds.height
        if (aspectRatio < 0.8 || aspectRatio > 1.25 || bounds.width < 5) continue

        const expectedAreaMatch = expectedAreas.some((expectedArea) => {
          const ratio = area / expectedArea
          return ratio >= 0.04 && ratio <= 2.25
        })
        if (!expectedAreaMatch) continue

        cv.convexHull(contour, hull)
        const hullArea = Math.abs(cv.contourArea(hull))
        if (hullArea === 0 || area / hullArea <= 0.9) continue

        const boundsRect = new cv.Rect(
          bounds.x,
          bounds.y,
          bounds.width,
          bounds.height,
        )
        const filledContour = threshold.roi(boundsRect)
        let fillRatio: number
        try {
          fillRatio =
            cv.countNonZero(filledContour) / (bounds.width * bounds.height)
        } finally {
          filledContour.delete()
        }
        if (fillRatio <= 0.75) continue

        const center = {
          x: bounds.x + bounds.width / 2,
          y: bounds.y + bounds.height / 2,
        }
        const parentIndex = index * 4
        candidates.push({
          center,
          area,
          hasOrientationDot: hierarchyData[parentIndex + 2] !== -1,
          quadrant: quadrantFor(center, normalized.cols, normalized.rows),
        })
      } finally {
        contour.delete()
        hull.delete()
      }
    }

    const selected = new Map<MarkerCandidate['quadrant'], MarkerCandidate>()
    for (const quadrant of QUADRANTS) {
      const inQuadrant = candidates.filter(
        (candidate) => candidate.quadrant === quadrant,
      )
      if (inQuadrant.length === 0) {
        throw new Error(`Could not find a corner marker in the ${quadrant} image quadrant.`)
      }

      const best = inQuadrant.reduce((currentBest, candidate) => {
        const score = Math.min(
          ...expectedAreas.map((expectedArea) =>
            Math.abs(Math.log(candidate.area / expectedArea)),
          ),
        )
        const bestScore = Math.min(
          ...expectedAreas.map((expectedArea) =>
            Math.abs(Math.log(currentBest.area / expectedArea)),
          ),
        )
        return score < bestScore ? candidate : currentBest
      })
      selected.set(quadrant, best)
    }

    const markers = [...selected.values()]
    const orientationMarkers = markers.filter(
      (candidate) => candidate.hasOrientationDot,
    )
    if (orientationMarkers.length !== 1) {
      throw new Error(
        orientationMarkers.length === 0
          ? 'Could not find the top-left orientation marker with its white centre dot.'
          : 'Found more than one orientation marker with a white centre dot.',
      )
    }

    const topLeft = orientationMarkers[0]
    if (!topLeft) {
      throw new Error('Could not identify the top-left orientation marker.')
    }

    const otherMarkers = markers
      .filter((marker) => marker !== topLeft)
      .map((marker) => ({
        marker,
        distance: Math.hypot(
          marker.center.x - topLeft.center.x,
          marker.center.y - topLeft.center.y,
        ),
      }))
      .sort((a, b) => a.distance - b.distance)

    const topRight = otherMarkers[0]?.marker
    const bottomLeft = otherMarkers[1]?.marker
    const bottomRight = otherMarkers[2]?.marker
    if (!topRight || !bottomLeft || !bottomRight) {
      throw new Error('Could not order all four page corner markers.')
    }

    return CORNER_ORDER.map((corner) => {
      if (corner === 'top-left') return topLeft.center
      if (corner === 'top-right') return topRight.center
      if (corner === 'bottom-right') return bottomRight.center
      return bottomLeft.center
    })
  } finally {
    threshold.delete()
    contours.delete()
    hierarchy.delete()
  }
}

function toPngBlob(rgba: Uint8ClampedArray, width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not create a canvas for PNG encoding.')
  const imageData = context.createImageData(width, height)
  imageData.data.set(rgba)
  context.putImageData(imageData, 0, 0)

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('Could not encode the extracted glyph as PNG.'))
    }, 'image/png')
  })
}

function grayPageToPng(gray: Uint8Array, width: number, height: number) {
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let pixel = 0; pixel < gray.length; pixel += 1) {
    const offset = pixel * 4
    const value = gray[pixel] ?? 255
    rgba[offset] = value
    rgba[offset + 1] = value
    rgba[offset + 2] = value
    rgba[offset + 3] = 255
  }
  return toPngBlob(rgba, width, height)
}

export async function preparePage(
  image: HTMLImageElement,
  pageIndex: PageIndex,
): Promise<PreparedPage> {
  const cv = await loadOpenCv()
  const source = cv.imread(image)
  const gray = new cv.Mat()
  let normalized: InstanceType<OpenCv['Mat']> | undefined
  let sourcePoints: InstanceType<OpenCv['Mat']> | undefined
  let targetPoints: InstanceType<OpenCv['Mat']> | undefined
  let transform: InstanceType<OpenCv['Mat']> | undefined
  let warped = new cv.Mat()

  try {
    cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY)
    normalized = normalizeBackground(cv, gray)
    const sourceMarkers = detectCornerMarkers(cv, normalized)
    const targetMarkers = CORNER_ORDER.map((corner) => {
      const marker = STENCIL_LAYOUT.markers.positions.find(
        (candidate) => candidate.corner === corner,
      )
      if (!marker) throw new Error(`Missing configured ${corner} marker.`)
      const point = pdfRectToPixels({
        xPt: marker.centerPt.xPt,
        yPt: marker.centerPt.yPt,
        widthPt: 0,
        heightPt: 0,
      })
      return { x: point.x, y: point.y }
    })

    sourcePoints = cv.matFromArray(
      4,
      1,
      cv.CV_32FC2,
      sourceMarkers.flatMap((point) => [point.x, point.y]),
    )
    targetPoints = cv.matFromArray(
      4,
      1,
      cv.CV_32FC2,
      targetMarkers.flatMap((point) => [point.x, point.y]),
    )
    transform = cv.getPerspectiveTransform(sourcePoints, targetPoints)

    cv.warpPerspective(
      normalized,
      warped,
      transform,
      new cv.Size(WARPED_PAGE_WIDTH, WARPED_PAGE_HEIGHT),
      cv.INTER_LINEAR,
      cv.BORDER_CONSTANT,
      new cv.Scalar(255),
    )

    const warpedGray = warped.data.slice()
    const previewBlob = await grayPageToPng(
      warpedGray,
      WARPED_PAGE_WIDTH,
      WARPED_PAGE_HEIGHT,
    )

    return {
      pageIndex,
      warpedGray,
      previewBlob,
      detectedMarkers: targetMarkers,
    }
  } finally {
    source.delete()
    gray.delete()
    normalized?.delete()
    sourcePoints?.delete()
    targetPoints?.delete()
    transform?.delete()
    warped.delete()
  }
}

function emptyPngBlob() {
  return toPngBlob(new Uint8ClampedArray(4), 1, 1)
}

function touchesBorder(mask: InstanceType<OpenCv['Mat']>) {
  const data = mask.data
  const width = mask.cols
  const height = mask.rows
  for (let x = 0; x < width; x += 1) {
    if (data[x] || data[(height - 1) * width + x]) return true
  }
  for (let y = 0; y < height; y += 1) {
    if (data[y * width] || data[y * width + width - 1]) return true
  }
  return false
}

async function extractOneGlyph(
  cv: OpenCv,
  grayPage: InstanceType<OpenCv['Mat']>,
  inkMask: InstanceType<OpenCv['Mat']>,
  pageIndex: PageIndex,
  zone: StencilWritingZone,
): Promise<ExtractedGlyph> {
  const rect = pdfRectToPixels(zone.writingZoneRectPt)
  const roi = new cv.Rect(rect.x, rect.y, rect.width, rect.height)
  const grayView = grayPage.roi(roi)
  const maskView = inkMask.roi(roi)
  const grayCrop = new cv.Mat()
  const maskCrop = new cv.Mat()
  const labels = new cv.Mat()
  const stats = new cv.Mat()
  const centroids = new cv.Mat()

  try {
    grayView.copyTo(grayCrop)
    maskView.copyTo(maskCrop)
    const touchesEdge = touchesBorder(maskCrop)
    const componentCount = cv.connectedComponentsWithStats(
      maskCrop,
      labels,
      stats,
      centroids,
      8,
      cv.CV_32S,
    )

    let minX = rect.width
    let minY = rect.height
    let maxX = -1
    let maxY = -1
    let inkAreaPx = 0

    for (let component = 1; component < componentCount; component += 1) {
      const statOffset = component * stats.cols
      const area = stats.data32S[statOffset + cv.CC_STAT_AREA] ?? 0
      if (area < 6) continue

      const left = stats.data32S[statOffset + cv.CC_STAT_LEFT] ?? 0
      const top = stats.data32S[statOffset + cv.CC_STAT_TOP] ?? 0
      const width = stats.data32S[statOffset + cv.CC_STAT_WIDTH] ?? 0
      const height = stats.data32S[statOffset + cv.CC_STAT_HEIGHT] ?? 0
      minX = Math.min(minX, left)
      minY = Math.min(minY, top)
      maxX = Math.max(maxX, left + width)
      maxY = Math.max(maxY, top + height)
      inkAreaPx += area
    }

    const missing = inkAreaPx < 6
    if (missing) {
      return {
        id: `${pageIndex}:${zone.row}:${zone.column}`,
        pageIndex,
        row: zone.row,
        column: zone.column,
        char: zone.character,
        label: zone.label,
        variant: zone.variant,
        blob: await emptyPngBlob(),
        wMm: 0,
        hMm: 0,
        offsetBelowBaselineMm: 0,
        leftPadMm: 0,
        inkAreaPx,
        missing: true,
        touchesEdge,
      }
    }

    const glyphWidth = maxX - minX
    const glyphHeight = maxY - minY
    const rgba = new Uint8ClampedArray(glyphWidth * glyphHeight * 4)
    for (let y = 0; y < glyphHeight; y += 1) {
      for (let x = 0; x < glyphWidth; x += 1) {
        const sourceIndex = (minY + y) * rect.width + minX + x
        const targetIndex = (y * glyphWidth + x) * 4
        const ink = maskCrop.data[sourceIndex] ?? 0
        const gray = grayCrop.data[sourceIndex] ?? 255
        rgba[targetIndex] = 0
        rgba[targetIndex + 1] = 0
        rgba[targetIndex + 2] = 0
        rgba[targetIndex + 3] = ink > 0 ? 255 - gray : 0
      }
    }

    const baseline = pdfRectToPixels({
      xPt: zone.cellRectPt.xPt,
      yPt: zone.baselineYPt,
      widthPt: zone.cellRectPt.widthPt,
      heightPt: 0,
    })
    const glyphBottomPageY = rect.y + maxY

    return {
      id: `${pageIndex}:${zone.row}:${zone.column}`,
      pageIndex,
      row: zone.row,
      column: zone.column,
      char: zone.character,
      label: zone.label,
      variant: zone.variant,
      blob: await toPngBlob(rgba, glyphWidth, glyphHeight),
      wMm: glyphWidth / PIXELS_PER_MM,
      hMm: glyphHeight / PIXELS_PER_MM,
      offsetBelowBaselineMm:
        (glyphBottomPageY - baseline.y) / PIXELS_PER_MM,
      leftPadMm: minX / PIXELS_PER_MM,
      inkAreaPx,
      missing: false,
      touchesEdge,
    }
  } finally {
    grayView.delete()
    maskView.delete()
    grayCrop.delete()
    maskCrop.delete()
    labels.delete()
    stats.delete()
    centroids.delete()
  }
}

export async function extractGlyphs(
  img: PreparedPage,
  pageIndex: PageIndex,
  threshold = 0.6,
): Promise<ExtractedGlyph[]> {
  if (img.pageIndex !== pageIndex) {
    throw new Error(
      `Sheet index mismatch: got ${getScanSlotLabel(img.pageIndex)}, expected ${getScanSlotLabel(pageIndex)}.`,
    )
  }

  const cv = await loadOpenCv()
  const grayPage = new cv.Mat(
    WARPED_PAGE_HEIGHT,
    WARPED_PAGE_WIDTH,
    cv.CV_8UC1,
  )
  const inkMask = new cv.Mat()
  const source = new Uint8Array(img.warpedGray)
  grayPage.data.set(source)

  try {
    cv.threshold(
      grayPage,
      inkMask,
      threshold * 255,
      255,
      cv.THRESH_BINARY_INV,
    )

    const glyphs: ExtractedGlyph[] = []
    for (const zone of getScanWritingZones(pageIndex)) {
      glyphs.push(await extractOneGlyph(cv, grayPage, inkMask, pageIndex, zone))
    }
    return glyphs
  } finally {
    grayPage.delete()
    inkMask.delete()
  }
}
