import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
} from 'react'
import {
  estimateIndexedDbBytes,
  getGlyphStorageCapMb,
  loadAllStoredGlyphs,
  saveHarvestedGlyphs,
  subscribeToGlyphLibraryChanges,
} from './lib/glyphDatabase'
import type { ExtractedGlyph } from './lib/scanStencil'
import {
  analyzeNotesPages,
  DEFAULT_INK_MASK_SETTINGS,
  isSupportedNotesFile,
  prepareGlyphTemplates,
  renderNotesFile,
  type HarvestCandidate,
  type InkMaskSettings,
  type NotePageImage,
  type NotesPageAnalysis,
  type PreparedGlyphTemplate,
} from './lib/notesHarvest'
import './NotesHarvestPage.css'

type ReviewCandidate = HarvestCandidate & {
  selectedLabel: string
  accepted: boolean
  rejected: boolean
  saved: boolean
}

type ReviewFilter = 'all' | 'pending' | 'low-confidence' | 'ambiguous' | 'accepted'

type SampleList = {
  notes: string[]
}

const PAGE_SIZE = 48
const CHARACTER_VARIANT_LIMIT = 40

const AMBIGUOUS_GROUPS = [
  ['c', 'C'],
  ['o', 'O', '0'],
  ['l', 'I', '1'],
  ['s', 'S'],
  ['v', 'V'],
  ['w', 'W'],
  ['x', 'X'],
  ['z', 'Z'],
  ['p', 'P'],
  ['u', 'U'],
  ['k', 'K'],
] as const

const AMBIGUOUS_MAP = new Map<string, readonly string[]>()
for (const group of AMBIGUOUS_GROUPS) {
  for (const label of group) {
    AMBIGUOUS_MAP.set(label, group)
  }
}

function getAmbiguousSiblings(label: string): readonly string[] {
  return AMBIGUOUS_MAP.get(label) ?? []
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Could not process this notes file.'
}

function BlobPreview({
  blob,
  alt,
  className,
}: {
  blob: Blob
  alt: string
  className?: string
}) {
  const imageRef = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const objectUrl = URL.createObjectURL(blob)
    const image = imageRef.current
    if (image) image.src = objectUrl
    return () => {
      URL.revokeObjectURL(objectUrl)
      image?.removeAttribute('src')
    }
  }, [blob])
  return <img ref={imageRef} className={className} alt={alt} />
}

