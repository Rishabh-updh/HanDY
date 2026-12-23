import { useEffect, useMemo, useRef, useState } from 'react'
import {
  loadStoredGlyphs,
  loadStoredPage,
  saveGlyphs,
  saveProcessedPage,
  type StoredPage,
} from './lib/glyphDatabase'
import {
  extractGlyphs,
  preparePage,
  type ExtractedGlyph,
  type PageIndex,
  type PreparedPage,
} from './lib/scanStencil'
import {
  pdfRectToPixels,
  WARPED_PAGE_HEIGHT,
  WARPED_PAGE_WIDTH,
} from './lib/stencilCoordinates'
import {
  getScanSlotLabel,
  getScanWritingZones,
  SCAN_PAGE_INDICES,
} from './stencilLayout'
import './ScannerPage.css'

type SampleList = {
  stencils: string[]
  variants: string[]
}

type SheetStatus = 'empty' | 'processing' | 'extracting' | 'ready' | 'error'

type SheetState = {
  status: SheetStatus
  source?: Blob
  fileName?: string
  prepared?: PreparedPage
  glyphs: ExtractedGlyph[]
  error?: string
}

type SheetsState = SheetState[]

function emptySheet(): SheetState {
  return { status: 'empty', glyphs: [] }
}

function emptySheets(): SheetsState {
  return SCAN_PAGE_INDICES.map(() => emptySheet())
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'An unexpected scanning error occurred.'
}

function BlobImage({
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

function storedPageToPreparedPage(page: StoredPage): PreparedPage {
  return {
    pageIndex: page.pageIndex,
    warpedGray: new Uint8Array(page.warpedGray),
    previewBlob: page.previewBlob,
    detectedMarkers: page.detectedMarkers,
  }
}

function SheetUpload({
  pageIndex,
  sheet,
  onSelect,
}: {
  pageIndex: PageIndex
  sheet: SheetState
  onSelect: (pageIndex: PageIndex, file: File) => void
}) {
  return (
    <label className={`sheet-upload ${sheet.status === 'ready' ? 'is-ready' : ''}`}>
      <span className="sheet-upload-copy">
        <span className="sheet-upload-title">{getScanSlotLabel(pageIndex)}</span>
        <span className="sheet-upload-subtitle">
          {sheet.status === 'processing'
            ? 'Finding page markers…'
            : sheet.status === 'extracting'
              ? 'Extracting handwriting…'
              : sheet.fileName ?? 'Choose a photo'}
        </span>
      </span>
      <input
        type="file"
        accept="image/*"
        aria-label={`Upload ${getScanSlotLabel(pageIndex)} photo`}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          if (file) onSelect(pageIndex, file)
        }}
      />
      <span className="sheet-upload-action">
        {sheet.status === 'processing' || sheet.status === 'extracting'
          ? <span className="spinner" aria-hidden="true" />
          : sheet.status === 'ready'
            ? 'Replace'
            : 'Upload'}
      </span>
      {sheet.error && <span className="sheet-upload-error">{sheet.error}</span>}
    </label>
  )
}

function GlyphCard({ glyph }: { glyph?: ExtractedGlyph }) {
  const statusClass = glyph?.missing
    ? 'glyph-card-missing'
    : glyph?.touchesEdge
      ? 'glyph-card-edge'
      : ''

  return (
    <article
      className={`glyph-card ${statusClass}`}
      title={
        glyph
          ? `Size ${glyph.wMm.toFixed(2)} × ${glyph.hMm.toFixed(2)} mm; ${glyph.offsetBelowBaselineMm.toFixed(2)} mm below baseline; ${glyph.leftPadMm.toFixed(2)} mm left padding`
          : undefined
      }
    >
      <span className="glyph-card-label">{glyph?.label ?? '—'}</span>
      <span className="glyph-card-preview">
        {glyph && !glyph.missing ? (
          <BlobImage blob={glyph.blob} alt="" />
        ) : (
          <span>{glyph?.missing ? 'Missing' : 'Not scanned'}</span>
        )}
      </span>
      <span className="glyph-card-state">
        {glyph?.missing ? 'Missing' : glyph?.touchesEdge ? 'Touches edge' : glyph ? `${glyph.wMm.toFixed(1)} × ${glyph.hMm.toFixed(1)} mm` : '—'}
      </span>
    </article>
  )
}

