import { rgb, type PDFPage, type PDFFont } from 'pdf-lib'
import { STENCIL_LAYOUT, type StencilWritingZone } from '../stencilLayout'

const POINTS_PER_MM = 72 / 25.4
const toPoints = (millimeters: number) => millimeters * POINTS_PER_MM

function colorFromHex(hex: string) {
  const value = Number.parseInt(hex.slice(1), 16)
  return rgb(
    ((value >> 16) & 0xff) / 255,
    ((value >> 8) & 0xff) / 255,
    (value & 0xff) / 255,
  )
}

export function drawStencilCell(
  page: PDFPage,
  font: PDFFont,
  zone: StencilWritingZone,
  drawBorder = true,
) {
  const { grid, alignmentGuides } = STENCIL_LAYOUT
  const { cellRectPt, writingZoneRectPt } = zone
  const x = cellRectPt.xPt
  const width = cellRectPt.widthPt
  const cellBottom = cellRectPt.yPt - cellRectPt.heightPt

  if (drawBorder) {
    page.drawRectangle({
      x,
      y: cellBottom,
      width,
      height: cellRectPt.heightPt,
      borderColor: colorFromHex(grid.borderColorHex),
      borderWidth: grid.borderThicknessPt,
    })
  }

  page.drawLine({
    start: { x, y: writingZoneRectPt.yPt },
    end: { x: x + width, y: writingZoneRectPt.yPt },
    color: colorFromHex(grid.dividerColorHex),
    thickness: grid.dividerThicknessPt,
  })

  page.drawLine({
    start: { x, y: zone.baselineYPt },
    end: { x: x + width, y: zone.baselineYPt },
    color: colorFromHex(grid.baselineColorHex),
    thickness: grid.baselineThicknessPt,
  })

  if (zone.alignmentGuide) {
    const guideWidth = toPoints(alignmentGuides.markLengthMm)
    const guideStartX = x + (width - guideWidth) / 2
    page.drawLine({
      start: { x: guideStartX, y: zone.alignmentGuide.yPt },
      end: { x: guideStartX + guideWidth, y: zone.alignmentGuide.yPt },
      color: colorFromHex(alignmentGuides.colorHex),
      thickness: alignmentGuides.thicknessPt,
      dashArray: [...alignmentGuides.dashArrayPt],
    })
  }

  if (zone.label) {
    const labelWidth = font.widthOfTextAtSize(zone.label, grid.labelSizePt)
    page.drawText(zone.label, {
      x: x + (width - labelWidth) / 2,
      y:
        cellRectPt.yPt -
        grid.labelStripHeightPt / 2 -
        grid.labelSizePt * 0.35,
      size: grid.labelSizePt,
      font,
      color: colorFromHex(grid.labelColorHex),
    })
  }
}

export function drawStencilPageChrome(page: PDFPage, font: PDFFont) {
  const { instruction, markers } = STENCIL_LAYOUT
  const pageHeight = STENCIL_LAYOUT.page.heightPt
  page.drawText(instruction.text, {
    x: toPoints(instruction.xMm),
    y: pageHeight - toPoints(instruction.yMm) - instruction.sizePt,
    size: instruction.sizePt,
    font,
    color: colorFromHex(instruction.colorHex),
  })

  for (const marker of markers.positions) {
    const markerRect = marker.rectPt
    page.drawRectangle({
      x: markerRect.xPt,
      y: markerRect.yPt - markerRect.heightPt,
      width: markerRect.widthPt,
      height: markerRect.heightPt,
      color: colorFromHex(markers.fillColorHex),
    })

    if (marker.orientationDot) {
      page.drawCircle({
        x: marker.centerPt.xPt,
        y: marker.centerPt.yPt,
        size: toPoints(markers.orientationDot.sizeMm) / 2,
        color: colorFromHex(markers.orientationDot.colorHex),
      })
    }
  }
}
