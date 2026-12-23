import { useEffect, useMemo, useRef, useState } from 'react'
import {
  deleteStoredGlyph,
  estimateIndexedDbBytes,
  getGlyphStorageCapMb,
  loadAllStoredGlyphs,
  mergeStoredGlyphs,
  setGlyphStorageCapMb,
} from './lib/glyphDatabase'
import {
  createGlyphLibraryBackup,
  getGlyphVariantKey,
  parseGlyphLibraryBackup,
} from './lib/glyphLibraryBackup'
import type { ExtractedGlyph } from './lib/scanStencil'
import { STENCIL_LAYOUT } from './stencilLayout'
import './GlyphLibraryPage.css'

const DIAGNOSTIC_CHARACTERS = new Set(['!', '?', ':', ';', '"'])
const inkComponentCache = new WeakMap<Blob, Promise<string[]>>()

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

function findInkComponents(blob: Blob) {
  const cached = inkComponentCache.get(blob)
  if (cached) return cached
  const promise = createInkComponentPreviews(blob).catch((error: unknown) => {
    inkComponentCache.delete(blob)
    throw error
  })
  inkComponentCache.set(blob, promise)
  return promise
}

async function createInkComponentPreviews(blob: Blob) {
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Could not inspect the glyph ink components.')
    context.drawImage(bitmap, 0, 0)
    const source = context.getImageData(0, 0, bitmap.width, bitmap.height)
    const visited = new Uint8Array(bitmap.width * bitmap.height)
    const components: number[][] = []

    for (let index = 0; index < visited.length; index += 1) {
      if (visited[index] || (source.data[index * 4 + 3] ?? 0) < 32) continue
      const pixels = [index]
      const component: number[] = []
      visited[index] = 1
      for (let cursor = 0; cursor < pixels.length; cursor += 1) {
        const pixelIndex = pixels[cursor]
        if (pixelIndex === undefined) continue
        component.push(pixelIndex)
        const x = pixelIndex % bitmap.width
        const y = Math.floor(pixelIndex / bitmap.width)
        for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
          for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
            if (offsetX === 0 && offsetY === 0) continue
            const nextX = x + offsetX
            const nextY = y + offsetY
            if (
              nextX < 0 ||
              nextX >= bitmap.width ||
              nextY < 0 ||
              nextY >= bitmap.height
            ) {
              continue
            }
            const nextIndex = nextY * bitmap.width + nextX
            if (
              visited[nextIndex] ||
              (source.data[nextIndex * 4 + 3] ?? 0) < 32
            ) {
              continue
            }
            visited[nextIndex] = 1
            pixels.push(nextIndex)
          }
        }
      }
      components.push(component)
    }

    return components.map((component) => {
      let left = bitmap.width
      let top = bitmap.height
      let right = 0
      let bottom = 0
      for (const index of component) {
        const x = index % bitmap.width
        const y = Math.floor(index / bitmap.width)
        left = Math.min(left, x)
        top = Math.min(top, y)
        right = Math.max(right, x)
        bottom = Math.max(bottom, y)
      }
      const width = right - left + 1
      const height = bottom - top + 1
      const componentCanvas = document.createElement('canvas')
      componentCanvas.width = width
      componentCanvas.height = height
      const componentContext = componentCanvas.getContext('2d')
      if (!componentContext) {
        throw new Error('Could not prepare an ink component preview.')
      }
      const output = componentContext.createImageData(width, height)
      for (const index of component) {
        const x = index % bitmap.width
        const y = Math.floor(index / bitmap.width)
        const sourceOffset = index * 4
        const targetOffset = ((y - top) * width + x - left) * 4
        output.data.set(
          source.data.subarray(sourceOffset, sourceOffset + 4),
          targetOffset,
        )
      }
      componentContext.putImageData(output, 0, 0)
      return componentCanvas.toDataURL('image/png')
    })
  } finally {
    bitmap.close()
  }
}