function ScanOverlay({ prepared }: { prepared: PreparedPage }) {
  const pageZones = getScanWritingZones(prepared.pageIndex)

  return (
    <svg
      className="scan-overlay"
      viewBox={`0 0 ${WARPED_PAGE_WIDTH} ${WARPED_PAGE_HEIGHT}`}
      role="img"
      aria-label="Cell, baseline, and corner marker overlay"
    >
      {pageZones.map((zone) => {
        const cell = pdfRectToPixels(zone.cellRectPt)
        const baseline = pdfRectToPixels({
          xPt: zone.cellRectPt.xPt,
          yPt: zone.baselineYPt,
          widthPt: zone.cellRectPt.widthPt,
          heightPt: 0,
        })
        return (
          <g key={`${zone.row}-${zone.column}`}>
            <rect
              x={cell.x}
              y={cell.y}
              width={cell.width}
              height={cell.height}
              fill="none"
              stroke="#30a46c"
              strokeWidth="2"
            />
            <line
              x1={baseline.x}
              y1={baseline.y}
              x2={baseline.x + baseline.width}
              y2={baseline.y}
              stroke="#7ca8df"
              strokeWidth="2"
            />
          </g>
        )
      })}
      {prepared.detectedMarkers.map((marker, index) => (
        <circle
          key={index}
          cx={marker.x}
          cy={marker.y}
          r="17"
          fill="#ef444455"
          stroke="#c2413b"
          strokeWidth="4"
        />
      ))}
    </svg>
  )
}

