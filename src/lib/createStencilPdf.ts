import { PDFDocument, StandardFonts } from 'pdf-lib'
import { STENCIL_LAYOUT } from '../stencilLayout'
import { drawStencilCell, drawStencilPageChrome } from './stencilPdfShared'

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
  for (const zone of STENCIL_LAYOUT.grid.writingZones) {
    const page = pages[zone.pageNumber - 1]
    if (!page) {
      throw new Error(`No PDF page exists for writing zone ${zone.pageNumber}.`)
    }
    drawStencilCell(page, font, zone)
  }

  for (const page of pages) {
    drawStencilPageChrome(page, font)
  }

  return pdf.save()
}
