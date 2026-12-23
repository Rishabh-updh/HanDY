import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

type PositionedText = {
  text: string
  x: number
  y: number
  width: number
  height: number
}

type PdfLine = {
  y: number
  height: number
  items: PositionedText[]
}

function median(values: number[]) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  const lower = sorted[middle - 1]
  const upper = sorted[middle]
  return sorted.length % 2 === 0 && lower !== undefined && upper !== undefined
    ? (lower + upper) / 2
    : sorted[middle] ?? 0
}

function groupItemsIntoLines(items: PositionedText[]) {
  const sortedItems = [...items].sort(
    (left, right) => right.y - left.y || left.x - right.x,
  )
  const lines: PdfLine[] = []

  for (const item of sortedItems) {
    const currentLine = lines.at(-1)
    const lineTolerance = Math.max(
      2,
      Math.min(item.height, currentLine?.height ?? item.height) * 0.4,
    )
    if (currentLine && Math.abs(currentLine.y - item.y) <= lineTolerance) {
      currentLine.items.push(item)
      currentLine.height = Math.max(currentLine.height, item.height)
      currentLine.y =
        currentLine.items.reduce((sum, lineItem) => sum + lineItem.y, 0) /
        currentLine.items.length
    } else {
      lines.push({ y: item.y, height: item.height, items: [item] })
    }
  }

  return lines
    .map((line) => ({
      ...line,
      items: line.items.sort((left, right) => left.x - right.x),
    }))
    .sort((left, right) => right.y - left.y)
}

function lineText(line: PdfLine) {
  let text = ''
  let previous: PositionedText | undefined

  for (const item of line.items) {
    const itemText = item.text.replace(/\s+/gu, ' ')
    if (!itemText) continue
    if (previous && text && itemText) {
      const gap = item.x - (previous.x + previous.width)
      const typicalHeight = Math.max(1, (previous.height + item.height) / 2)
      if (
        gap > typicalHeight * 0.16 &&
        !/\s$/u.test(text) &&
        !/^\s/u.test(itemText)
      ) {
        text += ' '
      }
    }
    text += itemText
    previous = item
  }

  return text.replace(/[ \t]+$/gu, '').trim()
}

function linesToParagraphs(lines: PdfLine[]) {
  if (lines.length === 0) return ''
  const gaps = lines
    .slice(1)
    .map((line, index) => {
      const previous = lines[index]
      return previous ? previous.y - line.y : 0
    })
    .filter((gap) => gap > 0)
  const typicalHeight = median(lines.map((line) => line.height).filter((h) => h > 0))
  const normalGaps = gaps.filter((gap) => gap <= typicalHeight * 2.2)
  const normalGap =
    median(normalGaps) || typicalHeight * 1.25 || median(gaps)
  const paragraphGap = Math.max(normalGap * 1.65, typicalHeight * 2.15)
  const paragraphs: string[] = []
  let paragraphLines: string[] = []

  lines.forEach((line, index) => {
    const text = lineText(line)
    if (text) paragraphLines.push(text)
    const nextLine = lines[index + 1]
    if (!nextLine) return

    const gap = line.y - nextLine.y
    if (gap > paragraphGap) {
      if (paragraphLines.length > 0) paragraphs.push(paragraphLines.join(' '))
      paragraphLines = []
    }
  })

  if (paragraphLines.length > 0) paragraphs.push(paragraphLines.join(' '))
  return paragraphs.join('\n\n')
}

export async function importPdfText(file: File) {
  if (!file.name.toLowerCase().endsWith('.pdf')) {
    throw new Error('Choose a PDF file.')
  }

  const loadingTask = pdfjs.getDocument({
    data: await file.arrayBuffer(),
  })

  try {
    const document = await loadingTask.promise
    const pageTexts: string[] = []
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber)
      const content = await page.getTextContent()
      const items = content.items.flatMap((item): PositionedText[] => {
        if (!('str' in item) || typeof item.str !== 'string') return []
        const c = item.transform[2]
        const d = item.transform[3]
        const x = item.transform[4]
        const y = item.transform[5]
        if (
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          !Number.isFinite(item.width) ||
          !Number.isFinite(item.height)
        ) {
          return []
        }
        return [
          {
            text: item.str,
            x: x ?? 0,
            y: y ?? 0,
            width: Math.abs(item.width),
            height: Math.max(Math.hypot(c ?? 0, d ?? 0), item.height, 1),
          },
        ]
      })
      const paragraphs = linesToParagraphs(groupItemsIntoLines(items))
      if (paragraphs) pageTexts.push(paragraphs)
      page.cleanup()
    }

    const text = pageTexts.join('\n\n')
    if (!text) {
      throw new Error(
        'No selectable text was found in this PDF. Scanned pages and image-only PDFs are not converted.',
      )
    }
    return {
      text,
      warning:
        'PDF text only: images, equations, and diagrams are not converted.',
    }
  } finally {
    await loadingTask.destroy()
  }
}