function ScannerPage() {
  const [sheets, setSheets] = useState<SheetsState>(emptySheets)
  const [activePage, setActivePage] = useState<PageIndex>(0)
  const [threshold, setThreshold] = useState(0.6)
  const [isExtracting, setIsExtracting] = useState(false)
  const [isLoadingSamples, setIsLoadingSamples] = useState(false)
  const [sampleError, setSampleError] = useState('')
  const [restoreError, setRestoreError] = useState('')
  const runId = useRef(0)

  function updateSheet(pageIndex: PageIndex, updater: (sheet: SheetState) => SheetState) {
    setSheets((current) =>
      current.map((sheet, index) =>
        index === pageIndex ? updater(sheet) : sheet,
      ),
    )
  }

  useEffect(() => {
    let active = true
    const restore = async () => {
      try {
        const stored = await Promise.all(
          SCAN_PAGE_INDICES.map(async (pageIndex) => {
            const page = await loadStoredPage(pageIndex)
            if (!page) return undefined
            const glyphs = await loadStoredGlyphs(pageIndex)
            return {
              pageIndex,
              page,
              glyphs,
            }
          }),
        )
        if (!active) return
        const latestPage = stored
          .map((entry) => entry?.page)
          .filter((page): page is StoredPage => Boolean(page))
          .sort((a, b) => b.updatedAt - a.updatedAt)[0]
        if (latestPage) setThreshold(latestPage.threshold)
        setSheets(
          SCAN_PAGE_INDICES.map((pageIndex) => {
            const entry = stored[pageIndex]
            return entry
              ? {
                  status: 'ready',
                  source: entry.page.source,
                  fileName: entry.page.fileName,
                  prepared: storedPageToPreparedPage(entry.page),
                  glyphs: entry.glyphs,
                }
              : emptySheet()
          }),
        )
      } catch (error) {
        if (active) setRestoreError(errorMessage(error))
      }
    }

    void restore()
    return () => {
      active = false
    }
  }, [])

  const sheet0Prepared = sheets[0]?.prepared
  const sheet0Source = sheets[0]?.source
  const sheet0FileName = sheets[0]?.fileName
  const sheet1Prepared = sheets[1]?.prepared
  const sheet1Source = sheets[1]?.source
  const sheet1FileName = sheets[1]?.fileName
  const sheet2Prepared = sheets[2]?.prepared
  const sheet2Source = sheets[2]?.source
  const sheet2FileName = sheets[2]?.fileName
  const sheet3Prepared = sheets[3]?.prepared
  const sheet3Source = sheets[3]?.source
  const sheet3FileName = sheets[3]?.fileName
  const extractionTargets = useMemo(() => {
    const targets: {
      prepared: PreparedPage
      source?: Blob
      fileName?: string
    }[] = []
    if (sheet0Prepared) {
      targets.push({
        prepared: sheet0Prepared,
        source: sheet0Source,
        fileName: sheet0FileName,
      })
    }
    if (sheet1Prepared) {
      targets.push({
        prepared: sheet1Prepared,
        source: sheet1Source,
        fileName: sheet1FileName,
      })
    }
    if (sheet2Prepared) {
      targets.push({
        prepared: sheet2Prepared,
        source: sheet2Source,
        fileName: sheet2FileName,
      })
    }
    if (sheet3Prepared) {
      targets.push({
        prepared: sheet3Prepared,
        source: sheet3Source,
        fileName: sheet3FileName,
      })
    }
    return targets
  }, [
    sheet0Prepared,
    sheet0Source,
    sheet0FileName,
    sheet1Prepared,
    sheet1Source,
    sheet1FileName,
    sheet2Prepared,
    sheet2Source,
    sheet2FileName,
    sheet3Prepared,
    sheet3Source,
    sheet3FileName,
  ])

  useEffect(() => {
    const targets = extractionTargets
    if (targets.length === 0) return

    let active = true
    const currentRun = ++runId.current
    const timer = window.setTimeout(() => {
      setIsExtracting(true)
      for (const sheet of targets) {
        updateSheet(sheet.prepared.pageIndex, (current) => ({
          ...current,
          status: 'extracting',
          error: undefined,
        }))
      }

      void (async () => {
        try {
          for (const sheet of targets) {
            const prepared = sheet.prepared

            try {
              const glyphs = await extractGlyphs(prepared, prepared.pageIndex, threshold)
              if (!active || currentRun !== runId.current) return
              if (sheet.source) {
                const fallbackFileName = getScanSlotLabel(prepared.pageIndex)
                  .toLowerCase()
                  .replaceAll(' ', '-')
                await saveProcessedPage(
                  prepared,
                  sheet.source,
                  sheet.fileName ?? fallbackFileName,
                  threshold,
                  glyphs,
                )
              } else {
                await saveGlyphs(prepared.pageIndex, threshold, glyphs)
              }
              if (!active || currentRun !== runId.current) return
              updateSheet(prepared.pageIndex, (current) => ({
                ...current,
                status: 'ready',
                glyphs,
                error: undefined,
              }))
            } catch (error) {
              if (!active || currentRun !== runId.current) return
              updateSheet(prepared.pageIndex, (current) => ({
                ...current,
                status: 'error',
                error: errorMessage(error),
              }))
            }
          }
        } finally {
          if (active && currentRun === runId.current) setIsExtracting(false)
        }
      })()
    }, 180)

    return () => {
      active = false
      window.clearTimeout(timer)
      if (currentRun === runId.current) {
        runId.current += 1
        setIsExtracting(false)
      }
    }
  }, [threshold, extractionTargets])

  const activeSheet = sheets[activePage] ?? emptySheet()
  const glyphsByCell = useMemo(
    () => new Map(activeSheet.glyphs.map((glyph) => [`${glyph.row}:${glyph.column}`, glyph])),
    [activeSheet.glyphs],
  )
  const currentZones = getScanWritingZones(activePage)

  async function processFile(pageIndex: PageIndex, file: File) {
    setSampleError('')
    runId.current += 1
    setIsExtracting(false)
    setActivePage(pageIndex)
    updateSheet(pageIndex, () => ({
      status: 'processing',
      source: file,
      fileName: file.name,
      glyphs: [],
    }))

    const objectUrl = URL.createObjectURL(file)
    const image = new Image()
    try {
      image.src = objectUrl
      await image.decode()
      const prepared = await preparePage(image, pageIndex)
      updateSheet(pageIndex, (current) => ({
        ...current,
        prepared,
        status: 'extracting',
        error: undefined,
      }))
    } catch (error) {
      updateSheet(pageIndex, (current) => ({
        ...current,
        status: 'error',
        error: errorMessage(error),
      }))
    } finally {
      URL.revokeObjectURL(objectUrl)
    }
  }

  async function loadSamplesFromFolder() {
    setSampleError('')
    setIsLoadingSamples(true)
    try {
      const listResponse = await fetch('/__samples/list')
      if (!listResponse.ok) {
        throw new Error(
          'The local samples loader is available only while running npm run dev.',
        )
      }
      const sampleList = (await listResponse.json()) as SampleList
      const groups = [
        { folder: 'Stencils', files: sampleList.stencils, firstPage: 0 },
        {
          folder: 'Variant_Sheets',
          files: sampleList.variants,
          firstPage: 2,
        },
      ] as const
      const loadedFiles: { pageIndex: PageIndex; file: File }[] = []
      const folderMessages: string[] = []

      for (const group of groups) {
        const foundNames = group.files
        if (foundNames.length !== 2) {
          folderMessages.push(
            `${group.folder} found ${foundNames.length} image${foundNames.length === 1 ? '' : 's'}: ${
              foundNames.length > 0 ? foundNames.join(', ') : '(none)'
            }. Using the first two available.`,
          )
        }

        for (const [index, name] of foundNames.slice(0, 2).entries()) {
          const response = await fetch(
            `/__samples/file/${encodeURIComponent(group.folder)}/${encodeURIComponent(name)}`,
          )
          if (!response.ok) {
            throw new Error(`Could not load ${group.folder}/${name}.`)
          }
          const blob = await response.blob()
          loadedFiles.push({
            pageIndex: (group.firstPage + index) as PageIndex,
            file: new File([blob], name, {
              type: blob.type || `image/${name.split('.').pop()?.toLowerCase()}`,
            }),
          })
        }
      }
      await Promise.all(
        loadedFiles.map(({ pageIndex, file }) => processFile(pageIndex, file)),
      )
      setSampleError(
        folderMessages.length > 0
          ? folderMessages.join(' ')
          : `Loaded ${loadedFiles.map(({ file }) => file.name).join(', ')}.`,
      )
    } catch (error) {
      setSampleError(errorMessage(error))
    } finally {
      setIsLoadingSamples(false)
    }
  }

  return (
    <section className="scanner-page">
      <div className="scanner-heading">
        <div>
          <p className="eyebrow"><span className="eyebrow-dot" /> PHASE 02 · SCAN TO GLYPH</p>
          <h1>Your letters,<br />made digital.</h1>
          <p className="scanner-intro">
            Photograph each printed sheet, then review the handwriting extracted from every cell.
          </p>
        </div>
        {import.meta.env.DEV && (
          <button
            className="sample-button"
            type="button"
            onClick={() => void loadSamplesFromFolder()}
            disabled={isLoadingSamples}
          >
            {isLoadingSamples
              ? 'Loading samples…'
              : 'Load from samples folder'}
          </button>
        )}
      </div>

      <div className="scanner-controls">
        <div className="sheet-slots">
          {SCAN_PAGE_INDICES.map((pageIndex) => (
            <SheetUpload
              key={pageIndex}
              pageIndex={pageIndex}
              sheet={sheets[pageIndex] ?? emptySheet()}
              onSelect={processFile}
            />
          ))}
        </div>
        <label className="threshold-control">
          <span className="threshold-title">
            Ink threshold <strong>{threshold.toFixed(2)}</strong>
          </span>
          <input
            type="range"
            min="0.3"
            max="0.9"
            step="0.01"
            value={threshold}
            onChange={(event) => setThreshold(Number(event.currentTarget.value))}
            disabled={extractionTargets.length === 0}
          />
          <span className="threshold-caption">Only glyph extraction reruns as you adjust.</span>
        </label>
      </div>

      {(sampleError || restoreError) && (
        <p className="scan-alert" role="alert">{sampleError || restoreError}</p>
      )}

      <div className="debug-layout">
        <section className="warped-preview">
          <div className="section-heading">
            <div>
              <p className="section-eyebrow">01 — ALIGNED PAGE</p>
              <h2>Debug preview</h2>
            </div>
            <div className="page-tabs" role="tablist" aria-label="Scanned sheet">
              {SCAN_PAGE_INDICES.map((pageIndex) => (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activePage === pageIndex}
                  className={activePage === pageIndex ? 'is-active' : ''}
                  key={pageIndex}
                  onClick={() => setActivePage(pageIndex)}
                >
                  {getScanSlotLabel(pageIndex)}
                </button>
              ))}
            </div>
          </div>
          {activeSheet.prepared ? (
            <>
              <div className="warped-page">
                <BlobImage
                  blob={activeSheet.prepared.previewBlob}
                  alt={`Aligned grayscale ${getScanSlotLabel(activePage)}`}
                />
                <ScanOverlay prepared={activeSheet.prepared} />
              </div>
              <div className="preview-legend">
                <span><i className="legend-cell" /> Cell guides</span>
                <span><i className="legend-baseline" /> Baselines</span>
                <span><i className="legend-marker" /> Markers</span>
              </div>
            </>
          ) : (
            <div className="empty-preview">
              <span className="empty-preview-icon" aria-hidden="true">＋</span>
              <strong>Upload a stencil photo</strong>
              <span>Use a clear, well-lit photo of a completed sheet.</span>
            </div>
          )}
        </section>

        <section className="glyph-results">
          <div className="section-heading">
            <div>
              <p className="section-eyebrow">02 — EXTRACTED CELLS</p>
              <h2>Glyph library</h2>
            </div>
            <span className="glyph-count">
              {activeSheet.glyphs.filter((glyph) => !glyph.missing).length} / {currentZones.length}
            </span>
          </div>
          <div className="glyph-grid">
            {currentZones.map((zone) => (
              <GlyphCard
                key={`${zone.row}:${zone.column}`}
                glyph={glyphsByCell.get(`${zone.row}:${zone.column}`)}
              />
            ))}
          </div>
          <div className="glyph-legend">
            <span><i className="legend-missing" /> Missing</span>
            <span><i className="legend-edge" /> Ink touches zone edge</span>
            {isExtracting && <span className="extracting-status">Updating glyphs…</span>}
          </div>
        </section>
      </div>
    </section>
  )
}

export default ScannerPage
