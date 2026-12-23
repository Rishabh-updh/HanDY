import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
} from 'react'
import {
  loadAllStoredGlyphs,
  subscribeToGlyphLibraryChanges,
} from './lib/glyphDatabase'
import {
  renderPage,
  type GlyphSourceMix,
  type HandwritingSettings,
  type HandwritingContentBlock,
  type RealismEffect,
  type RealismSettings,
} from './lib/renderHandwriting'
import {
  DEFAULT_PEN_PAPER_SETTINGS,
  PEN_PRESETS,
  type PenPaperSettings,
  type PenPreset,
} from './lib/penPaper'
import type { DocxImportResult } from './lib/importDocx'
import type { ExtractedGlyph } from './lib/scanStencil'
import { calibrateLocalGlyphs } from './lib/localGlyphCalibration'
import { measureGlyphMetrics, type GlyphMetrics } from './lib/glyphMetrics'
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
  gridSizeMm: 6.73,
  sourceMix: 'blended',
  lineSpacingMm: 8,
  marginsMm: { left: 20, right: 10, top: 20, bottom: 15 },
  wordGapXHeight: 3,
  letterGapXHeight: 0.3,
  smartSpacing: true,
  autoFit: true,
  showGlyphBoxes: false,
  baselineWobbleXHeight: 0.12,
  rotationDeg: 1.5,
  sizeJitterPct: 0,
  sizeScale: 1,
  inkWeightMm: 0,
  physicalCalibration: null,
  inkColor: '#1a1f3a',
  penPaper: { ...DEFAULT_PEN_PAPER_SETTINGS },
  localStyleProfile: { ...APPROVED_LOCAL_STYLE_PROFILE },
  realism: {
    baselineDrift: { enabled: true, strength: 1 },
    lineSlant: { enabled: true, strength: 0 },
    wordSize: { enabled: true, strength: 1 },
    layoutIrregularity: { enabled: true, strength: 1 },
    variantChoice: { enabled: true, strength: 1 },
    ink: { enabled: true, strength: 1 },
    fatigue: { enabled: false, strength: 1 },
    correlation: { enabled: true, strength: 1 },
    scanFilter: { enabled: true, strength: 1, varyInkColor: true },
  },
}

type RealismPreset = 'Neat' | 'Normal' | 'Rushed'
type PenPaperEffectKey = Exclude<
  keyof PenPaperSettings,
  'enabled' | 'preset' | 'lineWidthMm'
>

const realismPresets: Record<
  RealismPreset,
  {
    paper?: HandwritingSettings['paper']
    baselineWobbleXHeight: number
    rotationDeg: number
    sizeJitterPct: number
    strengths: Omit<RealismSettings, 'fatigue' | 'scanFilter'>
  }
> = {
  Neat: {
    paper: 'grid',
    baselineWobbleXHeight: 0.06,
    rotationDeg: 0.7,
    sizeJitterPct: 0,
    strengths: {
      baselineDrift: { enabled: true, strength: 0.55 },
      lineSlant: { enabled: true, strength: 0.55 },
      wordSize: { enabled: true, strength: 0.55 },
      layoutIrregularity: { enabled: true, strength: 0.5 },
      variantChoice: { enabled: true, strength: 1 },
      ink: { enabled: true, strength: 0.65 },
      correlation: { enabled: true, strength: 0.6 },
    },
  },
  Normal: {
    paper: 'grid',
    baselineWobbleXHeight: 0.12,
    rotationDeg: 1.5,
    sizeJitterPct: 0,
    strengths: {
      baselineDrift: { enabled: true, strength: 1 },
      lineSlant: { enabled: true, strength: 1 },
      wordSize: { enabled: true, strength: 1 },
      layoutIrregularity: { enabled: true, strength: 1 },
      variantChoice: { enabled: true, strength: 1 },
      ink: { enabled: true, strength: 1 },
      correlation: { enabled: true, strength: 1 },
    },
  },
  Rushed: {
    baselineWobbleXHeight: 0.2,
    rotationDeg: 2.5,
    sizeJitterPct: 1.5,
    strengths: {
      baselineDrift: { enabled: true, strength: 1.7 },
      lineSlant: { enabled: true, strength: 1.5 },
      wordSize: { enabled: true, strength: 1.65 },
      layoutIrregularity: { enabled: true, strength: 1.6 },
      variantChoice: { enabled: true, strength: 1 },
      ink: { enabled: true, strength: 1.35 },
      correlation: { enabled: true, strength: 1.5 },
    },
  },
}

function messageFromError(error: unknown) {
  return error instanceof Error ? error.message : 'Could not render the handwriting preview.'
}

