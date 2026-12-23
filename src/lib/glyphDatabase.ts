import type { ExtractedGlyph, PageIndex, PreparedPage } from './scanStencil'
import { getScanSlotLabel } from '../stencilLayout'

const DATABASE_NAME = 'handy-glyph-library'
const DATABASE_VERSION = 1
const PAGE_STORE = 'scanned-pages'
const GLYPH_STORE = 'glyphs'
const GLYPH_LIBRARY_CHANGE_EVENT = 'handy-glyph-library-changed'

export type StoredPage = {
  pageIndex: PageIndex
  fileName: string
  source: Blob
  warpedGray: Uint8Array
  previewBlob: Blob
  detectedMarkers: PreparedPage['detectedMarkers']
  threshold: number
  updatedAt: number
}

let databasePromise: Promise<IDBDatabase> | undefined

function notifyGlyphLibraryChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(GLYPH_LIBRARY_CHANGE_EVENT))
  }
}

export function subscribeToGlyphLibraryChanges(listener: () => void) {
  window.addEventListener(GLYPH_LIBRARY_CHANGE_EVENT, listener)
  return () => window.removeEventListener(GLYPH_LIBRARY_CHANGE_EVENT, listener)
}

function openDatabase() {
  if (databasePromise) return databasePromise

  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(PAGE_STORE)) {
        database.createObjectStore(PAGE_STORE, { keyPath: 'pageIndex' })
      }
      if (!database.objectStoreNames.contains(GLYPH_STORE)) {
        const glyphs = database.createObjectStore(GLYPH_STORE, { keyPath: 'id' })
        glyphs.createIndex('pageIndex', 'pageIndex')
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Could not open glyph storage.'))
    request.onblocked = () => reject(new Error('Glyph storage is blocked by another tab.'))
  })

  return databasePromise
}

function transactionComplete(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Could not save glyph data.'))
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Glyph storage transaction was aborted.'))
  })
}

export async function saveProcessedPage(
  prepared: PreparedPage,
  source: Blob,
  fileName: string,
  threshold: number,
  glyphs: ExtractedGlyph[],
) {
  const database = await openDatabase()
  const transaction = database.transaction([PAGE_STORE, GLYPH_STORE], 'readwrite')
  const done = transactionComplete(transaction)
  const pages = transaction.objectStore(PAGE_STORE)
  const storedPage: StoredPage = {
    pageIndex: prepared.pageIndex,
    fileName,
    source,
    warpedGray: prepared.warpedGray,
    previewBlob: prepared.previewBlob,
    detectedMarkers: prepared.detectedMarkers,
    threshold,
    updatedAt: Date.now(),
  }

  pages.put(storedPage)
  for (const glyph of glyphs) {
    transaction.objectStore(GLYPH_STORE).put(glyph)
  }
  await done
  if (glyphs.length > 0) notifyGlyphLibraryChanged()
}

export async function saveGlyphs(
  pageIndex: PageIndex,
  threshold: number,
  glyphs: ExtractedGlyph[],
) {
  const database = await openDatabase()
  const transaction = database.transaction([PAGE_STORE, GLYPH_STORE], 'readwrite')
  const done = transactionComplete(transaction)
  const pages = transaction.objectStore(PAGE_STORE)
  const pageRequest = pages.get(pageIndex)

  pageRequest.onsuccess = () => {
    const storedPage = pageRequest.result as StoredPage | undefined
    if (storedPage) {
      pages.put({ ...storedPage, threshold, updatedAt: Date.now() })
    }
    const store = transaction.objectStore(GLYPH_STORE)
    for (const glyph of glyphs) store.put(glyph)
  }
  pageRequest.onerror = () => transaction.abort()

  await done
  if (glyphs.length > 0) notifyGlyphLibraryChanged()
}

export async function loadStoredPage(pageIndex: PageIndex) {
  const database = await openDatabase()
  const transaction = database.transaction(PAGE_STORE, 'readonly')
  const request = transaction.objectStore(PAGE_STORE).get(pageIndex)
  return new Promise<StoredPage | undefined>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as StoredPage | undefined)
    request.onerror = () =>
      reject(request.error ?? new Error(`Could not load ${getScanSlotLabel(pageIndex)}.`))
  })
}

export async function loadStoredGlyphs(pageIndex: PageIndex) {
  const database = await openDatabase()
  const transaction = database.transaction(GLYPH_STORE, 'readonly')
  const request = transaction
    .objectStore(GLYPH_STORE)
    .index('pageIndex')
    .getAll(IDBKeyRange.only(pageIndex))
  return new Promise<ExtractedGlyph[]>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as ExtractedGlyph[])
    request.onerror = () =>
      reject(request.error ?? new Error(`Could not load ${getScanSlotLabel(pageIndex)} glyphs.`))
  })
}

export async function loadAllStoredGlyphs() {
  const database = await openDatabase()
  const transaction = database.transaction(GLYPH_STORE, 'readonly')
  const request = transaction.objectStore(GLYPH_STORE).getAll()
  return new Promise<ExtractedGlyph[]>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as ExtractedGlyph[])
    request.onerror = () =>
      reject(request.error ?? new Error('Could not load the glyph library.'))
  })
}

export async function mergeStoredGlyphs(
  importedGlyphs: ExtractedGlyph[],
  overwriteConflicts: boolean,
) {
  const database = await openDatabase()
  const transaction = database.transaction(GLYPH_STORE, 'readwrite')
  const done = transactionComplete(transaction)
  const store = transaction.objectStore(GLYPH_STORE)
  const request = store.getAll()
  let mergeError: unknown
  const result = { added: 0, replaced: 0, skipped: 0 }

  request.onsuccess = () => {
    try {
      const byVariant = new Map(
        (request.result as ExtractedGlyph[]).map((glyph) => [
          `${glyph.char}\u0000${glyph.variant ?? 1}`,
          glyph,
        ]),
      )
      const ids = new Set(
        (request.result as ExtractedGlyph[]).map((glyph) => glyph.id),
      )

      for (const glyph of importedGlyphs) {
        const key = `${glyph.char}\u0000${glyph.variant ?? 1}`
        const conflict = byVariant.get(key)
        if (conflict && !overwriteConflicts) {
          result.skipped += 1
          continue
        }
        if (conflict) {
          store.delete(conflict.id)
          ids.delete(conflict.id)
          result.replaced += 1
        } else {
          result.added += 1
        }

        const id = ids.has(glyph.id) ? `import:${crypto.randomUUID()}` : glyph.id
        const savedGlyph = { ...glyph, id }
        store.put(savedGlyph)
        ids.add(id)
        byVariant.set(key, savedGlyph)
      }
    } catch (error) {
      mergeError = error
      transaction.abort()
    }
  }
  request.onerror = () => {
    mergeError = request.error ?? new Error('Could not read the glyph library.')
    transaction.abort()
  }

  try {
    await done
  } catch (error) {
    throw mergeError ?? error
  }
  if (result.added > 0 || result.replaced > 0) notifyGlyphLibraryChanged()
  return result
}

export async function deleteStoredGlyph(id: string) {
  const database = await openDatabase()
  const transaction = database.transaction(GLYPH_STORE, 'readwrite')
  const done = transactionComplete(transaction)
  transaction.objectStore(GLYPH_STORE).delete(id)
  await done
  notifyGlyphLibraryChanged()
}
