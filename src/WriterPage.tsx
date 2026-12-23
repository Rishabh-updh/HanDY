import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
} from 'react'
import { loadAllStoredGlyphs } from './lib/glyphDatabase'
import {
  renderPage,
  type HandwritingSettings,
  type HandwritingContentBlock,
  type RealismEffect,
  type RealismSettings,
} from './lib/renderHandwriting'
import type { DocxImportResult } from './lib/importDocx'
import type { ExtractedGlyph } from './lib/scanStencil'
import { calibrateLocalGlyphs } from './lib/localGlyphCalibration'
import {
  APPROVED_LOCAL_STYLE_PROFILE,
  APPROVED_SAMPLE_MEASUREMENTS,
  APPROVED_SAMPLE_TEXT,
  type LocalStyleProfile,
} from './lib/localStyleProfile'
import { STENCIL_LAYOUT } from './stencilLayout'
import './WriterPage.css'

const DEFAULT_TEXT =
  'Dear HandDY, the Quick Brown Fox jumps over 1234567890. "A-Z" and \'a-z\'? Try this: (one); [#@] {&*} < $ / > _ + = - % ~!'

const DEFAULT_SETTINGS: HandwritingSettings = {
  paper: 'ruled',
  lineSpacingMm: 8,
  marginsMm: { left: 20, right: 10, top: 20, bottom: 15 },
  sideGapMm: 0.6,
  wordSpaceScale: 1.4,
  smartSpacing: true,
  autoFit: true,
  showGlyphBoxes: false,
  baselineJitterMm: 0.12,
  rotationDeg: 1.5,
  sizeJitterPct: 0,
  gapJitterPct: 10,
  sizeScale: 1,
  inkColor: '#1a1f3a',
  localStyleProfile: { ...APPROVED_LOCAL_STYLE_PROFILE },
  realism: {
    baselineDrift: { enabled: true, strength: 1 },
    lineSlant: { enabled: true, strength: 1 },
    wordSize: { enabled: true, strength: 1 },
    layoutIrregularity: { enabled: true, strength: 1 },
    variantChoice: { enabled: true, strength: 1 },
    ink: { enabled: true, strength: 1 },
    fatigue: { enabled: false, strength: 1 },
    scanFilter: { enabled: true, strength: 1, varyInkColor: true },
  },
}

type RealismPreset = 'Neat' | 'Normal' | 'Rushed'

const realismPresets: Record<
  RealismPreset,
  {
    baselineJitterMm: number
    rotationDeg: number
    sizeJitterPct: number
    gapJitterPct: number
    strengths: Omit<RealismSettings, 'fatigue' | 'scanFilter'>
  }
> = {
  Neat: {
    baselineJitterMm: 0.06,
    rotationDeg: 0.7,
    sizeJitterPct: 0,
    gapJitterPct: 5,
    strengths: {
      baselineDrift: { enabled: true, strength: 0.55 },
      lineSlant: { enabled: true, strength: 0.55 },
      wordSize: { enabled: true, strength: 0.55 },
      layoutIrregularity: { enabled: true, strength: 0.5 },
      variantChoice: { enabled: true, strength: 1 },
      ink: { enabled: true, strength: 0.65 },
    },
  },
  Normal: {
    baselineJitterMm: 0.12,
    rotationDeg: 1.5,
    sizeJitterPct: 0,
    gapJitterPct: 10,
    strengths: {
      baselineDrift: { enabled: true, strength: 1 },
      lineSlant: { enabled: true, strength: 1 },
      wordSize: { enabled: true, strength: 1 },
      layoutIrregularity: { enabled: true, strength: 1 },
      variantChoice: { enabled: true, strength: 1 },
      ink: { enabled: true, strength: 1 },
    },
  },
  Rushed: {
    baselineJitterMm: 0.35,
    rotationDeg: 2.5,
    sizeJitterPct: 1.5,
    gapJitterPct: 20,
    strengths: {
      baselineDrift: { enabled: true, strength: 1.7 },
      lineSlant: { enabled: true, strength: 1.5 },
      wordSize: { enabled: true, strength: 1.65 },
      layoutIrregularity: { enabled: true, strength: 1.6 },
      variantChoice: { enabled: true, strength: 1 },
      ink: { enabled: true, strength: 1.35 },
    },
  },
}

function messageFromError(error: unknown) {
  return error instanceof Error ? error.message : 'Could not render the handwriting preview.'
}