function formatMetricSpread(metric: GlyphMetrics['xHeight']) {
  if (metric.count === 0) return '—'
  return `${metric.medianMm.toFixed(2)} mm median · Q1 ${metric.lowerQuartileMm.toFixed(2)} / Q3 ${metric.upperQuartileMm.toFixed(2)} mm · ${metric.count} variants`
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
  displayValue,
  min,
  max,
  step,
  suffix,
  onChange,
}: {
  label: string
  value: number
  displayValue?: string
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
        <strong>{displayValue ?? value}{suffix}</strong>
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
  min = 0,
  max = 2,
  step = 0.05,
  percentScale = 100,
}: {
  label: string
  effect: RealismEffect
  onEnabledChange: (enabled: boolean) => void
  onStrengthChange: (strength: number) => void
  min?: number
  max?: number
  step?: number
  percentScale?: number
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
        {Math.round(effect.strength * percentScale)}%
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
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

function cropPageToInk(page: HTMLCanvasElement) {
  const context = page.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('Could not inspect the handwriting comparison.')
  const pixels = context.getImageData(0, 0, page.width, page.height)
  let left = page.width
  let top = page.height
  let right = -1
  let bottom = -1
  for (let y = 0; y < page.height; y += 1) {
    for (let x = 0; x < page.width; x += 1) {
      const offset = (y * page.width + x) * 4
      const brightness =
        ((pixels.data[offset] ?? 255) +
          (pixels.data[offset + 1] ?? 255) +
          (pixels.data[offset + 2] ?? 255)) /
        3
      if (brightness >= 190) continue
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x)
      bottom = Math.max(bottom, y)
    }
  }
  if (right < left || bottom < top) return page

  const padding = 18
  const x = Math.max(0, left - padding)
  const y = Math.max(0, top - padding)
  const width = Math.min(page.width - x, right - left + padding * 2)
  const height = Math.min(page.height - y, bottom - top + padding * 2)
  const crop = document.createElement('canvas')
  crop.width = width
  crop.height = height
  const cropContext = crop.getContext('2d')
  if (!cropContext) throw new Error('Could not create the handwriting comparison.')
  cropContext.drawImage(page, x, y, width, height, 0, 0, width, height)
  return crop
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
  const [glyphMetrics, setGlyphMetrics] = useState<GlyphMetrics | null>(null)
  const [glyphMetricsError, setGlyphMetricsError] = useState('')
  const [realHeightInput, setRealHeightInput] = useState('')
  const [notebookSpacingInput, setNotebookSpacingInput] = useState('8')
  const [realStrokeWidthInput, setRealStrokeWidthInput] = useState('')
  const [physicalCalibrationMessage, setPhysicalCalibrationMessage] = useState('')
  const [calibrationComparison, setCalibrationComparison] = useState<{
    before: HTMLCanvasElement[]
    after: HTMLCanvasElement[]
  } | null>(null)
  const [isComparingCalibration, setIsComparingCalibration] = useState(false)
  const [penPaperComparison, setPenPaperComparison] = useState<{
    off: HTMLCanvasElement
    on: HTMLCanvasElement
    settings: HandwritingSettings
    glyphs: ExtractedGlyph[]
    glyphMetrics: GlyphMetrics | null
    seed: number
    paragraph: string
  } | null>(null)
  const [isComparingPenPaper, setIsComparingPenPaper] = useState(false)
  const [penPaperCompareError, setPenPaperCompareError] = useState('')
  const [exportResolutionDpi, setExportResolutionDpi] = useState<200 | 300>(200)
  const [renderError, setRenderError] = useState('')
  const [exportError, setExportError] = useState('')
  const [isExporting, setIsExporting] = useState(false)
  const [isRendering, setIsRendering] = useState(false)
  const [renderedPages, setRenderedPages] = useState<HTMLCanvasElement[]>([])
  const [renderedPageCount, setRenderedPageCount] = useState(0)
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
  const currentParagraph = useMemo(
    () => textBlocks.find((block) => block.trim())?.trim() ?? '',
    [textBlocks],
  )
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
    const reloadGlyphs = () => {
      void loadAllStoredGlyphs()
        .then((storedGlyphs) => {
          if (!active) return
          if (storedGlyphs.length === 0) {
            setGlyphMetrics(null)
            setGlyphMetricsError('')
          }
          setGlyphs(storedGlyphs)
          setGlyphLoadError('')
          setGlyphsLoaded(true)
        })
        .catch((error: unknown) => {
          if (!active) return
          setGlyphLoadError(messageFromError(error))
          setGlyphsLoaded(true)
        })
    }
    reloadGlyphs()
    const unsubscribe = subscribeToGlyphLibraryChanges(reloadGlyphs)

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    let active = true
    if (glyphs.length === 0) {
      return () => {
        active = false
      }
    }

    void measureGlyphMetrics(glyphs)
      .then((metrics) => {
        if (!active) return
        setGlyphMetrics(metrics)
        setGlyphMetricsError('')
        if (metrics.xHeightVariationPct !== null) {
          const defaultVariation = Math.max(
            1,
            Math.min(6, metrics.xHeightVariationPct),
          )
          setSettings((current) => ({
            ...current,
            localStyleProfile: {
              ...current.localStyleProfile,
              wordSizeVariationPct: defaultVariation,
            },
          }))
        }
      })
      .catch((error: unknown) => {
        if (!active) return
        setGlyphMetrics(null)
        setGlyphMetricsError(messageFromError(error))
      })

    return () => {
      active = false
    }
  }, [glyphs])

  useEffect(() => {
    if (!glyphsLoaded || glyphLoadError) return
    let active = true
    const timer = window.setTimeout(() => {
      setIsRendering(true)
      void renderPage(renderContent, settings, glyphs, seed, {
        glyphMetrics,
        pageIndexes: [requestedPage],
      })
        .then((result) => {
          if (!active) return
          setRenderedPages(result.pages)
          setRenderedPageCount(result.pageCount)
          setMissingCharacters(result.missingCharacters)
          if (requestedPage >= result.pageCount) {
            setRequestedPage(Math.max(0, result.pageCount - 1))
          }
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
  }, [
    renderContent,
    settings,
    glyphs,
    glyphMetrics,
    seed,
    requestedPage,
    glyphsLoaded,
    glyphLoadError,
  ])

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
  const pageIndex = Math.min(
    requestedPage,
    Math.max(renderedPageCount - 1, 0),
  )
  const visiblePage = renderedPages[0]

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

  function applyPhysicalCalibration() {
    setPhysicalCalibrationMessage('')
    const metrics = glyphMetrics
    const realHeightMm = Number(realHeightInput)
    const lineSpacingMm = Number(notebookSpacingInput)
    const requestedStrokeWidthMm = Number(realStrokeWidthInput)
    if (
      !Number.isFinite(realHeightMm) ||
      realHeightMm <= 0 ||
      !Number.isFinite(lineSpacingMm) ||
      lineSpacingMm <= 0 ||
      (realStrokeWidthInput !== '' &&
        (!Number.isFinite(requestedStrokeWidthMm) ||
          requestedStrokeWidthMm <= 0))
    ) {
      setPhysicalCalibrationMessage(
        'Enter a positive lowercase height and line spacing, and a positive stroke width if provided.',
      )
      return
    }
    if (!metrics || metrics.xHeight.medianMm <= 0) {
      setPhysicalCalibrationMessage(
        'Save at least one usable lowercase x-height glyph before calibrating.',
      )
      return
    }

    const measuredXHeight = metrics.xHeight.medianMm
    const requestedScale = realHeightMm / measuredXHeight
    const maximumScale =
      metrics.fullEnvelopeHeightMm > 0
        ? (lineSpacingMm * 0.9) / metrics.fullEnvelopeHeightMm
        : Number.POSITIVE_INFINITY
    const appliedSizeScale = Math.min(requestedScale, maximumScale)
    const appliedHeightMm = appliedSizeScale * measuredXHeight
    const lowercaseHeightRatio = appliedHeightMm / lineSpacingMm
    let inkWeightMm = 0
    let strokeWidthCapHit = false
    const strokeWidthUnavailable =
      realStrokeWidthInput !== '' && metrics.averageStrokeWidthMm === null
    if (realStrokeWidthInput !== '' && metrics.averageStrokeWidthMm !== null) {
      const currentStrokeWidthMm =
        metrics.averageStrokeWidthMm * appliedSizeScale +
        (settings.localStyleProfile.enabled
          ? 2 * appliedHeightMm * settings.localStyleProfile.inkSpreadRatio
          : 0)
      inkWeightMm = Math.max(
        -0.3,
        Math.min(0, (requestedStrokeWidthMm - currentStrokeWidthMm) / 2),
      )
      strokeWidthCapHit = currentStrokeWidthMm - requestedStrokeWidthMm > 0.6
    }

    setSettings((current) => ({
      ...current,
      lineSpacingMm,
      sizeScale: appliedSizeScale,
      inkWeightMm,
      physicalCalibration: {
        realLowercaseHeightMm: appliedHeightMm,
        measuredMedianXHeightMm: measuredXHeight,
        appliedSizeScale,
      },
      localStyleProfile: {
        ...current.localStyleProfile,
        lowercaseHeightRatio,
        wordSizeVariationPct:
          metrics.xHeightVariationPct === null
            ? current.localStyleProfile.wordSizeVariationPct
            : Math.max(1, Math.min(6, metrics.xHeightVariationPct)),
      },
    }))
    const capHit = appliedSizeScale < requestedScale
    const messages = [
      capHit
        ? `Scale capped to keep the full glyph envelope within 90% of the line spacing; effective lowercase height is ${appliedHeightMm.toFixed(2)} mm.`
        : `Applied ${appliedHeightMm.toFixed(2)} mm lowercase height at ${lineSpacingMm} mm line spacing.`,
    ]
    if (strokeWidthCapHit) {
      messages.push('Ink erosion reached its −0.3 mm limit before matching the requested stroke width.')
    }
    if (strokeWidthUnavailable) {
      messages.push('Stroke width could not be measured from the saved alpha masks, so no stroke-width correction was applied.')
    }
    setPhysicalCalibrationMessage(messages.join(' '))
    setCalibrationComparison(null)
  }

  async function comparePhysicalCalibration() {
    if (!settings.physicalCalibration) return
    setIsComparingCalibration(true)
    try {
      const beforeSettings: HandwritingSettings = {
        ...settings,
        sizeScale: 1,
        inkWeightMm: 0,
        physicalCalibration: null,
        localStyleProfile: {
          ...settings.localStyleProfile,
          lowercaseHeightRatio: APPROVED_LOCAL_STYLE_PROFILE.lowercaseHeightRatio,
        },
      }
      const [before, after] = await Promise.all([
        renderPage(APPROVED_SAMPLE_TEXT, beforeSettings, glyphs, seed, {
          glyphMetrics,
        }),
        renderPage(APPROVED_SAMPLE_TEXT, settings, glyphs, seed, {
          glyphMetrics,
        }),
      ])
      setCalibrationComparison({
        before: before.pages,
        after: after.pages,
      })
    } catch (error) {
      setPhysicalCalibrationMessage(messageFromError(error))
    } finally {
      setIsComparingCalibration(false)
    }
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

  function updatePenPaperEffect<Key extends PenPaperEffectKey>(
    key: Key,
    patch: Partial<PenPaperSettings[Key]>,
  ) {
    setSettings((current) => ({
      ...current,
      penPaper: {
        ...current.penPaper,
        [key]: {
          ...current.penPaper[key],
          ...patch,
        },
      },
    }))
  }

  function applyPenPreset(preset: PenPreset) {
    const config = PEN_PRESETS[preset]
    setSettings((current) => ({
      ...current,
      penPaper: {
        ...current.penPaper,
        preset,
        lineWidthMm: config.lineWidthMm,
        widthVariation: {
          ...current.penPaper.widthVariation,
          strength: config.widthVariationStrength,
        },
      },
    }))
  }

  async function comparePenPaper() {
    const paragraph = currentParagraph
    if (!paragraph) return
    setPenPaperCompareError('')
    setIsComparingPenPaper(true)
    try {
      const [withoutLayer, withLayer] = await Promise.all([
        renderPage(
          paragraph,
          { ...settings, penPaper: { ...settings.penPaper, enabled: false } },
          glyphs,
          seed,
          { glyphMetrics, pageIndexes: [0] },
        ),
        renderPage(
          paragraph,
          { ...settings, penPaper: { ...settings.penPaper, enabled: true } },
          glyphs,
          seed,
          { glyphMetrics, pageIndexes: [0] },
        ),
      ])
      const offPage = withoutLayer.pages[0]
      const onPage = withLayer.pages[0]
      if (!offPage || !onPage) {
        throw new Error('The paragraph could not be rendered for comparison.')
      }
      setPenPaperComparison({
        off: cropPageToInk(offPage),
        on: cropPageToInk(onPage),
        settings,
        glyphs,
        glyphMetrics,
        seed,
        paragraph,
      })
    } catch (error) {
      setPenPaperCompareError(messageFromError(error))
    } finally {
      setIsComparingPenPaper(false)
    }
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
    setSettings((current) => {
      const nextPaper = config.paper ?? current.paper
      return {
        ...current,
        paper: nextPaper,
        lineSpacingMm:
          nextPaper === 'grid' ? current.gridSizeMm : current.lineSpacingMm,
        baselineWobbleXHeight: config.baselineWobbleXHeight,
        rotationDeg: config.rotationDeg,
        sizeJitterPct: config.sizeJitterPct,
        realism: {
          ...current.realism,
          ...config.strengths,
          fatigue: { enabled: false, strength: 1 },
          scanFilter: { enabled: true, strength: 1, varyInkColor: true },
        },
      }
    })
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
      totalPages: renderedPageCount,
      message: `Preparing ${exportResolutionDpi} dpi PDF…`,
    })
    try {
      const { PDFDocument } = await import('pdf-lib')
      const pdf = await PDFDocument.create()
      await renderPage(renderContent, settings, glyphs, seed, {
        pixelsPerMm: exportResolutionDpi / 25.4,
        collectPages: false,
        glyphMetrics,
        onPageRendered: async (canvas, pageIndex, pageCount) => {
          setExportProgress({
            currentPage: pageIndex,
            totalPages: pageCount,
            message: `Rendering and encoding page ${pageIndex + 1} of ${pageCount}…`,
          })
          const jpegBlob = await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob(
              (blob) => {
                if (blob) resolve(blob)
                else reject(new Error('Could not encode the handwriting page.'))
              },
              'image/jpeg',
              0.96,
            )
          })
          const image = await pdf.embedJpg(await jpegBlob.arrayBuffer())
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
            currentPage: pageIndex + 1,
            totalPages: pageCount,
            message: `Added page ${pageIndex + 1} of ${pageCount}.`,
          })
        },
      })

      setExportProgress({
        currentPage: renderedPageCount,
        totalPages: renderedPageCount,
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

          <div className="writer-quick-controls">
            <div className="writer-control-grid">
              <label className="writer-select-control">
                <span className="writer-control-label">Paper</span>
                <select
                  value={settings.paper}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    const nextPaper: HandwritingSettings['paper'] =
                      value === 'plain' || value === 'grid' ? value : 'ruled'
                    setSettings((current) => ({
                      ...current,
                      paper: nextPaper,
                      lineSpacingMm:
                        nextPaper === 'grid'
                          ? current.gridSizeMm
                          : current.paper === 'grid'
                            ? 8
                            : current.lineSpacingMm,
                    }))
                  }}
                >
                  <option value="ruled">Ruled</option>
                  <option value="grid">Grid ({settings.gridSizeMm} mm)</option>
                  <option value="plain">Plain white</option>
                </select>
              </label>
              <label className="writer-select-control">
                <span className="writer-control-label">Pen</span>
                <select
                  value={settings.penPaper.preset}
                  onChange={(event) => {
                    const preset = event.currentTarget.value as PenPreset
                    setSettings((current) => ({
                      ...current,
                      penPaper: {
                        ...current.penPaper,
                        enabled: true,
                        preset,
                        lineWidthMm: PEN_PRESETS[preset].lineWidthMm,
                        widthVariation: {
                          ...current.penPaper.widthVariation,
                          strength: PEN_PRESETS[preset].widthVariationStrength,
                        },
                      },
                    }))
                  }}
                >
                  {(Object.keys(PEN_PRESETS) as PenPreset[]).map((preset) => (
                    <option key={preset} value={preset}>
                      {preset}
                    </option>
                  ))}
                </select>
              </label>
              <label className="writer-select-control writer-quick-span">
                <span className="writer-control-label">Source mix</span>
                <select
                  value={settings.sourceMix}
                  onChange={(event) =>
                    updateSetting(
                      'sourceMix',
                      event.currentTarget.value as GlyphSourceMix,
                    )
                  }
                >
                  <option value="blended">Blended (stencil + notes)</option>
                  <option value="stencil">Stencil only</option>
                  <option value="notes">Notes only (stencil fallback)</option>
                </select>
              </label>
            </div>
            <div className="writer-quick-style-row">
              <span className="writer-control-label">Style</span>
              <div className="realism-preset-row" role="group" aria-label="Style preset">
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
            </div>
            <button className="reseed-button" type="button" onClick={reseed}>
              <svg aria-hidden="true" viewBox="0 0 20 20" fill="none">
                <path d="M16.5 8A6.5 6.5 0 0 0 5 4.5L3.5 6M3.5 6V2.8M3.5 6h3.2M3.5 12A6.5 6.5 0 0 0 15 15.5l1.5-1.5m0 0v3.2m0-3.2h-3.2" />
              </svg>
              Reseed
            </button>
          </div>

          <details className="writer-advanced-controls">
            <summary>Advanced settings</summary>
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
            <RangeControl
              label="Line spacing"
              value={settings.lineSpacingMm}
              min={5}
              max={16}
              step={0.5}
              suffix=" mm"
              onChange={(value) => updateSetting('lineSpacingMm', value)}
            />
            {settings.paper === 'grid' && (
              <RangeControl
                label="Grid square size"
                value={settings.gridSizeMm}
                displayValue={settings.gridSizeMm.toFixed(2)}
                min={3}
                max={12}
                step={0.01}
                suffix=" mm"
                onChange={(value) =>
                  setSettings((current) => ({
                    ...current,
                    gridSizeMm: value,
                    lineSpacingMm: value,
                  }))
                }
              />
            )}
          </div>

          <fieldset className="writer-fieldset physical-calibration-fieldset">
            <legend>Calibrate to my real handwriting</legend>
            <p className="local-style-note">
              Measurements use every saved glyph variant. Calibration scales
              the existing images only while rendering; stored glyphs are not
              changed.
            </p>
            {glyphMetricsError && (
              <p className="writer-error" role="alert">{glyphMetricsError}</p>
            )}
            {glyphMetrics ? (
              <dl className="glyph-metrics-list">
                <div>
                  <dt>Lowercase x-height</dt>
                  <dd>{formatMetricSpread(glyphMetrics.xHeight)}</dd>
                </div>
                <div>
                  <dt>Ascender height</dt>
                  <dd>{formatMetricSpread(glyphMetrics.ascenderHeight)}</dd>
                </div>
                <div>
                  <dt>Capital height</dt>
                  <dd>{formatMetricSpread(glyphMetrics.capitalHeight)}</dd>
                </div>
                <div>
                  <dt>Descender depth</dt>
                  <dd>{formatMetricSpread(glyphMetrics.descenderDepth)}</dd>
                </div>
                <div>
                  <dt>Average stroke width</dt>
                  <dd>
                    {glyphMetrics.averageStrokeWidthMm === null
                      ? '—'
                      : `${glyphMetrics.averageStrokeWidthMm.toFixed(2)} mm`}
                  </dd>
                </div>
                <div>
                  <dt>X-height variation (IQR)</dt>
                  <dd>
                    {glyphMetrics.xHeightVariationPct === null
                      ? '—'
                      : `${glyphMetrics.xHeightVariationPct.toFixed(1)}%`}
                  </dd>
                </div>
              </dl>
            ) : (
              !glyphMetricsError && (
                <p className="local-style-note">
                  {glyphsLoaded
                    ? 'Save lowercase, ascender, capital, and descender glyphs to measure your library.'
                    : 'Loading saved handwriting measurements…'}
                </p>
              )
            )}
            <div className="calibration-input-grid">
              <label>
                <span>My real lowercase height (mm)</span>
                <input
                  type="number"
                  min="0.1"
                  max="30"
                  step="0.1"
                  value={realHeightInput}
                  onChange={(event) => setRealHeightInput(event.currentTarget.value)}
                />
              </label>
              <label>
                <span>Notebook line spacing (mm)</span>
                <input
                  type="number"
                  min="1"
                  max="30"
                  step="0.5"
                  value={notebookSpacingInput}
                  onChange={(event) => setNotebookSpacingInput(event.currentTarget.value)}
                />
              </label>
              <label>
                <span>My real stroke width (mm) · optional</span>
                <input
                  type="number"
                  min="0.01"
                  max="5"
                  step="0.01"
                  value={realStrokeWidthInput}
                  onChange={(event) => setRealStrokeWidthInput(event.currentTarget.value)}
                />
              </label>
            </div>
            <RangeControl
              label="Ink weight"
              value={settings.inkWeightMm}
              min={-0.3}
              max={0.3}
              step={0.01}
              suffix=" mm"
              onChange={(value) => updateSetting('inkWeightMm', value)}
            />
            <button
              className="sample-lines-button"
              type="button"
              disabled={
                !glyphMetrics ||
                glyphMetrics.xHeight.count === 0 ||
                realHeightInput === ''
              }
              onClick={applyPhysicalCalibration}
            >
              Apply
            </button>
            {physicalCalibrationMessage && (
              <p className="local-style-note" role="status">
                {physicalCalibrationMessage}
              </p>
            )}
            {settings.physicalCalibration && (
              <p className="local-style-note">
                Calibrated lowercase target: {settings.physicalCalibration.realLowercaseHeightMm.toFixed(2)} mm
                {' '}({settings.localStyleProfile.lowercaseHeightRatio.toFixed(3)}× line spacing).
              </p>
            )}
          </fieldset>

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
                label="Baseline wobble (× x-height)"
                value={settings.baselineWobbleXHeight}
                displayValue={settings.baselineWobbleXHeight.toFixed(2)}
                min={0}
                max={0.5}
                step={0.01}
                suffix=""
                onChange={(value) => updateSetting('baselineWobbleXHeight', value)}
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
                label="Correlated drift"
                effect={settings.realism.correlation}
                onEnabledChange={(enabled) =>
                  updateRealism('correlation', { enabled })
                }
                onStrengthChange={(strength) =>
                  updateRealism('correlation', { strength })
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
                disabled={
                  !settings.realism.scanFilter.enabled ||
                  settings.penPaper.enabled
                }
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

          <fieldset className="writer-fieldset pen-paper-fieldset">
            <legend>Pen &amp; Paper</legend>
            <label className="writer-toggle">
              <input
                type="checkbox"
                checked={settings.penPaper.enabled}
                onChange={(event) =>
                  setSettings((current) => ({
                    ...current,
                    penPaper: {
                      ...current.penPaper,
                      enabled: event.currentTarget.checked,
                    },
                  }))
                }
              />
              <span>Enable the Pen &amp; Paper realism layer</span>
            </label>
            <p className="local-style-note">
              Each glyph gets deterministic pressure, edge, wobble, and shape
              treatment. Saved scans remain unchanged.
            </p>
            <p className="local-style-note">
              The selected pen preset supplies the ink palette while enabled;
              the existing ink colour and per-word tint apply when this layer is off.
            </p>
            <div className="realism-preset-row" role="group" aria-label="Pen preset">
              {(Object.keys(PEN_PRESETS) as PenPreset[]).map((preset) => (
                <button
                  type="button"
                  key={preset}
                  aria-pressed={settings.penPaper.preset === preset}
                  disabled={!settings.penPaper.enabled}
                  onClick={() => applyPenPreset(preset)}
                >
                  {preset}
                </button>
              ))}
            </div>
            <div className="realism-grid">
              <RealismControl
                label="Stroke width target"
                effect={settings.penPaper.strokeWidth}
                onEnabledChange={(enabled) =>
                  updatePenPaperEffect('strokeWidth', { enabled })
                }
                onStrengthChange={(strength) =>
                  updatePenPaperEffect('strokeWidth', { strength })
                }
              />
              <RealismControl
                label="Width variation"
                effect={settings.penPaper.widthVariation}
                onEnabledChange={(enabled) =>
                  updatePenPaperEffect('widthVariation', { enabled })
                }
                onStrengthChange={(strength) =>
                  updatePenPaperEffect('widthVariation', { strength })
                }
              />
              <RealismControl
                label="Edge roughness"
                effect={settings.penPaper.edgeRoughness}
                onEnabledChange={(enabled) =>
                  updatePenPaperEffect('edgeRoughness', { enabled })
                }
                onStrengthChange={(strength) =>
                  updatePenPaperEffect('edgeRoughness', { strength })
                }
              />
              <RealismControl
                label="Hand wobble"
                effect={settings.penPaper.handWobble}
                onEnabledChange={(enabled) =>
                  updatePenPaperEffect('handWobble', { enabled })
                }
                onStrengthChange={(strength) =>
                  updatePenPaperEffect('handWobble', { strength })
                }
              />
              <RealismControl
                label="Per-instance shape"
                effect={settings.penPaper.shapeChange}
                onEnabledChange={(enabled) =>
                  updatePenPaperEffect('shapeChange', { enabled })
                }
                onStrengthChange={(strength) =>
                  updatePenPaperEffect('shapeChange', { strength })
                }
              />
              <RealismControl
                label="Ink skip & pooling"
                effect={settings.penPaper.inkSkipPooling}
                onEnabledChange={(enabled) =>
                  updatePenPaperEffect('inkSkipPooling', { enabled })
                }
                onStrengthChange={(strength) =>
                  updatePenPaperEffect('inkSkipPooling', { strength })
                }
              />
              <RealismControl
                label="Paper fibre"
                effect={settings.penPaper.paperFibre}
                min={0}
                max={0.2}
                step={0.01}
                onEnabledChange={(enabled) =>
                  updatePenPaperEffect('paperFibre', { enabled })
                }
                onStrengthChange={(strength) =>
                  updatePenPaperEffect('paperFibre', { strength })
                }
              />
              <RealismControl
                label="Paper warmth"
                effect={settings.penPaper.paperWarmth}
                min={0}
                max={0.35}
                step={0.01}
                onEnabledChange={(enabled) =>
                  updatePenPaperEffect('paperWarmth', { enabled })
                }
                onStrengthChange={(strength) =>
                  updatePenPaperEffect('paperWarmth', { strength })
                }
              />
              <RealismControl
                label="Printed line variation"
                effect={settings.penPaper.printedLines}
                onEnabledChange={(enabled) =>
                  updatePenPaperEffect('printedLines', { enabled })
                }
                onStrengthChange={(strength) =>
                  updatePenPaperEffect('printedLines', { strength })
                }
              />
            </div>
            <RangeControl
              label="Pen line width (mm)"
              value={settings.penPaper.lineWidthMm}
              min={0.1}
              max={1}
              step={0.01}
              suffix=" mm"
              onChange={(value) =>
                setSettings((current) => ({
                  ...current,
                  penPaper: { ...current.penPaper, lineWidthMm: value },
                }))
              }
            />
            <RangeControl
              label="Ink skip probability"
              value={settings.penPaper.inkSkipPooling.skipProbability * 100}
              min={0}
              max={10}
              step={0.5}
              suffix="%"
              onChange={(value) =>
                updatePenPaperEffect('inkSkipPooling', {
                  skipProbability: value / 100,
                })
              }
            />
            <label className="writer-select-control">
              <span className="writer-control-label">Export resolution</span>
              <select
                value={exportResolutionDpi}
                onChange={(event) =>
                  setExportResolutionDpi(
                    Number(event.currentTarget.value) === 300 ? 300 : 200,
                  )
                }
              >
                <option value={200}>200 dpi</option>
                <option value={300}>300 dpi</option>
              </select>
            </label>
            <button
              className="sample-lines-button"
              type="button"
              disabled={
                isComparingPenPaper ||
                glyphs.length === 0 ||
                !textBlocks.some((block) => block.trim())
              }
              onClick={() => void comparePenPaper()}
            >
              {isComparingPenPaper ? 'Rendering comparison…' : 'Compare paragraph'}
            </button>
            {penPaperCompareError && (
              <p className="writer-error" role="alert">{penPaperCompareError}</p>
            )}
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
              {' '}The photo’s measured slant is informational; a fresh session
              starts at 0° until you calibrate.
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
                    min={settings.physicalCalibration ? 1 : 30}
                    max={settings.physicalCalibration ? 90 : 55}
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
              min={0.1}
              max={3}
              step={0.01}
              suffix="×"
              onChange={(value) => updateSetting('sizeScale', value)}
            />
            <RangeControl
              label="Word gap (× x-height)"
              value={settings.wordGapXHeight}
              displayValue={settings.wordGapXHeight.toFixed(1)}
              min={1}
              max={5}
              step={0.1}
              suffix=""
              onChange={(value) => updateSetting('wordGapXHeight', value)}
            />
            <RangeControl
              label="Letter gap (× x-height)"
              value={settings.letterGapXHeight}
              displayValue={settings.letterGapXHeight.toFixed(2)}
              min={0}
              max={0.8}
              step={0.01}
              suffix=""
              onChange={(value) => updateSetting('letterGapXHeight', value)}
            />
          </div>
          <p className="local-style-note">
            Word gaps vary by ±25% from the seeded layout. Sentence punctuation
            stays attached without a leading word gap.
          </p>

          <div className="writer-color-row">
            <label htmlFor="ink-color">Ink colour</label>
            <input
              id="ink-color"
              type="color"
              value={settings.inkColor}
              disabled={settings.penPaper.enabled}
              onChange={(event) => updateSetting('inkColor', event.currentTarget.value)}
            />
            <span>{settings.inkColor.toUpperCase()}</span>
          </div>
          </details>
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
                  renderedPageCount === 0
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
                <span>Page {pageIndex + 1} of {Math.max(renderedPageCount, 1)}</span>
                <button
                  type="button"
                  aria-label="Next page"
                  disabled={pageIndex >= renderedPageCount - 1}
                  onClick={() =>
                    setRequestedPage(Math.min(renderedPageCount - 1, pageIndex + 1))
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

          {settings.physicalCalibration && (
            <section className="calibration-comparison-section">
              <div className="calibration-comparison-heading">
                <div>
                  <p className="section-eyebrow">APPROVED SAMPLE · A4</p>
                  <h3>Calibration comparison</h3>
                </div>
                <button
                  className="export-preview-button"
                  type="button"
                  onClick={() => void comparePhysicalCalibration()}
                  disabled={isComparingCalibration || glyphs.length === 0}
                >
                  {isComparingCalibration ? 'Rendering…' : 'Compare approved lines'}
                </button>
              </div>
              {calibrationComparison ? (
                <div className="calibration-comparison">
                  {[
                    { label: 'Before', pages: calibrationComparison.before },
                    { label: 'After', pages: calibrationComparison.after },
                  ].map(({ label, pages }) => (
                    <div className="calibration-comparison-item" key={label}>
                      <strong>{label}</strong>
                      {pages[0] ? (
                        <div className="writer-paper">
                          <PageCanvas source={pages[0]} />
                        </div>
                      ) : (
                        <div className="writer-empty-page">No preview page</div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="local-style-note">
                  Render the three approved lines with the original profile and
                  your physical calibration, side by side.
                </p>
              )}
            </section>
          )}

          {penPaperComparison &&
            penPaperComparison.settings === settings &&
            penPaperComparison.glyphs === glyphs &&
            penPaperComparison.glyphMetrics === glyphMetrics &&
            penPaperComparison.seed === seed &&
            penPaperComparison.paragraph === currentParagraph && (
            <section className="pen-paper-comparison-section">
              <div className="calibration-comparison-heading">
                <div>
                  <p className="section-eyebrow">FIRST PARAGRAPH · 100% PIXELS</p>
                  <h3>Pen &amp; Paper comparison</h3>
                </div>
              </div>
              <div className="pen-paper-comparison">
                {[
                  { label: 'Layer off', canvas: penPaperComparison.off },
                  { label: 'Layer on', canvas: penPaperComparison.on },
                ].map(({ label, canvas }) => (
                  <div className="pen-paper-comparison-item" key={label}>
                    <strong>{label}</strong>
                    <div className="pen-paper-compare-scroll">
                      <PageCanvas source={canvas} />
                    </div>
                  </div>
                ))}
              </div>
            </section>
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
