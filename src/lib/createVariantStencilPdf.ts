import { PDFDocument, StandardFonts } from 'pdf-lib'
import { STENCIL_LAYOUT } from '../stencilLayout'
import { drawStencilCell, drawStencilPageChrome } from './stencilPdfShared'

export async function createVariantStencilPdf() {
  const pdf = await PDFDocument.create()
  pdf.setTitle('HanDY handwriting variant sheets')
  pdf.setSubject('A4 handwriting variant practice sheets')
  pdf.setCreator('HanDY')

  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const pages = Array.from({ length: STENCIL_LAYOUT.page.count }, () =>
    pdf.addPage([
      STENCIL_LAYOUT.page.widthPt,
      STENCIL_LAYOUT.page.heightPt,
    ]),
  )

  for (const zone of STENCIL_LAYOUT.variantSheets.writingZones) {
    const page = pages[zone.pageNumber - 1]
    if (!page) {
      throw new Error(`No PDF page exists for variant sheet ${zone.pageNumber}.`)
    }
    drawStencilCell(
      page,
      font,
      {
        ...zone,
        character: zone.character ?? '',
        label: zone.label ?? '',
      },
      zone.drawBorder,
    )
  }

  for (const page of pages) {
    drawStencilPageChrome(page, font)
  }

  return pdf.save()
}