function handwrittenPdfFilename(fileName?: string) {
  if (!fileName) return 'handy-handwriting-a4.pdf'
  const baseName = fileName
    .replace(/\.(?:docx|txt|pdf)$/iu, '')
    .replace(/[<>:"/\\|?*]/gu, '-')
    .split('')
    .map((character) => (character.charCodeAt(0) < 32 ? '-' : character))
    .join('')
    .trim()
  return `${baseName || 'handy-document'}-handwritten.pdf`
}

type DocumentOrderEntry =
  | { kind: 'text'; id: string }
  | { kind: 'diagram'; id: string }

type DiagramBlock = {
  id: string
  fileName: string
  blob: Blob
  aspectRatio: number
  widthMm: number
}

function splitDocumentText(text: string) {
  return text.replace(/\r\n?/gu, '\n').split(/\n\n/u)
}

function RangeControl({
  label,
  value,
  min,
  max,
  step,
  suffix,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  suffix: string
  onChange: (value: number) => void
}) {
  return (
    <label className="writer-range">
      <span className="writer-control-label">
        {label}
        <strong>{value}{suffix}</strong>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
    </label>
  )
}

function RealismControl({
  label,
  effect,
  onEnabledChange,
  onStrengthChange,
}: {
  label: string
  effect: RealismEffect
  onEnabledChange: (enabled: boolean) => void
  onStrengthChange: (strength: number) => void
}) {
  return (
    <div className="realism-control">
      <label className="writer-toggle">
        <input
          type="checkbox"
          checked={effect.enabled}
          onChange={(event) => onEnabledChange(event.currentTarget.checked)}
        />
        <span>{label}</span>
      </label>
      <span className="realism-strength-label">
        {Math.round(effect.strength * 100)}%
      </span>
      <input
        type="range"
        min="0"
        max="2"
        step="0.05"
        value={effect.strength}
        aria-label={`${label} strength`}
        disabled={!effect.enabled}
        onChange={(event) =>
          onStrengthChange(Number(event.currentTarget.value))
        }
      />
    </div>
  )
}

function PageCanvas({ source }: { source: HTMLCanvasElement }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    canvas.width = source.width
    canvas.height = source.height
    context.drawImage(source, 0, 0)
  }, [source])

  return <canvas ref={canvasRef} className="writer-canvas" aria-label="Handwriting page preview" />
}

