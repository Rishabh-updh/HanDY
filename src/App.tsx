import { lazy, Suspense, useState } from 'react'
import ScannerPage from './ScannerPage'
import GlyphLibraryPage from './GlyphLibraryPage'
import { STENCIL_LAYOUT } from './stencilLayout'
import WriterPage from './WriterPage'
import './App.css'

const NotesHarvestPage = import.meta.env.DEV
  ? lazy(() => import('./NotesHarvestPage'))
  : null

type DownloadAction = 'stencil' | 'variants'

function App() {
  const [activeView, setActiveView] = useState<
    'stencil' | 'scanner' | 'writer' | 'library' | 'harvest'
  >('stencil')
  const [previewPage, setPreviewPage] = useState(0)
  const [downloadAction, setDownloadAction] = useState<DownloadAction | null>(null)
  const [error, setError] = useState('')
  const { page, grid, cells, markers, instruction, alignmentGuides } = STENCIL_LAYOUT
  const cellsPerPage = grid.columns * grid.rows
  const pointToPageWidthRatio = 25.4 / 72 / page.widthMm * 100
  const previewCells = cells.slice(
    previewPage * cellsPerPage,
    (previewPage + 1) * cellsPerPage,
  )
  const previewZones = grid.writingZones.filter(
    (zone) => zone.pageNumber === previewPage + 1,
  )

  async function handleDownload(action: DownloadAction) {
    setDownloadAction(action)
    setError('')

    try {
      const pdfBytes =
        action === 'stencil'
          ? await (await import('./lib/createStencilPdf')).createStencilPdf()
          : await (await import('./lib/createVariantStencilPdf')).createVariantStencilPdf()
      const pdfBlob = new Blob([new Uint8Array(pdfBytes).buffer], {
        type: 'application/pdf',
      })
      const downloadUrl = URL.createObjectURL(pdfBlob)
      const downloadLink = document.createElement('a')
      downloadLink.href = downloadUrl
      downloadLink.download =
        action === 'stencil'
          ? 'handy-stencil-a4.pdf'
          : 'handy-variant-sheets-a4.pdf'
      document.body.append(downloadLink)
      downloadLink.click()
      downloadLink.remove()
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000)
    } catch (downloadError) {
      console.error('Unable to generate the stencil PDF.', downloadError)
      setError('The stencil could not be created. Please try again.')
    } finally {
      setDownloadAction(null)
    }
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="wordmark" href="/" aria-label="HanDY home">
          <span className="wordmark-icon" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </span>
          <span>HanDY</span>
        </a>
        <nav className="phase-switch" aria-label="Application phase">
          <button
            type="button"
            aria-pressed={activeView === 'stencil'}
            onClick={() => setActiveView('stencil')}
          >
            01 · Stencil
          </button>
          <button
            type="button"
            aria-pressed={activeView === 'scanner'}
            onClick={() => setActiveView('scanner')}
          >
            02 · Scan
          </button>
          <button
            type="button"
            aria-pressed={activeView === 'writer'}
            onClick={() => setActiveView('writer')}
          >
            03 · Write
          </button>
          <button
            type="button"
            aria-pressed={activeView === 'library'}
            onClick={() => setActiveView('library')}
          >
            04 · Library
          </button>
          {import.meta.env.DEV && (
            <button
              type="button"
              aria-pressed={activeView === 'harvest'}
              onClick={() => setActiveView('harvest')}
            >
              05 · Harvest
            </button>
          )}
        </nav>
      </header>

      {activeView === 'stencil' ? (
        <>
      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow"><span className="eyebrow-dot" /> YOUR HANDWRITING, IN THE MAKING</div>
          <h1>A little more<br />you in every word.</h1>
          <p className="intro">
            Start with a simple stencil. Print it, fill in each character,
            and you’re one step closer to making your handwriting your own.
          </p>
          <div className="download-actions">
            <button
              className="download-button"
              type="button"
              onClick={() => void handleDownload('stencil')}
              disabled={downloadAction !== null}
            >
              {downloadAction === 'stencil' ? (
                <>
                  <span className="spinner" aria-hidden="true" />
                  Preparing your stencil
                </>
              ) : (
                <>
                  Download stencil
                  <svg aria-hidden="true" viewBox="0 0 20 20" fill="none">
                    <path d="M10 2.75v9.5m0 0 3.75-3.75M10 12.25 6.25 8.5M3.5 13.25v2.5c0 .55.45 1 1 1h11c.55 0 1-.45 1-1v-2.5" />
                  </svg>
                </>
              )}
            </button>
            <button
              className="variant-download-button"
              type="button"
              onClick={() => void handleDownload('variants')}
              disabled={downloadAction !== null}
            >
              {downloadAction === 'variants'
                ? 'Preparing variant sheets…'
                : 'Download variant sheets'}
            </button>
          </div>
          {error && <p className="error-message" role="alert">{error}</p>}
          <div className="download-note">
            <span className="note-icon" aria-hidden="true">A4</span>
            <span>
              {page.count} printable pages{' '}
              <span className="note-separator">·</span>
              {' '}{cells.length} labeled cells
            </span>
          </div>
        </div>

        <div className="preview-wrap" aria-label="Preview of the printable handwriting stencil">
          <div className="preview-caption">
            <span>THE STARTING POINT</span>
            <div className="preview-page-switch" role="group" aria-label="Stencil preview page">
              {Array.from({ length: page.count }, (_, index) => (
                <button
                  type="button"
                  key={index}
                  aria-label={`Preview page ${index + 1}`}
                  aria-pressed={previewPage === index}
                  onClick={() => setPreviewPage(index)}
                >
                  {String(index + 1).padStart(2, '0')}
                </button>
              ))}
            </div>
          </div>
          <div
            className="paper"
            style={{ aspectRatio: `${page.widthMm} / ${page.heightMm}` }}
          >
            {markers.positions.map((marker) => (
              <span
                className="marker"
                key={`${marker.xMm}-${marker.yMm}`}
                style={{
                  top: `${marker.yMm / page.heightMm * 100}%`,
                  left: `${marker.xMm / page.widthMm * 100}%`,
                  width: `${markers.sizeMm / page.widthMm * 100}%`,
                  height: `${markers.sizeMm / page.heightMm * 100}%`,
                  backgroundColor: markers.fillColorHex,
                }}
              >
                {marker.orientationDot && (
                  <span
                    className="orientation-dot"
                    style={{
                      width: `${markers.orientationDot.sizeMm / markers.sizeMm * 100}%`,
                      height: `${markers.orientationDot.sizeMm / markers.sizeMm * 100}%`,
                      backgroundColor: markers.orientationDot.colorHex,
                    }}
                  />
                )}
              </span>
            ))}
            <div
              className="paper-instruction"
              style={{
                top: `${instruction.yMm / page.heightMm * 100}%`,
                left: `${instruction.xMm / page.widthMm * 100}%`,
                color: instruction.colorHex,
                fontSize: `${instruction.sizePt * pointToPageWidthRatio}cqw`,
              }}
            >
              {instruction.text}
            </div>
            <div
              className="paper-grid"
              aria-hidden="true"
              style={{
                top: `${grid.yMm / page.heightMm * 100}%`,
                left: `${grid.xMm / page.widthMm * 100}%`,
                width: `${grid.columns * grid.cellSizeMm / page.widthMm * 100}%`,
                height: `${grid.rows * grid.cellSizeMm / page.heightMm * 100}%`,
                gridTemplateColumns: `repeat(${grid.columns}, minmax(0, 1fr))`,
                gridTemplateRows: `repeat(${grid.rows}, minmax(0, 1fr))`,
              }}
            >
              {previewCells.map((cell, index) => {
                const zone = previewZones[index]
                if (!zone) return null

                return (
                  <div
                    className="preview-cell"
                    key={`${cell.character}-${index}`}
                    style={{
                      borderColor: grid.borderColorHex,
                      borderWidth: `${grid.borderThicknessPt * pointToPageWidthRatio}cqw`,
                    }}
                  >
                    <span
                      className="preview-label"
                      style={{
                        height: `${grid.labelStripRatio * 100}%`,
                        color: grid.labelColorHex,
                        fontSize: `${grid.labelSizePt * pointToPageWidthRatio}cqw`,
                      }}
                    >
                      {cell.label}
                    </span>
                    <i
                      className="label-divider"
                      style={{
                        top: `${grid.labelStripRatio * 100}%`,
                        borderTopColor: grid.dividerColorHex,
                        borderTopWidth: `${grid.dividerThicknessPt * pointToPageWidthRatio}cqw`,
                      }}
                    />
                    <i
                      className="baseline-line"
                      style={{
                        bottom: `${grid.baselineFromBottomRatio * 100}%`,
                        borderTopColor: grid.baselineColorHex,
                        borderTopWidth: `${grid.baselineThicknessPt * pointToPageWidthRatio}cqw`,
                      }}
                    />
                    {zone.alignmentGuide && (
                      <i
                        className={`writing-guide writing-guide-${zone.alignmentGuide.kind}`}
                        style={{
                          bottom: `${(grid.cellSizeMm * grid.baselineFromBottomRatio + zone.alignmentGuide.offsetMmAboveBaseline) / grid.cellSizeMm * 100}%`,
                          left: '50%',
                          width: `${alignmentGuides.markLengthMm / grid.cellSizeMm * 100}%`,
                          transform: 'translateX(-50%)',
                          borderTopColor: alignmentGuides.colorHex,
                          borderTopWidth: `${alignmentGuides.thicknessPt * pointToPageWidthRatio}cqw`,
                        }}
                      />
                    )}
                  </div>
                )
              })}
            </div>
          </div>
          <div className="preview-footer">
            <span><span className="footer-swatch" /> Dotted: height guides · blue: baseline</span>
            <span>PRINT AT 100%</span>
          </div>
        </div>
      </section>

      <footer className="bottom-note">
        <span>Made for the way you write.</span>
        <span className="footer-index">H · 001</span>
      </footer>
        </>
      ) : activeView === 'scanner' ? (
        <>
          <ScannerPage />
          <footer className="bottom-note">
            <span>Made for the way you write.</span>
            <span className="footer-index">H · 002</span>
          </footer>
        </>
      ) : activeView === 'writer' ? (
        <>
          <WriterPage />
          <footer className="bottom-note">
            <span>Made for the way you write.</span>
            <span className="footer-index">H · 003</span>
          </footer>
        </>
      ) : import.meta.env.DEV && activeView === 'harvest' && NotesHarvestPage ? (
        <Suspense fallback={<div className="glyph-library-empty">Loading notes harvester…</div>}>
          <NotesHarvestPage />
        </Suspense>
      ) : (
        <>
          <GlyphLibraryPage />
          <footer className="bottom-note">
            <span>Made for the way you write.</span>
            <span className="footer-index">H · 004</span>
          </footer>
        </>
      )}
    </main>
  )
}

export default App
