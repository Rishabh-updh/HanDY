import { STENCIL_LAYOUT } from '../stencilLayout'

export const PIXELS_PER_MM = 8
const POINTS_PER_MM = 72 / 25.4

export const WARPED_PAGE_WIDTH = STENCIL_LAYOUT.page.widthMm * PIXELS_PER_MM
export const WARPED_PAGE_HEIGHT = STENCIL_LAYOUT.page.heightMm * PIXELS_PER_MM

export type PdfRect = {
  xPt: number
  yPt: number
  widthPt: number
  heightPt: number
}

export type PixelRect = {
  x: number
  y: number
  width: number
  height: number
}

export function pdfRectToPixels(rect: PdfRect): PixelRect {
  const xMm = rect.xPt / POINTS_PER_MM
  const yTopMm = (STENCIL_LAYOUT.page.heightPt - rect.yPt) / POINTS_PER_MM
  const widthMm = rect.widthPt / POINTS_PER_MM
  const heightMm = rect.heightPt / POINTS_PER_MM

  return {
    x: Math.round(xMm * PIXELS_PER_MM),
    y: Math.round(yTopMm * PIXELS_PER_MM),
    width: Math.round(widthMm * PIXELS_PER_MM),
    height: Math.round(heightMm * PIXELS_PER_MM),
  }
}