function WriterPage() {
  const [text, setText] = useState(DEFAULT_TEXT)
  const [calibrationMessage, setCalibrationMessage] = useState('')
  const [settings, setSettings] = useState(DEFAULT_SETTINGS)
  const [activePreset, setActivePreset] = useState<RealismPreset>('Normal')
  const [seed, setSeed] = useState(271828)
  const [glyphs, setGlyphs] = useState<ExtractedGlyph[]>([])
  const [glyphsLoaded, setGlyphsLoaded] = useState(false)
  const [glyphLoadError, setGlyphLoadError] = useState('')
  const [renderError, setRenderError] = useState('')
  const [exportError, setExportError] = useState('')
  const [isExporting, setIsExporting] = useState(false)
  const [isRendering, setIsRendering] = useState(false)
  const [renderedPages, setRenderedPages] = useState<HTMLCanvasElement[]>([])
  const [missingCharacters, setMissingCharacters] = useState<string[]>([])
  const [requestedPage, setRequestedPage] = useState(0)
  const [importedDocument, setImportedDocument] =
    useState<(DocxImportResult & { fileName: string }) | null>(null)
  const [documentImportError, setDocumentImportError] = useState('')
  const [documentImportWarning, setDocumentImportWarning] = useState('')
  const [documentFileName, setDocumentFileName] = useState('')
  const [isImportingDocument, setIsImportingDocument] = useState(false)
  const [isDraggingDocument, setIsDraggingDocument] = useState(false)
  const [diagrams, setDiagrams] = useState<DiagramBlock[]>([])
  const [isAddingDiagram, setIsAddingDiagram] = useState(false)
  const [documentOrder, setDocumentOrder] = useState<DocumentOrderEntry[]>([
    { kind: 'text', id: 'text-0' },
  ])
  const [diagramInsertAt, setDiagramInsertAt] = useState(1)
  const [diagramError, setDiagramError] = useState('')
  const [exportProgress, setExportProgress] = useState<{
    currentPage: number
    totalPages: number
    message: string
  } | null>(null)
  const documentInputRef = useRef<HTMLInputElement>(null)
  const diagramInputRef = useRef<HTMLInputElement>(null)
  const nextTextBlockId = useRef(1)

  const textBlocks = useMemo(() => splitDocumentText(text), [text])
  const renderContent = useMemo<string | HandwritingContentBlock[]>(() => {
    if (diagrams.length === 0) return text

    let textBlockIndex = 0
    const blocks: HandwritingContentBlock[] = []
    for (const entry of documentOrder) {
      if (entry.kind === 'text') {
        const blockText = textBlocks[textBlockIndex] ?? ''
        textBlockIndex += 1
        blocks.push({ kind: 'text', text: blockText })
        continue
      }

      const diagram = diagrams.find((item) => item.id === entry.id)
      if (diagram) {
        blocks.push({
          kind: 'image',
          blob: diagram.blob,
          widthMm: diagram.widthMm,
        })
      }
    }
    return blocks
  }, [diagrams, documentOrder, text, textBlocks])

  useEffect(() => {
    let active = true
    void loadAllStoredGlyphs()
      .then((storedGlyphs) => {
        if (!active) return
        setGlyphs(storedGlyphs)
        setGlyphsLoaded(true)
      })
      .catch((error: unknown) => {
        if (!active) return
        setGlyphLoadError(messageFromError(error))
        setGlyphsLoaded(true)
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!glyphsLoaded || glyphLoadError) return
    let active = true
    const timer = window.setTimeout(() => {
      setIsRendering(true)
      void renderPage(renderContent, settings, glyphs, seed)
        .then((result) => {
          if (!active) return
          setRenderedPages(result.pages)
          setMissingCharacters(result.missingCharacters)
          setRenderError('')
        })
        .catch((error: unknown) => {
          if (active) setRenderError(messageFromError(error))
        })
        .finally(() => {
          if (active) setIsRendering(false)
        })
    }, 120)

    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [renderContent, settings, glyphs, seed, glyphsLoaded, glyphLoadError])

  const usableGlyphCount = useMemo(
    () => glyphs.filter((glyph) => !glyph.missing).length,
    [glyphs],
  )
  const missingCharacterCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const character of Array.from(text)) {
      counts.set(character, (counts.get(character) ?? 0) + 1)
    }
    return missingCharacters.map((character) => ({
      character,
      count: counts.get(character) ?? 0,
    }))
  }, [missingCharacters, text])
  const pageIndex = Math.min(requestedPage, Math.max(0, renderedPages.length - 1))
  const visiblePage = renderedPages[pageIndex]

  function updateSetting<Key extends keyof HandwritingSettings>(
    key: Key,
    value: HandwritingSettings[Key],
  ) {
    setSettings((current) => ({ ...current, [key]: value }))
  }

  function updateMargin(
    edge: keyof HandwritingSettings['marginsMm'],
    value: number,
  ) {
    setSettings((current) => ({
      ...current,
      marginsMm: { ...current.marginsMm, [edge]: value },
    }))
  }

  function updateRealism(
    key: keyof RealismSettings,
    patch: { enabled?: boolean; strength?: number },
  ) {
    setSettings((current) => ({
      ...current,
      realism: {
        ...current.realism,
        [key]: { ...current.realism[key], ...patch },
      },
    }))
  }

  function updateLocalStyleProfile<Key extends keyof LocalStyleProfile>(
    key: Key,
    value: LocalStyleProfile[Key],
  ) {
    setSettings((current) => ({
      ...current,
      localStyleProfile: {
        ...current.localStyleProfile,
        [key]: value,
      },
    }))
  }

  function replaceDocumentText(value: string) {
    setText(value)
    const textCount = splitDocumentText(value).length
    const existingTextEntries = documentOrder.filter(
      (entry): entry is Extract<DocumentOrderEntry, { kind: 'text' }> =>
        entry.kind === 'text',
    )
    const nextTextEntries = existingTextEntries.slice(0, textCount)
    while (nextTextEntries.length < textCount) {
      nextTextEntries.push({
        kind: 'text',
        id: `text-${nextTextBlockId.current++}`,
      })
    }

    let textIndex = 0
    const nextOrder = documentOrder.flatMap<DocumentOrderEntry>((entry) => {
      if (entry.kind === 'diagram') return [entry]
      const replacement = nextTextEntries[textIndex]
      textIndex += 1
      return replacement ? [replacement] : []
    })
    nextOrder.push(...nextTextEntries.slice(textIndex))
    setDocumentOrder(nextOrder)
    setDiagramInsertAt((position) => Math.min(position, nextOrder.length))
  }

  function replaceDocumentFromImport(value: string) {
    setText(value)
    const count = splitDocumentText(value).length
    const textEntries = Array.from({ length: count }, () => ({
      kind: 'text' as const,
      id: `text-${nextTextBlockId.current++}`,
    }))
    setDiagrams([])
    setDocumentOrder(textEntries)
    setDiagramInsertAt(textEntries.length)
    setDiagramError('')
  }

  async function addDiagramFile(file: File) {
    setDiagramError('')
    const extension = file.name.toLowerCase().split('.').pop()
    const allowedTypes = new Set(['image/png', 'image/jpeg', 'image/webp'])
    if (
      !allowedTypes.has(file.type) &&
      !['png', 'jpg', 'jpeg', 'webp'].includes(extension ?? '')
    ) {
      setDiagramError('Choose a PNG, JPEG, or WebP image.')
      return
    }

    setIsAddingDiagram(true)
    try {
      const bitmap = await createImageBitmap(file)
      const aspectRatio = bitmap.width / bitmap.height
      bitmap.close()
      if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) {
        throw new Error('The image has invalid dimensions.')
      }

      const diagram: DiagramBlock = {
        id: crypto.randomUUID(),
        fileName: file.name,
        blob: file,
        aspectRatio,
        widthMm: 100,
      }
      const insertionIndex = Math.max(
        0,
        Math.min(diagramInsertAt, documentOrder.length),
      )
      setDiagrams((current) => [...current, diagram])
      setDocumentOrder((current) => [
        ...current.slice(0, insertionIndex),
        { kind: 'diagram', id: diagram.id },
        ...current.slice(insertionIndex),
      ])
      setDiagramInsertAt(insertionIndex + 1)
      setRequestedPage(0)
    } catch (error) {
      setDiagramError(
        error instanceof Error
          ? error.message
          : 'Could not read the uploaded diagram.',
      )
    } finally {
      setIsAddingDiagram(false)
    }
  }

  function moveDiagram(id: string, direction: -1 | 1) {
    setDocumentOrder((current) => {
      const index = current.findIndex(
        (entry) => entry.kind === 'diagram' && entry.id === id,
      )
      const nextIndex = index + direction
      if (index < 0 || nextIndex < 0 || nextIndex >= current.length) return current
      const reordered = [...current]
      const currentEntry = reordered[index]
      const nextEntry = reordered[nextIndex]
      if (!currentEntry || !nextEntry) return current
      reordered[index] = nextEntry
      reordered[nextIndex] = currentEntry
      return reordered
    })
  }

  function removeDiagram(id: string) {
    setDiagrams((current) => current.filter((diagram) => diagram.id !== id))
    setDocumentOrder((current) =>
      current.filter((entry) => !(entry.kind === 'diagram' && entry.id === id)),
    )
    setDiagramInsertAt((position) => Math.min(position, documentOrder.length - 1))
  }

  function updateDiagramWidth(id: string, widthMm: number) {
    setDiagrams((current) =>
      current.map((diagram) =>
        diagram.id === id ? { ...diagram, widthMm } : diagram,
      ),
    )
  }

  function applyPreset(preset: RealismPreset) {
    const config = realismPresets[preset]
    setActivePreset(preset)
    setSettings((current) => ({
      ...current,
      baselineJitterMm: config.baselineJitterMm,
      rotationDeg: config.rotationDeg,
      sizeJitterPct: config.sizeJitterPct,
      gapJitterPct: config.gapJitterPct,
      realism: {
        ...current.realism,
        ...config.strengths,
        fatigue: { enabled: false, strength: 1 },
        scanFilter: { enabled: true, strength: 1, varyInkColor: true },
      },
    }))
  }

  function reseed() {
    const randomSeed = new Uint32Array(1)
    crypto.getRandomValues(randomSeed)
    setSeed(randomSeed[0] ?? Date.now())
  }

  async function importDocumentFile(file: File) {
    setDocumentImportError('')
    setDocumentImportWarning('')
    const extension = file.name.toLowerCase().split('.').pop()
    if (!['docx', 'txt', 'pdf'].includes(extension ?? '')) {
      setDocumentImportError('Choose a .docx, .txt, or .pdf document.')
      return
    }

    setIsImportingDocument(true)
    try {
      if (extension === 'txt') {
        const plainText = (await file.text()).replace(/^\uFEFF/u, '')
        replaceDocumentFromImport(plainText)
        setImportedDocument(null)
        setDocumentFileName(file.name)
      } else if (extension === 'pdf') {
        const { importPdfText } = await import('./lib/importPdf')
        const result = await importPdfText(file)
        replaceDocumentFromImport(result.text)
        setImportedDocument(null)
        setDocumentFileName(file.name)
        setDocumentImportWarning(result.warning)
      } else {
        const { importDocx } = await import('./lib/importDocx')
        const result = await importDocx(file)
        if (result.blocks.length === 0) {
          throw new Error(
            'No readable headings, paragraphs, or list items were found. Images, tables, equations, and other unsupported content are not imported.',
          )
        }

        setImportedDocument({ ...result, fileName: file.name })
        setDocumentFileName(file.name)
        replaceDocumentFromImport(result.text)
      }
      setRequestedPage(0)
    } catch (error) {
      setDocumentImportError(
        error instanceof Error
          ? error.message
          : 'Could not import this document.',
      )
    } finally {
      setIsImportingDocument(false)
    }
  }

  function handleDocumentDrop(event: ReactDragEvent<HTMLDivElement>) {
    event.preventDefault()
    setIsDraggingDocument(false)
    const files = Array.from(event.dataTransfer.files)
    if (files.length > 1) {
      setDocumentImportError('Import one document at a time.')
      return
    }
    const file = files[0]
    if (file) void importDocumentFile(file)
  }

  async function downloadPreviewPdf() {
    setIsExporting(true)
    setExportError('')
    setExportProgress({
      currentPage: 0,
      totalPages: renderedPages.length,
      message: 'Preparing PDF…',
    })
    try {
      const { PDFDocument } = await import('pdf-lib')
      const pdf = await PDFDocument.create()
      for (const [index, canvas] of renderedPages.entries()) {
        setExportProgress({
          currentPage: index,
          totalPages: renderedPages.length,
          message: `Encoding page ${index + 1} of ${renderedPages.length}…`,
        })
        const pngBlob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob((blob) => {
            if (blob) resolve(blob)
            else reject(new Error('Could not encode the handwriting preview.'))
          }, 'image/png')
        })
        const image = await pdf.embedPng(await pngBlob.arrayBuffer())
        const page = pdf.addPage([
          STENCIL_LAYOUT.page.widthPt,
          STENCIL_LAYOUT.page.heightPt,
        ])
        page.drawImage(image, {
          x: 0,
          y: 0,
          width: page.getWidth(),
          height: page.getHeight(),
        })
        setExportProgress({
          currentPage: index + 1,
          totalPages: renderedPages.length,
          message: `Added page ${index + 1} of ${renderedPages.length}.`,
        })
      }

      setExportProgress({
        currentPage: renderedPages.length,
        totalPages: renderedPages.length,
        message: 'Saving PDF…',
      })
      const pdfBytes = await pdf.save()
      const pdfBlob = new Blob([new Uint8Array(pdfBytes).buffer], {
        type: 'application/pdf',
      })
      const downloadUrl = URL.createObjectURL(pdfBlob)
      const downloadLink = document.createElement('a')
      downloadLink.href = downloadUrl
      downloadLink.download = handwrittenPdfFilename(
        documentFileName || importedDocument?.fileName,
      )
      document.body.append(downloadLink)
      downloadLink.click()
      downloadLink.remove()
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000)
    } catch (error) {
      setExportError(
        error instanceof Error
          ? error.message
          : 'Could not export the handwriting preview.',
      )
    } finally {
      setIsExporting(false)
      setExportProgress(null)
    }
  }

  return (
    <section className="writer-page">
      <div className="writer-heading">
        <div>
          <p className="eyebrow"><span className="eyebrow-dot" /> PHASE 03 · TEXT TO HANDWRITING</p>
          <h1>Make it sound<br />like you.</h1>
          <p className="writer-intro">
            Type a note or import a Word document, then see it rendered with the letters you captured.
          </p>
        </div>
        <div className="writer-library-status">
          <span className="library-status-dot" />
          {glyphsLoaded ? `${usableGlyphCount} glyphs available` : 'Loading glyphs…'}
        </div>
      </div>

      <div className="writer-layout">
        <aside className="writer-controls">
          <div
            className={`docx-dropzone ${isDraggingDocument ? 'is-dragging' : ''}`}
            onDragEnter={(event) => {
              event.preventDefault()
              setIsDraggingDocument(true)
            }}
            onDragOver={(event) => {
              event.preventDefault()
              event.dataTransfer.dropEffect = 'copy'
            }}
            onDragLeave={(event) => {
              event.preventDefault()
              setIsDraggingDocument(false)
            }}
            onDrop={handleDocumentDrop}
          >
            <div>
              <strong>Import a document</strong>
              <span>Choose or drop a .docx, .txt, or text-based .pdf</span>
            </div>
            <button
              className="docx-import-button"
              type="button"
              onClick={() => documentInputRef.current?.click()}
              disabled={isImportingDocument || isAddingDiagram || isExporting}
            >
              {isImportingDocument ? 'Importing…' : 'Choose file'}
            </button>
            <input
              ref={documentInputRef}
              className="docx-file-input"
              type="file"
              accept=".docx,.txt,.pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,application/pdf"
              aria-label="Choose a .docx, .txt, or PDF document"
              disabled={isImportingDocument || isAddingDiagram || isExporting}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                if (file) void importDocumentFile(file)
                event.currentTarget.value = ''
              }}
            />
          </div>
          {isImportingDocument && (
            <p className="docx-import-status" role="status">
              Reading document…
            </p>
          )}
          {documentImportError && (
            <p className="writer-error" role="alert">{documentImportError}</p>
          )}
          {documentImportWarning && (
            <p className="docx-import-summary" role="status">
              {documentImportWarning}
            </p>
          )}
          {importedDocument && (
            <div className="docx-import-summary">
              <strong>{importedDocument.fileName}</strong>
              <span>{importedDocument.blocks.length} text blocks imported</span>
              <p>
                <strong>Not converted:</strong>{' '}
                {importedDocument.unsupported.images} images,{' '}
                {importedDocument.unsupported.tables} tables,{' '}
                {importedDocument.unsupported.equations} equations, and{' '}
                {importedDocument.unsupported.otherElements} other unsupported elements.
                {' '}Only headings, paragraphs, and list items are imported.
              </p>
              {importedDocument.unsupported.messages.length > 0 && (
                <ul>
                  {importedDocument.unsupported.messages.map((message, index) => (
                    <li key={`${index}-${message}`}>{message}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <label className="writer-text-label" htmlFor="handwriting-text">Your text</label>
          <textarea
            id="handwriting-text"
            value={text}
            onChange={(event) => replaceDocumentText(event.currentTarget.value)}
            rows={6}
            spellCheck={false}
          />

          <fieldset className="writer-fieldset diagram-fieldset">
            <legend>Document diagrams</legend>
            <label className="diagram-insert-position">
              <span>Insert at</span>
              <select
                value={Math.min(diagramInsertAt, documentOrder.length)}
                disabled={isAddingDiagram || isExporting}
                onChange={(event) =>
                  setDiagramInsertAt(Number(event.currentTarget.value))
                }
              >
                <option value={0}>Beginning of document</option>
                {documentOrder.map((entry, index) => {
                  if (entry.kind === 'diagram') {
                    const diagram = diagrams.find((item) => item.id === entry.id)
                    return (
                      <option key={`${entry.id}-position`} value={index + 1}>
                        After diagram: {diagram?.fileName ?? 'uploaded image'}
                      </option>
                    )
                  }
                  const textIndex = documentOrder
                    .slice(0, index + 1)
                    .filter((item) => item.kind === 'text').length - 1
                  const excerpt = (textBlocks[textIndex] ?? '')
                    .replace(/\s+/gu, ' ')
                    .slice(0, 38)
                  return (
                    <option key={`${entry.id}-position`} value={index + 1}>
                      After text block {textIndex + 1}
                      {excerpt ? `: ${excerpt}` : ''}
                    </option>
                  )
                })}
              </select>
            </label>
            <button
              className="diagram-upload-button"
              type="button"
              onClick={() => diagramInputRef.current?.click()}
              disabled={isAddingDiagram || isImportingDocument || isExporting}
            >
              {isAddingDiagram ? 'Adding diagram…' : 'Upload diagram'}
            </button>
            <input
              ref={diagramInputRef}
              className="docx-file-input"
              type="file"
              accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
              aria-label="Upload a PNG, JPEG, or WebP diagram"
              disabled={isAddingDiagram || isImportingDocument || isExporting}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                if (file) void addDiagramFile(file)
                event.currentTarget.value = ''
              }}
            />
            {diagramError && (
              <p className="writer-error" role="alert">{diagramError}</p>
            )}
            {documentOrder.flatMap((entry, index) => {
              if (entry.kind !== 'diagram') return []
              const diagram = diagrams.find((item) => item.id === entry.id)
              if (!diagram) return []
              return [
                <div className="diagram-block-control" key={diagram.id}>
                  <div className="diagram-block-heading">
                    <span title={diagram.fileName}>{diagram.fileName}</span>
                    <div>
                      <button
                        type="button"
                        aria-label={`Move ${diagram.fileName} up`}
                        disabled={index === 0 || isExporting}
                        onClick={() => moveDiagram(diagram.id, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${diagram.fileName} down`}
                        disabled={index === documentOrder.length - 1 || isExporting}
                        onClick={() => moveDiagram(diagram.id, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${diagram.fileName}`}
                        disabled={isExporting}
                        onClick={() => removeDiagram(diagram.id)}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                  <label className="diagram-width-control">
                    <span>Displayed width</span>
                    <input
                      type="range"
                      min="20"
                      max="180"
                      step="5"
                      value={diagram.widthMm}
                      aria-label={`Displayed width for ${diagram.fileName}`}
                      disabled={isExporting}
                      onChange={(event) =>
                        updateDiagramWidth(
                          diagram.id,
                          Number(event.currentTarget.value),
                        )
                      }
                    />
                    <output>{diagram.widthMm} mm</output>
                  </label>
                  <span className="diagram-aspect-note">
                    Aspect ratio preserved · {diagram.aspectRatio.toFixed(2)}:1
                  </span>
                </div>,
              ]
            })}
          </fieldset>

          <div className="writer-control-grid">
            <label className="writer-select-control">
              <span className="writer-control-label">Paper</span>
              <select
                value={settings.paper}
                onChange={(event) =>
                  updateSetting(
                    'paper',
                    event.currentTarget.value === 'plain' ? 'plain' : 'ruled',
                  )
                }
              >
                <option value="ruled">Ruled</option>
                <option value="plain">Plain white</option>
              </select>
            </label>
            <RangeControl
              label="Line spacing"
              value={settings.lineSpacingMm}
              min={5}
              max={16}
              step={0.5}
              suffix=" mm"
              onChange={(value) => updateSetting('lineSpacingMm', value)}
            />
          </div>

          <fieldset className="writer-fieldset">
            <legend>Margins · mm</legend>
            <div className="writer-margin-grid">
              {(['left', 'right', 'top', 'bottom'] as const).map((edge) => (
                <label key={edge}>
                  <span>{edge}</span>
                  <input
                    type="number"
                    min="0"
                    max="50"
                    step="1"
                    value={settings.marginsMm[edge]}
                    onChange={(event) =>
                      updateMargin(edge, Number(event.currentTarget.value))
                    }
                  />
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset className="writer-fieldset">
            <legend>Natural variation</legend>
            <div className="writer-jitter-grid">
              <RangeControl
                label="Baseline jitter"
                value={settings.baselineJitterMm}
                min={0}
                max={1}
                step={0.01}
                suffix=" mm"
                onChange={(value) => updateSetting('baselineJitterMm', value)}
              />
              <RangeControl
                label="Rotation"
                value={settings.rotationDeg}
                min={0}
                max={5}
                step={0.1}
                suffix="°"
                onChange={(value) => updateSetting('rotationDeg', value)}
              />
              <RangeControl
                label="Size jitter"
                value={settings.sizeJitterPct}
                min={0}
                max={10}
                step={1}
                suffix="%"
                onChange={(value) => updateSetting('sizeJitterPct', value)}
              />
              <RangeControl
                label="Gap jitter"
                value={settings.gapJitterPct}
                min={0}
                max={25}
                step={1}
                suffix="%"
                onChange={(value) => updateSetting('gapJitterPct', value)}
              />
            </div>
          </fieldset>

          <fieldset className="writer-fieldset realism-fieldset">
            <legend>Realism v2</legend>
            <div className="realism-preset-row" role="group" aria-label="Realism preset">
              {(Object.keys(realismPresets) as RealismPreset[]).map((preset) => (
                <button
                  type="button"
                  key={preset}
                  aria-pressed={activePreset === preset}
                  onClick={() => applyPreset(preset)}
                >
                  {preset}
                </button>
              ))}
            </div>
            <div className="realism-grid">
              <RealismControl
                label="Baseline drift"
                effect={settings.realism.baselineDrift}
                onEnabledChange={(enabled) =>
                  updateRealism('baselineDrift', { enabled })
                }
                onStrengthChange={(strength) =>
                  updateRealism('baselineDrift', { strength })
                }
              />
              <RealismControl
                label="Line slant"
                effect={settings.realism.lineSlant}
                onEnabledChange={(enabled) =>
                  updateRealism('lineSlant', { enabled })
                }
                onStrengthChange={(strength) =>
                  updateRealism('lineSlant', { strength })
                }
              />
              <RealismControl
                label="Per-word size"
                effect={settings.realism.wordSize}
                onEnabledChange={(enabled) =>
                  updateRealism('wordSize', { enabled })
                }
                onStrengthChange={(strength) =>
                  updateRealism('wordSize', { strength })
                }
              />
              <RealismControl
                label="Layout irregularity"
                effect={settings.realism.layoutIrregularity}
                onEnabledChange={(enabled) =>
                  updateRealism('layoutIrregularity', { enabled })
                }
                onStrengthChange={(strength) =>
                  updateRealism('layoutIrregularity', { strength })
                }
              />
              <RealismControl
                label="Variant choice"
                effect={settings.realism.variantChoice}
                onEnabledChange={(enabled) =>
                  updateRealism('variantChoice', { enabled })
                }
                onStrengthChange={(strength) =>
                  updateRealism('variantChoice', { strength })
                }
              />
              <RealismControl
                label="Ink texture"
                effect={settings.realism.ink}
                onEnabledChange={(enabled) =>
                  updateRealism('ink', { enabled })
                }
                onStrengthChange={(strength) =>
                  updateRealism('ink', { strength })
                }
              />
              <RealismControl
                label="Fatigue"
                effect={settings.realism.fatigue}
                onEnabledChange={(enabled) =>
                  updateRealism('fatigue', { enabled })
                }
                onStrengthChange={(strength) =>
                  updateRealism('fatigue', { strength })
                }
              />
              <RealismControl
                label="Scan filter"
                effect={settings.realism.scanFilter}
                onEnabledChange={(enabled) =>
                  updateRealism('scanFilter', { enabled })
                }
                onStrengthChange={(strength) =>
                  updateRealism('scanFilter', { strength })
                }
              />
            </div>
            <label className="writer-toggle realism-ink-variation">
              <input
                type="checkbox"
                checked={settings.realism.scanFilter.varyInkColor}
                disabled={!settings.realism.scanFilter.enabled}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    realism: {
                      ...current.realism,
                      scanFilter: {
                        ...current.realism.scanFilter,
                        varyInkColor: event.currentTarget.checked,
                      },
                    },
                  }))
                }
              />
              <span>Vary blue-black ink by word</span>
            </label>
          </fieldset>

          <fieldset className="writer-fieldset local-style-fieldset">
            <legend>Local sample profile</legend>
            <label className="writer-toggle">
              <input
                type="checkbox"
                checked={settings.localStyleProfile.enabled}
                onChange={(event) =>
                  updateLocalStyleProfile('enabled', event.currentTarget.checked)
                }
              />
              <span>Use approved handwriting measurements</span>
            </label>
            <p className="local-style-note">
              Heuristic profile from 3 lines: about{' '}
              {APPROVED_SAMPLE_MEASUREMENTS.slantDeg.toFixed(1)}° right slant,
              {' '}{APPROVED_SAMPLE_MEASUREMENTS.averageInkBandHeightPx}px ink
              height, {Math.round(APPROVED_SAMPLE_MEASUREMENTS.strokeWidthRatio * 100)}%
              stroke-to-height, and{' '}
              {APPROVED_SAMPLE_MEASUREMENTS.wordGapToCharacterAdvance.toFixed(1)}×
              word gaps. Your adjustable lowercase height target is {(
                settings.lineSpacingMm *
                settings.localStyleProfile.lowercaseHeightRatio
              ).toFixed(1)} mm at the current {settings.lineSpacingMm} mm line
              spacing. Tall and descending glyphs can cap the rendered size to
              preserve room inside each line.
            </p>
            {settings.localStyleProfile.enabled && (
              <>
                <button
                  className="sample-lines-button"
                  type="button"
                  disabled={glyphs.length === 0}
                  onClick={() => {
                    setCalibrationMessage('')
                    void calibrateLocalGlyphs(glyphs)
                      .then(({ slantDeg, glyphsMeasured }) => {
                        updateLocalStyleProfile('slantDeg', slantDeg)
                        setCalibrationMessage(
                          `Updated slant from ${glyphsMeasured} saved lowercase glyphs. This runs on this device.`,
                        )
                      })
                      .catch((error: unknown) => {
                        setCalibrationMessage(
                          error instanceof Error
                            ? error.message
                            : 'Could not calibrate from the saved scans.',
                        )
                      })
                  }}
                >
                  Calibrate from saved lowercase scans
                </button>
                {calibrationMessage && (
                  <p className="local-style-note" role="status">
                    {calibrationMessage}
                  </p>
                )}
                <div className="writer-style-profile-grid">
                  <RangeControl
                    label="Lowercase height"
                    value={settings.localStyleProfile.lowercaseHeightRatio * 100}
                    min={30}
                    max={55}
                    step={1}
                    suffix={`% · ${(settings.lineSpacingMm * settings.localStyleProfile.lowercaseHeightRatio).toFixed(1)} mm`}
                    onChange={(value) =>
                      updateLocalStyleProfile('lowercaseHeightRatio', value / 100)
                    }
                  />
                  <RangeControl
                    label="Right slant"
                    value={settings.localStyleProfile.slantDeg}
                    min={0}
                    max={12}
                    step={0.1}
                    suffix="°"
                    onChange={(value) =>
                      updateLocalStyleProfile('slantDeg', value)
                    }
                  />
                  <RangeControl
                    label="Word spacing"
                    value={settings.localStyleProfile.wordSpacingMultiplier}
                    min={0.5}
                    max={1.5}
                    step={0.01}
                    suffix="×"
                    onChange={(value) =>
                      updateLocalStyleProfile('wordSpacingMultiplier', value)
                    }
                  />
                  <RangeControl
                    label="Baseline variation"
                    value={settings.localStyleProfile.baselineDriftRatio * 100}
                    min={0}
                    max={10}
                    step={0.1}
                    suffix="% of letter height"
                    onChange={(value) =>
                      updateLocalStyleProfile('baselineDriftRatio', value / 100)
                    }
                  />
                  <RangeControl
                    label="Size variation"
                    value={settings.localStyleProfile.wordSizeVariationPct}
                    min={0}
                    max={10}
                    step={0.1}
                    suffix="%"
                    onChange={(value) =>
                      updateLocalStyleProfile('wordSizeVariationPct', value)
                    }
                  />
                  <RangeControl
                    label="Ink spread"
                    value={settings.localStyleProfile.inkSpreadRatio * 100}
                    min={0}
                    max={4}
                    step={0.1}
                    suffix="% of letter height"
                    onChange={(value) =>
                      updateLocalStyleProfile('inkSpreadRatio', value / 100)
                    }
                  />
                </div>
                <button
                  className="sample-lines-button"
                  type="button"
                  onClick={() => {
                    setImportedDocument(null)
                    updateLocalStyleProfile('enabled', true)
                    replaceDocumentText(APPROVED_SAMPLE_TEXT)
                    setRequestedPage(0)
                  }}
                >
                  Preview the three approved lines
                </button>
              </>
            )}
          </fieldset>

          <fieldset className="writer-fieldset">
            <legend>Spacing</legend>
            <div className="writer-toggle-grid">
              <label className="writer-toggle">
                <input
                  type="checkbox"
                  checked={settings.smartSpacing}
                  onChange={(event) =>
                    updateSetting('smartSpacing', event.currentTarget.checked)
                  }
                />
                <span>Smart spacing</span>
              </label>
              <label className="writer-toggle">
                <input
                  type="checkbox"
                  checked={settings.autoFit}
                  onChange={(event) =>
                    updateSetting('autoFit', event.currentTarget.checked)
                  }
                />
                <span>Auto-fit</span>
              </label>
              <label className="writer-toggle">
                <input
                  type="checkbox"
                  checked={settings.showGlyphBoxes}
                  onChange={(event) =>
                    updateSetting('showGlyphBoxes', event.currentTarget.checked)
                  }
                />
                <span>Show glyph boxes</span>
              </label>
            </div>
          </fieldset>

          <div className="writer-control-grid writer-final-controls">
            <RangeControl
              label="Size scale"
              value={settings.sizeScale}
              min={0.7}
              max={1.4}
              step={0.01}
              suffix="×"
              onChange={(value) => updateSetting('sizeScale', value)}
            />
            <RangeControl
              label="Word space"
              value={settings.wordSpaceScale}
              min={0.8}
              max={2.5}
              step={0.1}
              suffix="× n"
              onChange={(value) => updateSetting('wordSpaceScale', value)}
            />
            <label className="writer-range">
              <span className="writer-control-label">
                Side gap <strong>{settings.sideGapMm.toFixed(1)} mm</strong>
              </span>
              <input
                type="range"
                min="0.2"
                max="1.5"
                step="0.1"
                value={settings.sideGapMm}
                onChange={(event) =>
                  updateSetting('sideGapMm', Number(event.currentTarget.value))
                }
              />
            </label>
          </div>

          <div className="writer-color-row">
            <label htmlFor="ink-color">Ink colour</label>
            <input
              id="ink-color"
              type="color"
              value={settings.inkColor}
              onChange={(event) => updateSetting('inkColor', event.currentTarget.value)}
            />
            <span>{settings.inkColor.toUpperCase()}</span>
          </div>
          <button className="reseed-button" type="button" onClick={reseed}>
            <svg aria-hidden="true" viewBox="0 0 20 20" fill="none">
              <path d="M16.5 8A6.5 6.5 0 0 0 5 4.5L3.5 6M3.5 6V2.8M3.5 6h3.2M3.5 12A6.5 6.5 0 0 0 15 15.5l1.5-1.5m0 0v3.2m0-3.2h-3.2" />
            </svg>
            Reseed
          </button>
        </aside>

        <section className="writer-preview" aria-label="Handwriting preview">
          <div className="writer-preview-heading">
            <div>
              <p className="section-eyebrow">LIVE PREVIEW · A4</p>
              <h2>{isRendering ? 'Updating…' : 'Your page'}</h2>
            </div>
            <div className="writer-preview-actions">
              <button
                className="export-preview-button"
                type="button"
                onClick={() => void downloadPreviewPdf()}
                disabled={
                  isExporting ||
                  isAddingDiagram ||
                  isImportingDocument ||
                  isRendering ||
                  renderedPages.length === 0
                }
              >
                {isExporting
                  ? 'Exporting…'
                  : importedDocument
                    ? 'Export PDF'
                    : 'Download PDF'}
              </button>
              <div className="writer-page-navigation">
                <button
                  type="button"
                  aria-label="Previous page"
                  disabled={pageIndex <= 0}
                  onClick={() => setRequestedPage(Math.max(0, pageIndex - 1))}
                >
                  ‹
                </button>
                <span>Page {pageIndex + 1} of {Math.max(renderedPages.length, 1)}</span>
                <button
                  type="button"
                  aria-label="Next page"
                  disabled={pageIndex >= renderedPages.length - 1}
                  onClick={() =>
                    setRequestedPage(Math.min(renderedPages.length - 1, pageIndex + 1))
                  }
                >
                  ›
                </button>
              </div>
            </div>
          </div>
          {isExporting && exportProgress && (
            <div className="writer-export-progress" role="status">
              <progress
                value={exportProgress.currentPage}
                max={Math.max(exportProgress.totalPages, 1)}
              />
              <span>{exportProgress.message}</span>
            </div>
          )}
          {exportError && <p className="writer-error" role="alert">{exportError}</p>}

          {glyphLoadError ? (
            <p className="writer-error" role="alert">{glyphLoadError}</p>
          ) : renderError ? (
            <p className="writer-error" role="alert">{renderError}</p>
          ) : visiblePage ? (
            <div className="writer-paper">
              <PageCanvas source={visiblePage} />
            </div>
          ) : (
            <div className="writer-empty-page">
              {glyphsLoaded ? 'Preparing your page…' : 'Loading your glyph library…'}
            </div>
          )}

          {missingCharacterCounts.length > 0 && (
            <p className="missing-characters">
              <strong>Missing characters:</strong>{' '}
              {missingCharacterCounts.map(({ character, count }) => (
                <code key={character}>{character} × {count}</code>
              ))}
            </p>
          )}
          {glyphsLoaded && usableGlyphCount === 0 && (
            <p className="writer-no-glyphs">
              Scan a stencil sheet first to add handwriting to your glyph library.
            </p>
          )}
        </section>
      </div>
    </section>
  )
}

export default WriterPage
