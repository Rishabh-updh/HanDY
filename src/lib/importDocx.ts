import mammoth from 'mammoth'

export type DocumentBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list-item'; label: string; depth: number; text: string }

export type DocxImportResult = {
  blocks: DocumentBlock[]
  text: string
  unsupported: {
    images: number
    tables: number
    equations: number
    otherElements: number
    messages: string[]
  }
}

function cleanBlockText(text: string) {
  return text
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .trim()
}

function readElementText(element: HTMLElement) {
  const copy = element.cloneNode(true) as HTMLElement
  copy.querySelectorAll('ul, ol').forEach((list) => list.remove())
  copy.querySelectorAll('br').forEach((lineBreak) => lineBreak.replaceWith('\n'))
  return cleanBlockText(copy.textContent ?? '')
}

function alphabeticLabel(value: number, uppercase: boolean) {
  let number = value
  let label = ''
  while (number > 0) {
    number -= 1
    label = String.fromCharCode((uppercase ? 65 : 97) + (number % 26)) + label
    number = Math.floor(number / 26)
  }
  return label || String(value)
}

function romanLabel(value: number) {
  const numerals: Array<[number, string]> = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ]
  let remaining = value
  let label = ''
  for (const [number, numeral] of numerals) {
    while (remaining >= number) {
      label += numeral
      remaining -= number
    }
  }
  return label || String(value)
}

function formatNumberedLabel(list: HTMLOListElement, value: number) {
  const style = list.getAttribute('type') ?? list.style.listStyleType
  if (style === 'a' || style === 'lower-alpha' || style === 'lower-latin') {
    return `${alphabeticLabel(value, false)}.`
  }
  if (style === 'A' || style === 'upper-alpha' || style === 'upper-latin') {
    return `${alphabeticLabel(value, true)}.`
  }
  if (style === 'i' || style === 'lower-roman') {
    return `${romanLabel(value).toLowerCase()}.`
  }
  if (style === 'I' || style === 'upper-roman') return `${romanLabel(value)}.`
  return `${value}.`
}

function appendListItems(
  list: HTMLOListElement | HTMLUListElement,
  blocks: DocumentBlock[],
  depth = 0,
) {
  const ordered = list.tagName.toLowerCase() === 'ol'
  let nextNumber = ordered ? Number(list.getAttribute('start') ?? 1) : 0

  for (const child of Array.from(list.children)) {
    if (child.tagName.toLowerCase() !== 'li') continue
    const item = child as HTMLLIElement
    const explicitValue = Number(item.getAttribute('value'))
    const number =
      Number.isFinite(explicitValue) && item.hasAttribute('value')
        ? explicitValue
        : nextNumber
    const label = ordered ? formatNumberedLabel(list as HTMLOListElement, number) : '•'
    const text = readElementText(item)

    if (text || label) blocks.push({ kind: 'list-item', label, depth, text })

    if (ordered) nextNumber = number + 1
    for (const nestedList of Array.from(item.children)) {
      const tag = nestedList.tagName.toLowerCase()
      if (tag === 'ol' || tag === 'ul') {
        appendListItems(
          nestedList as HTMLOListElement | HTMLUListElement,
          blocks,
          depth + 1,
        )
      }
    }
  }
}

function appendDocumentBlocks(parent: ParentNode, blocks: DocumentBlock[]) {
  for (const element of Array.from(parent.children)) {
    const tag = element.tagName.toLowerCase()
    const text = readElementText(element as HTMLElement)

    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      if (text) {
        blocks.push({
          kind: 'heading',
          level: Number(tag[1]) as 1 | 2 | 3,
          text,
        })
      }
    } else if (tag === 'p') {
      if (text) blocks.push({ kind: 'paragraph', text })
    } else if (tag === 'ol' || tag === 'ul') {
      appendListItems(element as HTMLOListElement | HTMLUListElement, blocks)
    } else if (tag === 'div' || tag === 'section') {
      appendDocumentBlocks(element, blocks)
    }
  }
}

function blocksToText(blocks: DocumentBlock[]) {
  return blocks
    .map((block) => {
      if (block.kind !== 'list-item') return block.text
      return `${'  '.repeat(block.depth)}${block.label}${block.text ? ` ${block.text}` : ''}`
    })
    .join('\n\n')
}

export async function importDocx(file: File): Promise<DocxImportResult> {
  if (!file.name.toLowerCase().endsWith('.docx')) {
    throw new Error('HanDY currently supports Microsoft Word .docx files only.')
  }

  let result: Awaited<ReturnType<typeof mammoth.convertToHtml>>
  try {
    result = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() })
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : 'The document could not be decoded.'
    throw new Error(`Could not read this .docx file. It may be damaged or encrypted. ${detail}`)
  }

  const parsed = new DOMParser().parseFromString(result.value, 'text/html')
  const elements = Array.from(parsed.body.querySelectorAll('*'))
  const tagIs = (element: Element, ...tags: string[]) =>
    tags.includes(element.tagName.toLowerCase())
  const imageElements = elements.filter((element) => tagIs(element, 'img', 'picture'))
  const tableElements = elements.filter((element) => tagIs(element, 'table'))
  const equationElements = elements.filter((element) =>
    /(^|:)omath|math|equation/iu.test(element.tagName),
  )
  const knownUnsupportedTags = new Set([
    'blockquote',
    'canvas',
    'dl',
    'dt',
    'dd',
    'figure',
    'h4',
    'h5',
    'h6',
    'hr',
    'iframe',
    'object',
    'pre',
    'svg',
    'video',
    'audio',
  ])
  const otherElements = elements.filter((element) =>
    knownUnsupportedTags.has(element.tagName.toLowerCase()),
  )
  const messageTexts = result.messages.map((message) => message.message)
  const equationMessages = messageTexts.filter((message) =>
    /equation|oMath|math/iu.test(message),
  )

  const unsupported = {
    images: imageElements.length,
    tables: tableElements.length,
    equations: Math.max(equationElements.length, equationMessages.length),
    otherElements: otherElements.length,
    messages: messageTexts,
  }

  const unsupportedNodes = [
    ...imageElements,
    ...tableElements,
    ...equationElements,
    ...otherElements,
  ]
  for (const node of new Set(unsupportedNodes)) node.remove()

  const blocks: DocumentBlock[] = []
  appendDocumentBlocks(parsed.body, blocks)

  return {
    blocks,
    text: blocksToText(blocks),
    unsupported,
  }
}