function InkComponentsPreview({ glyph }: { glyph: ExtractedGlyph }) {
  const [components, setComponents] = useState<string[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void findInkComponents(glyph.blob)
      .then((result) => {
        if (active) setComponents(result)
      })
      .catch((componentError: unknown) => {
        if (!active) return
        setError(
          componentError instanceof Error
            ? componentError.message
            : 'Could not inspect ink components.',
        )
      })
    return () => {
      active = false
    }
  }, [glyph.blob])

  return (
    <div className="glyph-ink-components">
      <span>
        {error
          ? error
          : components === null
            ? 'Finding separate ink components…'
            : `Separate ink components · ${components.length}`}
      </span>
      {components && (
        <div className="glyph-ink-component-list">
          {components.map((src, index) => (
            <img
              key={`${glyph.id}-component-${index}`}
              src={src}
              alt={`${glyph.label} ink component ${index + 1}`}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function median(values: number[]) {
  const ordered = values.filter(Number.isFinite).sort((left, right) => left - right)
  const middle = Math.floor(ordered.length / 2)
  if (ordered.length === 0) return 0
  return ordered.length % 2 === 0
    ? ((ordered[middle - 1] ?? 0) + (ordered[middle] ?? 0)) / 2
    : ordered[middle] ?? 0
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
  const [sourceFilter, setSourceFilter] = useState<'all' | 'stencil' | 'notes'>('all')
  const [isLoading, setIsLoading] = useState(true)
  const [deletingId, setDeletingId] = useState('')
  const [error, setError] = useState('')
  const [exportMessage, setExportMessage] = useState('')
  const [isExporting, setIsExporting] = useState(false)
  const [storageBytes, setStorageBytes] = useState(0)
  const [storageCapMb, setStorageCapMb] = useState(500)
  const backupInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let active = true
    void Promise.all([
      loadAllStoredGlyphs(),
      estimateIndexedDbBytes(),
      Promise.resolve().then(() => getGlyphStorageCapMb()),
    ])
      .then(([storedGlyphs, size, capMb]) => {
        if (active) {
          setGlyphs(storedGlyphs.filter((glyph) => !glyph.missing))
          setStorageBytes(size)
          setStorageCapMb(capMb)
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
    for (const glyph of glyphs.filter(
      (item) =>
        sourceFilter === 'all' || (item.source ?? 'stencil') === sourceFilter,
    )) {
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
  }, [glyphs, sourceFilter])

  const readiness = useMemo(() => {
    const labels = new Set(
      glyphs
        .filter((glyph) => (glyph.source ?? 'stencil') === 'stencil')
        .map((glyph) => glyph.label),
    )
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
      setStorageBytes(await estimateIndexedDbBytes())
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
      setStorageBytes(await estimateIndexedDbBytes())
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

  function updateStorageCap(value: number) {
    setStorageCapMb(value)
    try {
      setGlyphStorageCapMb(value)
    } catch (storageError) {
      setError(
        storageError instanceof Error
          ? storageError.message
          : 'Could not save the storage cap.',
      )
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

      <section className="glyph-storage-settings" aria-label="Local glyph storage">
        <div>
          <strong>Approximate IndexedDB usage</strong>
          <span>
            {(storageBytes / (1024 * 1024)).toFixed(1)} MB used · {storageCapMb} MB cap
          </span>
        </div>
        <label>
          Storage cap · {storageCapMb} MB
          <input
            type="range"
            min="50"
            max="2000"
            step="50"
            value={storageCapMb}
            onChange={(event) => updateStorageCap(Number(event.currentTarget.value))}
          />
        </label>
      </section>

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
      ) : (
        <div className="glyph-source-filter">
          <label>
            Show source
            <select
              value={sourceFilter}
              onChange={(event) => {
                const value = event.currentTarget.value
                if (value === 'all' || value === 'stencil' || value === 'notes') {
                  setSourceFilter(value)
                }
              }}
            >
              <option value="all">All glyphs</option>
              <option value="stencil">Stencil</option>
              <option value="notes">Notes</option>
            </select>
          </label>
          <span>
            {groups.reduce((total, group) => total + group.variants.length, 0)} visible variants
          </span>
        </div>
      )}

      {isLoading ? null : groups.length === 0 ? (
        <div className="glyph-library-empty">
          <strong>No handwriting saved yet.</strong>
          <span>
            {sourceFilter === 'notes'
              ? 'No notes glyphs are saved yet. Open Harvest from notes in development to review local pages.'
              : 'Scan a stencil sheet to add glyphs and their variants here.'}
          </span>
        </div>
      ) : (
        <div className="glyph-character-groups">
          {groups.map(({ character, variants }) => {
            const medianHeightMm = median(variants.map((glyph) => glyph.hMm))
            const stencilCount = glyphs.filter(
              (glyph) =>
                glyph.char === character &&
                (glyph.source ?? 'stencil') === 'stencil',
            ).length
            const notesCount = glyphs.filter(
              (glyph) => glyph.char === character && glyph.source === 'notes',
            ).length
            return (
              <section className="glyph-character-group" key={character}>
                <h2>
                  {character === ' ' ? 'Space' : character}
                  <small>{stencilCount} stencil · {notesCount} notes</small>
                </h2>
                <div className="library-variant-grid">
                  {variants.map((glyph) => {
                    const heightDeviationPct =
                      medianHeightMm > 0
                        ? ((glyph.hMm - medianHeightMm) / medianHeightMm) * 100
                        : 0
                    const heightOutlier = Math.abs(heightDeviationPct) > 25
                    return (
                      <article
                        className={`library-variant-card${heightOutlier ? ' library-variant-card--height-outlier' : ''}`}
                        key={glyph.id}
                      >
                        <div className="library-variant-image">
                          <GlyphImage glyph={glyph} />
                        </div>
                        <div className="library-variant-info">
                          <strong>{glyph.label}</strong>
                          <span>
                            {glyph.wMm.toFixed(1)} × {glyph.hMm.toFixed(1)} mm
                          </span>
                          <span>
                            {(glyph.source ?? 'stencil') === 'notes'
                              ? `Notes · page ${glyph.sourcePage ?? '—'}, line ${glyph.sourceLine ?? '—'}`
                              : 'Stencil'}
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
                        {heightOutlier && (
                          <span className="glyph-height-outlier" role="status">
                            Height {heightDeviationPct > 0 ? '+' : ''}
                            {heightDeviationPct.toFixed(0)}% vs this character’s
                            median ({medianHeightMm.toFixed(2)} mm)
                          </span>
                        )}
                        {DIAGNOSTIC_CHARACTERS.has(glyph.char) && (
                          <InkComponentsPreview glyph={glyph} />
                        )}
                      </article>
                    )
                  })}
                </div>
              </section>
            )
          })}
        </div>
      )}
    </section>
  )
}

export default GlyphLibraryPage