function NotesHarvestPage() {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [pages, setPages] = useState<NotePageImage[]>([])
  const [pageAnalyses, setPageAnalyses] = useState<NotesPageAnalysis[]>([])
  const [reviews, setReviews] = useState<ReviewCandidate[]>([])
  const [templates, setTemplates] = useState<PreparedGlyphTemplate[]>([])
  const [libraryGlyphs, setLibraryGlyphs] = useState<ExtractedGlyph[]>([])
  const [fileName, setFileName] = useState('')
  const [maskSettings, setMaskSettings] = useState<InkMaskSettings>({
    ...DEFAULT_INK_MASK_SETTINGS,
  })
  const [confidenceThreshold, setConfidenceThreshold] = useState(0.82)
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all')
  const [characterFilter, setCharacterFilter] = useState('')
  const [reviewPage, setReviewPage] = useState(0)
  const [activeCandidateId, setActiveCandidateId] = useState<string | null>(null)
  const [capMb, setCapMb] = useState(500)
  const [estimatedBytes, setEstimatedBytes] = useState(0)
  const [samples, setSamples] = useState<string[]>([])
  const [selectedSample, setSelectedSample] = useState('')
  const [samplesAvailable, setSamplesAvailable] = useState(false)
  const [renderProgress, setRenderProgress] = useState({ complete: 0, total: 0 })
  const [analysisProgress, setAnalysisProgress] = useState({ complete: 0, total: 0 })
  const [isRendering, setIsRendering] = useState(false)
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')

  const refreshLibrary = useCallback(async () => {
    const stored = await loadAllStoredGlyphs()
    setLibraryGlyphs(stored.filter((glyph) => !glyph.missing))
    setTemplates(await prepareGlyphTemplates(stored))
    setEstimatedBytes(await estimateIndexedDbBytes())
  }, [])

  useEffect(() => {
    let active = true
    void Promise.all([
      loadAllStoredGlyphs(),
      estimateIndexedDbBytes(),
      Promise.resolve().then(() => getGlyphStorageCapMb()),
    ])
      .then(async ([stored, size, storedCap]) => {
        const prepared = await prepareGlyphTemplates(stored)
        if (!active) return
        setLibraryGlyphs(stored.filter((glyph) => !glyph.missing))
        setTemplates(prepared)
        setEstimatedBytes(size)
        setCapMb(storedCap)
      })
      .catch((loadError: unknown) => {
        if (active) setError(errorText(loadError))
      })
    const unsubscribe = subscribeToGlyphLibraryChanges(() => {
      void refreshLibrary().catch((loadError: unknown) => {
        setError(errorText(loadError))
      })
    })
    void fetch('/__samples/list')
      .then(async (response) => {
        if (!response.ok) return
        const list = (await response.json()) as SampleList
        if (!active) return
        setSamples(list.notes ?? [])
        setSelectedSample(list.notes?.[0] ?? '')
        setSamplesAvailable(true)
      })
      .catch(() => {
        if (active) setSamplesAvailable(false)
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [refreshLibrary])

  useEffect(() => {
    if (pages.length === 0) {
      return
    }
    let active = true
    const timer = window.setTimeout(() => {
      setIsAnalyzing(true)
      setError('')
      setAnalysisProgress({ complete: 0, total: pages.length })
      void analyzeNotesPages(pages, maskSettings, templates, (complete, total) => {
        if (active) setAnalysisProgress({ complete, total })
      })
        .then((analyses) => {
          if (!active) return
          setPageAnalyses(analyses)
          setReviews(
            analyses.flatMap((analysis) =>
              analysis.candidates.map((candidate) => ({
                ...candidate,
                selectedLabel: candidate.predictions[0]?.label ?? '',
                accepted: false,
                rejected: false,
                saved: false,
              })),
            ),
          )
          setReviewPage(0)
          setActiveCandidateId(null)
        })
        .catch((analysisError: unknown) => {
          if (active) setError(errorText(analysisError))
        })
        .finally(() => {
          if (active) setIsAnalyzing(false)
        })
    }, 180)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [pages, maskSettings, templates])

  const existingNoteCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const glyph of libraryGlyphs) {
      if ((glyph.source ?? 'stencil') !== 'notes') continue
      counts.set(glyph.char, (counts.get(glyph.char) ?? 0) + 1)
    }
    return counts
  }, [libraryGlyphs])

  const acceptedCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const candidate of reviews) {
      if (!candidate.accepted && !candidate.saved) continue
      counts.set(
        candidate.selectedLabel,
        (counts.get(candidate.selectedLabel) ?? 0) + 1,
      )
    }
    return counts
  }, [reviews])

  const labelOptions = useMemo(
    () => [...new Set(templates.map((template) => template.char))].sort(),
    [templates],
  )
  const countLabels = useMemo(
    () =>
      [
        ...new Set([
          ...labelOptions,
          ...existingNoteCounts.keys(),
          ...reviews.flatMap((candidate) =>
            candidate.predictions.map((prediction) => prediction.label),
          ),
        ]),
      ].sort(),
    [existingNoteCounts, labelOptions, reviews],
  )

  const filteredCandidates = useMemo(() => {
    return reviews
      .filter((candidate) => {
        if (candidate.rejected) return false
        if (characterFilter && candidate.selectedLabel !== characterFilter) {
          return false
        }
        if (reviewFilter === 'pending') return !candidate.accepted && !candidate.saved
        if (reviewFilter === 'low-confidence') {
          return candidate.confidence < confidenceThreshold
        }
        if (reviewFilter === 'ambiguous') {
          return getAmbiguousSiblings(candidate.selectedLabel).length > 0
        }
        if (reviewFilter === 'accepted') return candidate.accepted || candidate.saved
        return true
      })
      .sort((left, right) => {
        const labelCompare = left.selectedLabel.localeCompare(right.selectedLabel)
        if (labelCompare !== 0) return labelCompare
        return right.confidence - left.confidence
      })
  }, [reviews, characterFilter, reviewFilter, confidenceThreshold])

  const totalPages = Math.max(1, Math.ceil(filteredCandidates.length / PAGE_SIZE))
  const safeReviewPage = Math.min(reviewPage, totalPages - 1)
  const pagedCandidates = useMemo(() => {
    const start = safeReviewPage * PAGE_SIZE
    return filteredCandidates.slice(start, start + PAGE_SIZE)
  }, [filteredCandidates, safeReviewPage])

  const groupedPagedCandidates = useMemo(() => {
    const grouped = new Map<string, ReviewCandidate[]>()
    for (const candidate of pagedCandidates) {
      const label = candidate.selectedLabel || 'Unmatched'
      const group = grouped.get(label) ?? []
      group.push(candidate)
      grouped.set(label, group)
    }
    return [...grouped.entries()].sort(([left], [right]) =>
      left.localeCompare(right),
    )
  }, [pagedCandidates])

  const acceptedToSave = reviews.filter(
    (candidate) => candidate.accepted && !candidate.saved,
  )

  const updateCandidate = useCallback(
    (id: string, update: Partial<ReviewCandidate>) => {
      setReviews((current) =>
        current.map((candidate) =>
          candidate.id === id ? { ...candidate, ...update } : candidate,
        ),
      )
    },
    [],
  )

  useEffect(() => {
    if (pagedCandidates.length === 0) return
    function handleKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      const key = event.key.toLowerCase()
      const currentIndex = pagedCandidates.findIndex(
        (item) => item.id === activeCandidateId,
      )
      if (key === 'arrowright' || key === 'j') {
        event.preventDefault()
        const nextIndex = Math.min(
          pagedCandidates.length - 1,
          currentIndex < 0 ? 0 : currentIndex + 1,
        )
        const next = pagedCandidates[nextIndex]
        if (next) setActiveCandidateId(next.id)
        return
      }
      if (key === 'arrowleft' || key === 'k') {
        event.preventDefault()
        const prevIndex = Math.max(0, currentIndex < 0 ? 0 : currentIndex - 1)
        const prev = pagedCandidates[prevIndex]
        if (prev) setActiveCandidateId(prev.id)
        return
      }
      if (currentIndex < 0) return
      const active = pagedCandidates[currentIndex]
      if (!active || active.saved) return
      if (key === 'a' || key === 'enter') {
        event.preventDefault()
        const used =
          (existingNoteCounts.get(active.selectedLabel) ?? 0) +
          (acceptedCounts.get(active.selectedLabel) ?? 0)
        if (!active.accepted && used < CHARACTER_VARIANT_LIMIT && active.selectedLabel) {
          updateCandidate(active.id, { accepted: true, rejected: false })
        }
        const next = pagedCandidates[Math.min(pagedCandidates.length - 1, currentIndex + 1)]
        if (next) setActiveCandidateId(next.id)
      } else if (key === 'r' || key === 'x') {
        event.preventDefault()
        updateCandidate(active.id, { rejected: true, accepted: false })
        const next = pagedCandidates[currentIndex + 1] ?? pagedCandidates[currentIndex - 1]
        setActiveCandidateId(next?.id ?? null)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [pagedCandidates, activeCandidateId, existingNoteCounts, acceptedCounts, updateCandidate])

  async function loadFile(file: File) {
    setError('')
    setStatus('')
    if (!isSupportedNotesFile(file)) {
      setError('Unsupported file. Choose a PDF, PNG, JPEG, or WebP image.')
      return
    }
    setFileName(file.name)
    setPages([])
    setPageAnalyses([])
    setReviews([])
    setReviewPage(0)
    setActiveCandidateId(null)
    setIsRendering(true)
    setRenderProgress({ complete: 0, total: 0 })
    try {
      const rendered = await renderNotesFile(file, (complete, total) => {
        setRenderProgress({ complete, total })
      })
      setPages(rendered)
      setRenderProgress({ complete: rendered.length, total: rendered.length })
      setStatus(
        `Rendered ${rendered.length} page${rendered.length === 1 ? '' : 's'} at 300 dpi.`,
      )
    } catch (renderError) {
      setError(errorText(renderError))
    } finally {
      setIsRendering(false)
    }
  }

  function onDrop(event: ReactDragEvent<HTMLDivElement>) {
    event.preventDefault()
    const file = event.dataTransfer.files[0]
    if (file) void loadFile(file)
  }

  function acceptAllAboveThreshold() {
    setReviews((current) => {
      const accepted = new Map(existingNoteCounts)
      for (const candidate of current) {
        if (candidate.accepted || candidate.saved) {
          accepted.set(
            candidate.selectedLabel,
            (accepted.get(candidate.selectedLabel) ?? 0) + 1,
          )
        }
      }
      return current.map((candidate) => {
        if (
          candidate.rejected ||
          candidate.accepted ||
          candidate.saved ||
          candidate.confidence < confidenceThreshold ||
          !candidate.selectedLabel
        ) {
          return candidate
        }
        const count = accepted.get(candidate.selectedLabel) ?? 0
        if (count >= CHARACTER_VARIANT_LIMIT) return candidate
        accepted.set(candidate.selectedLabel, count + 1)
        return { ...candidate, accepted: true }
      })
    })
  }

  async function saveAccepted() {
    if (acceptedToSave.length === 0) return
    setIsSaving(true)
    setError('')
    setStatus('Saving accepted handwriting to this browser…')
    try {
      const entries: Omit<ExtractedGlyph, 'id' | 'variant'>[] =
        acceptedToSave.map((candidate) => {
          const lineCandidates = reviews
            .filter(
              (item) =>
                item.pageNumber === candidate.pageNumber &&
                item.lineNumber === candidate.lineNumber &&
                !item.rejected,
            )
            .sort((left, right) => left.indexInLine - right.indexInLine)
          const candidateIndex = lineCandidates.findIndex(
            (item) => item.id === candidate.id,
          )
          const leftLabel = lineCandidates[candidateIndex - 1]?.selectedLabel
          const rightLabel = lineCandidates[candidateIndex + 1]?.selectedLabel
          return {
            pageIndex: 'notes',
            row: candidate.lineNumber - 1,
            column: candidate.indexInLine - 1,
            char: candidate.selectedLabel,
            label: candidate.selectedLabel,
            source: 'notes',
            sourcePage: candidate.pageNumber,
            sourceLine: candidate.lineNumber,
            indexInLine: candidate.indexInLine,
            positionInWord: candidate.positionInWord,
            ...(leftLabel
              ? { leftNeighborLabel: leftLabel }
              : candidate.leftNeighborLabel
                ? { leftNeighborLabel: candidate.leftNeighborLabel }
                : {}),
            ...(rightLabel
              ? { rightNeighborLabel: rightLabel }
              : candidate.rightNeighborLabel
                ? { rightNeighborLabel: candidate.rightNeighborLabel }
                : {}),
            blob: candidate.blob,
            wMm: candidate.widthMm,
            hMm: candidate.heightMm,
            offsetBelowBaselineMm: candidate.offsetBelowBaselineMm,
            leftPadMm: 0.25,
            inkAreaPx: candidate.inkAreaPx,
            missing: false,
            touchesEdge: false,
          }
        })
      const result = await saveHarvestedGlyphs(
        entries,
        capMb * 1024 * 1024,
      )
      const savedIds = new Set<string>()
      const remainingByLabel = new Map<string, number>()
      for (const candidate of acceptedToSave) {
        const remaining =
          remainingByLabel.get(candidate.selectedLabel) ??
          Math.max(
            0,
            CHARACTER_VARIANT_LIMIT -
              (existingNoteCounts.get(candidate.selectedLabel) ?? 0),
          )
        if (remaining > 0) {
          savedIds.add(candidate.id)
          remainingByLabel.set(candidate.selectedLabel, remaining - 1)
        }
      }
      setReviews((current) =>
        current.map((candidate) =>
          savedIds.has(candidate.id)
            ? { ...candidate, accepted: false, saved: true }
            : candidate,
        ),
      )
      await refreshLibrary()
      setStatus(
        `Saved ${result.added} glyph${result.added === 1 ? '' : 's'} locally.${
          result.skippedAtCharacterLimit > 0
            ? ` ${result.skippedAtCharacterLimit} skipped because a character already has ${CHARACTER_VARIANT_LIMIT} notes variants.`
            : ''
        }`,
      )
    } catch (saveError) {
      setError(errorText(saveError))
      setStatus('')
    } finally {
      setIsSaving(false)
    }
  }

  async function loadSample() {
    if (!selectedSample) return
    try {
      const response = await fetch(
        `/__samples/file/Notes/${encodeURIComponent(selectedSample)}`,
      )
      if (!response.ok) throw new Error(`Could not load ${selectedSample}.`)
      const blob = await response.blob()
      await loadFile(
        new File([blob], selectedSample, {
          type: blob.type || 'application/octet-stream',
        }),
      )
    } catch (sampleError) {
      setError(errorText(sampleError))
    }
  }

  const estimatedMb = estimatedBytes / (1024 * 1024)
  const capExceeded = estimatedBytes > capMb * 1024 * 1024
  const lowConfidenceCount = reviews.filter(
    (c) => !c.rejected && c.confidence < confidenceThreshold,
  ).length
  const ambiguousCount = reviews.filter(
    (c) => !c.rejected && getAmbiguousSiblings(c.selectedLabel).length > 0,
  ).length

  return (
    <section className="notes-harvest-page">
      <header className="notes-harvest-heading">
        <div>
          <p className="eyebrow"><span className="eyebrow-dot" /> DEV-ONLY · LOCAL NOTES HARVEST</p>
          <h1>Harvest from notes</h1>
          <p>
            Extract blue-ink handwriting on this device, review each candidate,
            then save only the samples you approve. Nothing is uploaded.
          </p>
          <p>
            Printed diagrams, tables, equations, and non-blue content are not
            converted; inspect the mask and reject false candidates. Changing
            mask settings rebuilds candidates and clears review decisions.
          </p>
        </div>
        <span className="notes-harvest-local-badge">On this device only</span>
      </header>

      <section
        className="notes-drop-zone"
        onDragOver={(event) => event.preventDefault()}
        onDrop={onDrop}
      >
        <div>
          <strong>{fileName || 'Choose a notes PDF or image'}</strong>
          <span>PDF, PNG, JPEG, or WebP · images are interpreted at 300 dpi</span>
        </div>
        <button type="button" onClick={() => fileInputRef.current?.click()} disabled={isRendering}>
          {isRendering ? 'Rendering…' : 'Choose file'}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
          hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            if (file) void loadFile(file)
            event.currentTarget.value = ''
          }}
        />
        {samplesAvailable && samples.length > 0 && (
          <div className="notes-sample-loader">
            <label>
              Local samples/Notes
              <select
                value={selectedSample}
                onChange={(event) => setSelectedSample(event.currentTarget.value)}
              >
                {samples.map((sample) => (
                  <option key={sample} value={sample}>{sample}</option>
                ))}
              </select>
            </label>
            <button type="button" onClick={() => void loadSample()} disabled={isRendering}>
              Load sample
            </button>
          </div>
        )}
      </section>

      {error && <p className="notes-harvest-error" role="alert">{error}</p>}
      {status && <p className="notes-harvest-status" role="status">{status}</p>}
      {isRendering && renderProgress.total > 0 && (
        <div className="notes-progress">
          <span>Rendering pages at 300 dpi · {renderProgress.complete}/{renderProgress.total}</span>
          <progress value={renderProgress.complete} max={renderProgress.total} />
        </div>
      )}

      <section className="notes-controls" aria-labelledby="notes-mask-title">
        <div>
          <p className="eyebrow">INK MASK</p>
          <h2 id="notes-mask-title">Tune blue-pen detection</h2>
          <p>Blue hue excludes red annotations; saturation and darkness reject grey rules and pale cyan highlights.</p>
        </div>
        <label>
          Blue pen hue · {maskSettings.penHueDegrees}°
          <input
            type="range"
            min="180"
            max="260"
            value={maskSettings.penHueDegrees}
            onChange={(event) =>
              setMaskSettings((current) => ({
                ...current,
                penHueDegrees: Number(event.currentTarget.value),
              }))
            }
          />
        </label>
        <label>
          Hue tolerance · {maskSettings.hueToleranceDegrees}°
          <input
            type="range"
            min="10"
            max="70"
            value={maskSettings.hueToleranceDegrees}
            onChange={(event) =>
              setMaskSettings((current) => ({
                ...current,
                hueToleranceDegrees: Number(event.currentTarget.value),
              }))
            }
          />
        </label>
        <label>
          Minimum saturation · {maskSettings.saturationFloor}%
          <input
            type="range"
            min="0"
            max="100"
            value={maskSettings.saturationFloor}
            onChange={(event) =>
              setMaskSettings((current) => ({
                ...current,
                saturationFloor: Number(event.currentTarget.value),
              }))
            }
          />
        </label>
        <label>
          Darkness threshold · {maskSettings.darknessThreshold}/255
          <input
            type="range"
            min="40"
            max="240"
            value={maskSettings.darknessThreshold}
            onChange={(event) =>
              setMaskSettings((current) => ({
                ...current,
                darknessThreshold: Number(event.currentTarget.value),
              }))
            }
          />
        </label>
      </section>

      {pages.length > 0 && templates.length === 0 && (
        <p className="notes-harvest-warning">
          Add labeled stencil glyphs to the Library before auto-labeling notes candidates.
        </p>
      )}

      {isAnalyzing && analysisProgress.total > 0 && (
        <div className="notes-progress">
          <span>Building local ink masks and candidates · {analysisProgress.complete}/{analysisProgress.total}</span>
          <progress value={analysisProgress.complete} max={analysisProgress.total} />
        </div>
      )}

      {pageAnalyses.length > 0 && (
        <section className="notes-mask-pages" aria-label="Ink mask previews">
          {pageAnalyses.map((page) => (
            <article key={page.pageNumber}>
              <h2>Page {page.pageNumber} · ink mask preview</h2>
              <BlobPreview blob={page.maskPreviewBlob} alt={`Blue ink mask for page ${page.pageNumber}`} />
              <span>{page.candidates.length} candidate{page.candidates.length === 1 ? '' : 's'} detected</span>
            </article>
          ))}
        </section>
      )}

      {reviews.length > 0 && (
        <section className="notes-review">
          <header className="notes-review-heading">
            <div>
              <p className="eyebrow">LOCAL REVIEW</p>
              <h2>Review candidate glyphs</h2>
              <p>
                Click a card to select it, then use ←/→ (or j/k) to step, A to accept, R/X to reject.
                Auto-labels compare normalized 32 × 32 shapes and relative height.
              </p>
            </div>
            <div className="notes-bulk-accept">
              <label>
                Accept confidence ≥ {confidenceThreshold.toFixed(2)}
                <input
                  type="range"
                  min="0.5"
                  max="0.99"
                  step="0.01"
                  value={confidenceThreshold}
                  onChange={(event) => setConfidenceThreshold(Number(event.currentTarget.value))}
                />
              </label>
              <button type="button" onClick={acceptAllAboveThreshold} disabled={isAnalyzing}>
                Accept all above threshold
              </button>
            </div>
          </header>

          <div className="notes-review-toolbar">
            <div className="notes-filter-chips" role="group" aria-label="Filter candidates">
              {(
                [
                  ['all', `All (${reviews.filter((c) => !c.rejected).length})`],
                  ['pending', `Pending (${reviews.filter((c) => !c.rejected && !c.accepted && !c.saved).length})`],
                  ['low-confidence', `Low confidence (${lowConfidenceCount})`],
                  ['ambiguous', `Case-ambiguous (${ambiguousCount})`],
                  ['accepted', `Accepted (${reviews.filter((c) => c.accepted || c.saved).length})`],
                ] as const
              ).map(([filterKey, label]) => (
                <button
                  key={filterKey}
                  type="button"
                  aria-pressed={reviewFilter === filterKey}
                  onClick={() => {
                    setReviewFilter(filterKey)
                    setReviewPage(0)
                    setActiveCandidateId(null)
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="notes-char-filter">
              Character
              <select
                value={characterFilter}
                onChange={(event) => {
                  setCharacterFilter(event.target.value)
                  setReviewPage(0)
                  setActiveCandidateId(null)
                }}
              >
                <option value="">All characters</option>
                {countLabels.map((label) => (
                  <option key={label} value={label}>{label}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="notes-accepted-counts">
            {countLabels.map((label) => {
              const count =
                (existingNoteCounts.get(label) ?? 0) +
                (acceptedCounts.get(label) ?? 0)
              return (
                <span key={label} className={count >= CHARACTER_VARIANT_LIMIT ? 'is-at-target' : ''}>
                  <strong>{label}</strong> {count}/{CHARACTER_VARIANT_LIMIT}
                </span>
              )
            })}
          </div>

          {filteredCandidates.length === 0 ? (
            <p className="notes-harvest-status">No candidates match this filter.</p>
          ) : (
            <>
              {totalPages > 1 && (
                <div className="notes-pagination">
                  <button
                    type="button"
                    disabled={safeReviewPage === 0}
                    onClick={() => {
                      setReviewPage((p) => Math.max(0, p - 1))
                      setActiveCandidateId(null)
                    }}
                  >
                    Previous
                  </button>
                  <span>
                    Page {safeReviewPage + 1} of {totalPages} · showing{' '}
                    {safeReviewPage * PAGE_SIZE + 1}–
                    {Math.min(filteredCandidates.length, (safeReviewPage + 1) * PAGE_SIZE)} of{' '}
                    {filteredCandidates.length}
                  </span>
                  <button
                    type="button"
                    disabled={safeReviewPage >= totalPages - 1}
                    onClick={() => {
                      setReviewPage((p) => Math.min(totalPages - 1, p + 1))
                      setActiveCandidateId(null)
                    }}
                  >
                    Next
                  </button>
                </div>
              )}

              {groupedPagedCandidates.map(([label, candidates]) => (
                <section className="notes-candidate-group" key={label}>
                  <header>
                    <h3>Label {label}</h3>
                    <span>{candidates.length} on this page</span>
                  </header>
                  <div className="notes-candidate-grid">
                    {candidates.map((candidate) => {
                      const acceptedForLabel =
                        (existingNoteCounts.get(candidate.selectedLabel) ?? 0) +
                        (acceptedCounts.get(candidate.selectedLabel) ?? 0)
                      const siblings = getAmbiguousSiblings(candidate.selectedLabel)
                      const isActive = activeCandidateId === candidate.id
                      return (
                        <article
                          className={`notes-candidate-card${candidate.accepted || candidate.saved ? ' is-accepted' : ''}${isActive ? ' is-active' : ''}`}
                          key={candidate.id}
                          onClick={() => setActiveCandidateId(candidate.id)}
                        >
                          <BlobPreview
                            blob={candidate.blob}
                            alt={`Candidate from page ${candidate.pageNumber}, line ${candidate.lineNumber}`}
                          />
                          <div className="notes-candidate-meta">
                            <strong>
                              {candidate.selectedLabel || 'Unmatched'}
                              <span>{Math.round(candidate.confidence * 100)}% · margin {candidate.confidenceMargin.toFixed(3)}</span>
                            </strong>
                            <span>
                              P{candidate.pageNumber} · L{candidate.lineNumber} · {candidate.positionInWord} · {candidate.widthMm.toFixed(1)}×{candidate.heightMm.toFixed(1)}mm
                            </span>
                            <span>
                              Top 3: {candidate.predictions.map((item) => `${item.label} ${item.distance.toFixed(3)}`).join(' · ') || 'No stencil references'}
                            </span>
                          </div>
                          {siblings.length > 0 && (
                            <div className="notes-ambiguous-row">
                              <span>Ambiguous:</span>
                              {siblings.map((sibling) => (
                                <button
                                  key={sibling}
                                  type="button"
                                  aria-pressed={candidate.selectedLabel === sibling}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    updateCandidate(candidate.id, {
                                      selectedLabel: sibling,
                                    })
                                  }}
                                >
                                  {sibling}
                                </button>
                              ))}
                            </div>
                          )}
                          <label className="notes-label-picker">
                            Label
                            <select
                              value={candidate.selectedLabel}
                              onChange={(event) =>
                                updateCandidate(candidate.id, {
                                  selectedLabel: event.currentTarget.value,
                                })
                              }
                            >
                              {candidate.predictions.map((prediction) => (
                                <option key={`pred-${prediction.label}`} value={prediction.label}>
                                  {prediction.label} · {prediction.distance.toFixed(3)}
                                </option>
                              ))}
                              {labelOptions
                                .filter(
                                  (option) =>
                                    !candidate.predictions.some(
                                      (prediction) => prediction.label === option,
                                    ),
                                )
                                .map((option) => (
                                  <option key={option} value={option}>{option}</option>
                                ))}
                            </select>
                          </label>
                          <div className="notes-candidate-actions">
                            <button
                              type="button"
                              disabled={
                                candidate.accepted ||
                                candidate.saved ||
                                acceptedForLabel >= CHARACTER_VARIANT_LIMIT ||
                                !candidate.selectedLabel
                              }
                              onClick={(event) => {
                                event.stopPropagation()
                                updateCandidate(candidate.id, {
                                  accepted: true,
                                  rejected: false,
                                })
                              }}
                            >
                              {candidate.saved ? 'Saved' : candidate.accepted ? 'Accepted' : 'Accept'}
                            </button>
                            <button
                              type="button"
                              className="notes-reject-button"
                              disabled={candidate.saved}
                              onClick={(event) => {
                                event.stopPropagation()
                                updateCandidate(candidate.id, {
                                  rejected: true,
                                  accepted: false,
                                })
                              }}
                            >
                              Reject
                            </button>
                          </div>
                        </article>
                      )
                    })}
                  </div>
                </section>
              ))}
            </>
          )}

          <footer className="notes-save-footer">
            <span>
              {acceptedToSave.length} accepted · storage about {estimatedMb.toFixed(1)} MB / {capMb} MB
              {capExceeded ? ' · cap exceeded' : ''}
            </span>
            <button
              type="button"
              onClick={() => void saveAccepted()}
              disabled={acceptedToSave.length === 0 || isSaving || capExceeded}
            >
              {isSaving ? 'Saving locally…' : 'Save accepted glyphs'}
            </button>
          </footer>
        </section>
      )}
    </section>
  )
}

export default NotesHarvestPage
