import { useEffect, useMemo, useRef, useState } from 'react'
import { loadAllStoredGlyphs } from './lib/glyphDatabase'
import {
  renderPage,
  type HandwritingSettings,
  type RealismEffect,
  type RealismSettings,
} from './lib/renderHandwriting'
import type { ExtractedGlyph } from './lib/scanStencil'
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
      void renderPage(text, settings, glyphs, seed)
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
  }, [text, settings, glyphs, seed, glyphsLoaded, glyphLoadError])

  const usableGlyphCount = useMemo(
    () => glyphs.filter((glyph) => !glyph.missing).length,
    [glyphs],
  )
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

  async function downloadPreviewPdf() {
    setIsExporting(true)
    setExportError('')
    try {
      const { PDFDocument } = await import('pdf-lib')
      const pdf = await PDFDocument.create()
      for (const canvas of renderedPages) {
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
      }

      const pdfBytes = await pdf.save()
      const pdfBlob = new Blob([new Uint8Array(pdfBytes).buffer], {
        type: 'application/pdf',
      })
      const downloadUrl = URL.createObjectURL(pdfBlob)
      const downloadLink = document.createElement('a')
      downloadLink.href = downloadUrl
      downloadLink.download = 'handy-handwriting-a4.pdf'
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
    }
  }

  return (
    <section className="writer-page">
      <div className="writer-heading">
        <div>
          <p className="eyebrow"><span className="eyebrow-dot" /> PHASE 03 · TEXT TO HANDWRITING</p>
          <h1>Make it sound<br />like you.</h1>
          <p className="writer-intro">
            Type a note and see it rendered with the letters you captured.
          </p>
        </div>
        <div className="writer-library-status">
          <span className="library-status-dot" />
          {glyphsLoaded ? `${usableGlyphCount} glyphs available` : 'Loading glyphs…'}
        </div>
      </div>

      <div className="writer-layout">
        <aside className="writer-controls">
          <label className="writer-text-label" htmlFor="handwriting-text">Your text</label>
          <textarea
            id="handwriting-text"
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
            rows={6}
            spellCheck={false}
          />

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
                disabled={isExporting || isRendering || renderedPages.length === 0}
              >
                {isExporting ? 'Preparing PDF…' : 'Download PDF'}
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

          {missingCharacters.length > 0 && (
            <p className="missing-characters">
              <strong>Missing characters:</strong>{' '}
              {missingCharacters.map((character) => (
                <code key={character}>{character}</code>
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
