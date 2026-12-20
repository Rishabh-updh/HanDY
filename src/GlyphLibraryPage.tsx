import { useEffect, useMemo, useRef, useState } from 'react'
import {
  deleteStoredGlyph,
  loadAllStoredGlyphs,
} from './lib/glyphDatabase'
import type { ExtractedGlyph } from './lib/scanStencil'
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

function GlyphLibraryPage() {
  const [glyphs, setGlyphs] = useState<ExtractedGlyph[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [deletingId, setDeletingId] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void loadAllStoredGlyphs()
      .then((storedGlyphs) => {
        if (active) setGlyphs(storedGlyphs.filter((glyph) => !glyph.missing))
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
