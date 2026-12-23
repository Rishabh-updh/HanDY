import { useEffect, useMemo, useRef, useState } from 'react'
import {
  deleteStoredGlyph,
  loadAllStoredGlyphs,
  mergeStoredGlyphs,
} from './lib/glyphDatabase'
import {
  createGlyphLibraryBackup,
  getGlyphVariantKey,
  parseGlyphLibraryBackup,
} from './lib/glyphLibraryBackup'
import type { ExtractedGlyph } from './lib/scanStencil'
import { STENCIL_LAYOUT } from './stencilLayout'
import './GlyphLibraryPage.css'

function GlyphImage({ glyph }: { glyph: ExtractedGlyph }) {
  const imageRef = useRef<HTMLImageElement>(null)

  useEffect(() => {
    const url = URL.createObjectURL(glyph.blob)
    const image = imageRef.current
    if (image) image.src = url
    return () => {
      URL.revokeObjectURL(url)
      image?.removeAttribute('src')
    }
  }, [glyph.blob])

  return <img ref={imageRef} alt={`${glyph.label} handwriting sample`} />
}

function blobAsDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('Could not encode a saved glyph image.'))
    reader.onerror = () => reject(reader.error ?? new Error('Could not read a saved glyph image.'))
    reader.readAsDataURL(blob)
  })
}

