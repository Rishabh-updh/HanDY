import { PDFDocument, rgb, StandardFonts } from 'pdf-lib'
import { STENCIL_LAYOUT } from '../stencilLayout'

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

export async function createStencilPdf() {
  const pdf = await PDFDocument.create()
  pdf.setTitle('HanDY handwriting stencil')
  pdf.setSubject('A4 handwriting practice stencil')
  pdf.setCreator('HanDY')

  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const pageWidth = STENCIL_LAYOUT.page.widthPt
  const pageHeight = STENCIL_LAYOUT.page.heightPt
  const pages = Array.from({ length: STENCIL_LAYOUT.page.count }, () =>
    pdf.addPage([pageWidth, pageHeight]),
  )
  const labelStripHeight = STENCIL_LAYOUT.grid.labelStripHeightPt
  const labelSize = STENCIL_LAYOUT.grid.labelSizePt
  const orientationDotSize = toPoints(STENCIL_LAYOUT.markers.orientationDot.sizeMm)

  for (const zone of STENCIL_LAYOUT.grid.writingZones) {
    const page = pages[zone.pageNumber - 1]
    if (!page) {
      throw new Error(`No PDF page exists for writing zone ${zone.pageNumber}.`)
    }

    const cellRect = zone.cellRectPt
    const writingZoneRect = zone.writingZoneRectPt
    const x = cellRect.xPt
    const width = cellRect.widthPt
    const cellSize = cellRect.heightPt
    const cellTop = cellRect.yPt
    const cellBottom = cellTop - cellSize
    const writingZoneTop = writingZoneRect.yPt

    page.drawRectangle({
      x,
      y: cellBottom,
      width,
      height: cellSize,
      borderColor: colorFromHex(STENCIL_LAYOUT.grid.borderColorHex),
      borderWidth: STENCIL_LAYOUT.grid.borderThicknessPt,
    })

    page.drawLine({
      start: { x, y: writingZoneTop },
      end: { x: x + width, y: writingZoneTop },
      color: colorFromHex(STENCIL_LAYOUT.grid.dividerColorHex),
      thickness: STENCIL_LAYOUT.grid.dividerThicknessPt,
    })

    const baselineY = zone.baselineYPt
    page.drawLine({
      start: { x, y: baselineY },
      end: { x: x + width, y: baselineY },
      color: colorFromHex(STENCIL_LAYOUT.grid.baselineColorHex),
      thickness: STENCIL_LAYOUT.grid.baselineThicknessPt,
    })

    const labelWidth = font.widthOfTextAtSize(zone.label, labelSize)
    page.drawText(zone.label, {
      x: x + (width - labelWidth) / 2,
      y: cellTop - labelStripHeight / 2 - labelSize * 0.35,
      size: labelSize,
      font,
      color: colorFromHex(STENCIL_LAYOUT.grid.labelColorHex),
    })
  }

  for (const page of pages) {
    const instruction = STENCIL_LAYOUT.instruction
    page.drawText(instruction.text, {
      x: toPoints(instruction.xMm),
      y: pageHeight - toPoints(instruction.yMm) - instruction.sizePt,
      size: instruction.sizePt,
      font,
      color: colorFromHex(instruction.colorHex),
    })

    for (const marker of STENCIL_LAYOUT.markers.positions) {
      const markerRect = marker.rectPt
      const x = markerRect.xPt
      const y = markerRect.yPt - markerRect.heightPt
      page.drawRectangle({
        x,
        y,
        width: markerRect.widthPt,
        height: markerRect.heightPt,
        color: colorFromHex(STENCIL_LAYOUT.markers.fillColorHex),
      })

      if (marker.orientationDot) {
        page.drawCircle({
          x: marker.centerPt.xPt,
          y: marker.centerPt.yPt,
          size: orientationDotSize / 2,
          color: colorFromHex(STENCIL_LAYOUT.markers.orientationDot.colorHex),
        })
      }
    }
  }

  return pdf.save()
}