function GlyphLibraryPage() {
  const [glyphs, setGlyphs] = useState<ExtractedGlyph[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [deletingId, setDeletingId] = useState('')
  const [error, setError] = useState('')
  const [exportMessage, setExportMessage] = useState('')
  const [isExporting, setIsExporting] = useState(false)
  const backupInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let active = true
    void loadAllStoredGlyphs()
      .then((storedGlyphs) => {
        if (active) {
          setGlyphs(storedGlyphs.filter((glyph) => !glyph.missing))
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : 'Could not load the glyph library.',
          )
        }
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  const groups = useMemo(() => {
    const grouped = new Map<string, ExtractedGlyph[]>()
    for (const glyph of glyphs) {
      const variants = grouped.get(glyph.char) ?? []
      variants.push(glyph)
      grouped.set(glyph.char, variants)
    }
    return [...grouped.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([character, variants]) => ({
        character,
        variants: variants.sort(
          (left, right) => (left.variant ?? 1) - (right.variant ?? 1),
        ),
      }))
  }, [glyphs])

  const readiness = useMemo(() => {
    const labels = new Set(glyphs.map((glyph) => glyph.label))
    const standardSlots = STENCIL_LAYOUT.grid.writingZones
    const variantSlots = STENCIL_LAYOUT.variantSheets.writingZones
    const standardCaptured = standardSlots.filter((slot) => labels.has(slot.label)).length
    const variantsCaptured = variantSlots.filter(
      (slot) => typeof slot.label === 'string' && labels.has(slot.label),
    ).length
    const variantCharacters = new Set(
      variantSlots
        .map((slot) => slot.character)
        .filter((character): character is string => typeof character === 'string'),
    )
    const variantCoverage = [...variantCharacters].filter((character) =>
      variantSlots
        .filter((slot) => slot.character === character)
        .every((slot) => typeof slot.label === 'string' && labels.has(slot.label)),
    ).length
    return {
      standardCaptured,
      standardTotal: standardSlots.length,
      variantsCaptured,
      variantsTotal: variantSlots.length,
      variantCoverage,
      variantCharacterTotal: variantCharacters.size,
    }
  }, [glyphs])

  async function removeGlyph(glyph: ExtractedGlyph) {
    setDeletingId(glyph.id)
    setError('')
    try {
      await deleteStoredGlyph(glyph.id)
      setGlyphs((current) => current.filter((item) => item.id !== glyph.id))
    } catch (deleteError) {
      setError(
        deleteError instanceof Error
          ? deleteError.message
          : `Could not delete ${glyph.label}.`,
      )
    } finally {
      setDeletingId('')
    }
  }

  async function exportTrainingDataset() {
    if (glyphs.length === 0) return
    setIsExporting(true)
    setExportMessage('Preparing the local dataset…')
    try {
      const samples = await Promise.all(
        glyphs.map(async (glyph) => ({
          character: glyph.char,
          label: glyph.label,
          variant: glyph.variant ?? 1,
          pageIndex: glyph.pageIndex,
          widthMm: glyph.wMm,
          heightMm: glyph.hMm,
          baselineOffsetMm: glyph.offsetBelowBaselineMm,
          inkAreaPx: glyph.inkAreaPx,
          touchesEdge: glyph.touchesEdge,
          mimeType: glyph.blob.type || 'image/png',
          imageDataUrl: await blobAsDataUrl(glyph.blob),
        })),
      )
      const dataset = {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        source: 'HanDY local glyph library',
        sampleCount: samples.length,
        samples,
      }
      const file = new Blob([JSON.stringify(dataset)], {
        type: 'application/json',
      })
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = 'handy-local-glyph-dataset.json'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setExportMessage(`Prepared ${samples.length} saved glyph samples locally.`)
    } catch (exportError) {
      setExportMessage(
        exportError instanceof Error
          ? exportError.message
          : 'Could not prepare the local dataset.',
      )
    } finally {
      setIsExporting(false)
    }
  }

  async function exportGlyphLibrary() {
    setIsExporting(true)
    setError('')
    setExportMessage('Preparing the library backup…')
    try {
      const allGlyphs = (await loadAllStoredGlyphs()).filter(
        (glyph) => !glyph.missing,
      )
      const backup = await createGlyphLibraryBackup(allGlyphs)
      const file = new Blob([JSON.stringify(backup)], {
        type: 'application/json',
      })
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = 'handy-glyph-library.json'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setExportMessage(`Exported ${allGlyphs.length} glyph records locally.`)
    } catch (exportError) {
      setError(
        exportError instanceof Error
          ? exportError.message
          : 'Could not export the glyph library.',
      )
    } finally {
      setIsExporting(false)
    }
  }

  async function importGlyphLibrary(file: File) {
    setIsExporting(true)
    setError('')
    setExportMessage('Reading the library backup…')
    try {
      const importedGlyphs = await parseGlyphLibraryBackup(file)
      const existingGlyphs = await loadAllStoredGlyphs()
      const existingVariants = new Set(existingGlyphs.map(getGlyphVariantKey))
      const conflictCount = importedGlyphs.filter((glyph) =>
        existingVariants.has(getGlyphVariantKey(glyph)),
      ).length
      const overwriteConflicts =
        conflictCount === 0 ||
        window.confirm(
          `${conflictCount} character + variant conflict${conflictCount === 1 ? '' : 's'} found. Overwrite the existing glyphs? Choose Cancel to keep existing conflicts and import only new variants.`,
        )
      const result = await mergeStoredGlyphs(
        importedGlyphs,
        overwriteConflicts,
      )
      const updatedGlyphs = await loadAllStoredGlyphs()
      setGlyphs(updatedGlyphs.filter((glyph) => !glyph.missing))
      setExportMessage(
        `Imported ${result.added} new glyphs; replaced ${result.replaced}; kept ${result.skipped} existing conflicts.`,
      )
    } catch (importError) {
      setError(
        importError instanceof Error
          ? importError.message
          : 'Could not import this glyph library backup.',
      )
    } finally {
      setIsExporting(false)
    }
  }

  return (
    <section className="glyph-library-page">
      <header className="glyph-library-heading">
        <div>
          <p className="eyebrow"><span className="eyebrow-dot" /> YOUR STORED HANDWRITING</p>
          <h1>Glyph library</h1>
          <p className="glyph-library-intro">
            Review captured variants and remove samples you do not want to use.
          </p>
        </div>
        <span className="glyph-library-count">
          {isLoading ? 'Loading…' : `${glyphs.length} glyph${glyphs.length === 1 ? '' : 's'}`}
        </span>
      </header>

      {error && <p className="glyph-library-error" role="alert">{error}</p>}

      {!isLoading && (
        <section className="glyph-readiness" aria-labelledby="glyph-readiness-title">
          <div>
            <p className="eyebrow">LOCAL MODEL DATA</p>
            <h2 id="glyph-readiness-title">Training data readiness</h2>
            <p>
              These counts show how much of the stencil library is saved on this
              device. More handwritten variants give a future local model more
              of your real letter shapes to learn from.
            </p>
          </div>
          <div className="glyph-readiness-metrics">
            <div>
              <strong>{readiness.standardCaptured} / {readiness.standardTotal}</strong>
              <span>standard characters saved</span>
            </div>
            <div>
              <strong>{readiness.variantsCaptured} / {readiness.variantsTotal}</strong>
              <span>variant samples saved</span>
            </div>
            <div>
              <strong>{readiness.variantCoverage} / {readiness.variantCharacterTotal}</strong>
              <span>letters with all three extra variants</span>
            </div>
          </div>
          <p className="glyph-readiness-next">
            Next: finish the standard sheet, then scan the variant sheets for
            e, t, a, o, i, n, s, r, h, l, d, c, u, m, g, y, p, b, w, and f.
            Model training is not active yet; the current calibration only
            measures saved scans locally.
          </p>
          <div className="glyph-export-row">
            <button
              className="glyph-export-button"
              type="button"
              disabled={isExporting}
              onClick={() => void exportGlyphLibrary()}
            >
              {isExporting ? 'Working…' : 'Export library'}
            </button>
            <button
              className="glyph-export-button"
              type="button"
              disabled={isExporting}
              onClick={() => backupInputRef.current?.click()}
            >
              Import library
            </button>
            <input
              ref={backupInputRef}
              className="glyph-library-file-input"
              type="file"
              accept=".json,application/json"
              aria-label="Choose a HanDY glyph library backup"
              disabled={isExporting}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                if (file) void importGlyphLibrary(file)
                event.currentTarget.value = ''
              }}
            />
            <button
              className="glyph-export-button"
              type="button"
              disabled={glyphs.length === 0 || isExporting}
              onClick={() => void exportTrainingDataset()}
            >
              {isExporting ? 'Preparing dataset…' : 'Download local dataset'}
            </button>
            <span>
              Backups include all glyph data and stay on this device unless you move the file.
            </span>
          </div>
          {exportMessage && (
            <p className="glyph-readiness-next" role="status">
              {exportMessage}
            </p>
          )}
        </section>
      )}

      {isLoading ? (
        <div className="glyph-library-empty">Loading your saved glyphs…</div>
      ) : groups.length === 0 ? (
        <div className="glyph-library-empty">
          <strong>No handwriting saved yet.</strong>
          <span>Scan a stencil sheet to add glyphs and their variants here.</span>
        </div>
      ) : (
        <div className="glyph-character-groups">
          {groups.map(({ character, variants }) => (
            <section className="glyph-character-group" key={character}>
              <h2>{character === ' ' ? 'Space' : character}</h2>
              <div className="library-variant-grid">
                {variants.map((glyph) => (
                  <article className="library-variant-card" key={glyph.id}>
                    <div className="library-variant-image">
                      <GlyphImage glyph={glyph} />
                    </div>
                    <div className="library-variant-info">
                      <strong>{glyph.label}</strong>
                      <span>
                        {glyph.wMm.toFixed(1)} × {glyph.hMm.toFixed(1)} mm
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={`Delete ${glyph.label}`}
                      disabled={deletingId === glyph.id}
                      onClick={() => void removeGlyph(glyph)}
                    >
                      {deletingId === glyph.id ? 'Removing…' : 'Delete'}
                    </button>
                  </article>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </section>
  )
}

export default GlyphLibraryPage
