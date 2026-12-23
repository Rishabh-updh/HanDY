import type { ExtractedGlyph, PageIndex, PreparedPage } from './scanStencil'
import { getScanSlotLabel } from '../stencilLayout'

const DATABASE_NAME = 'handy-glyph-library'
const DATABASE_VERSION = 1
const PAGE_STORE = 'scanned-pages'
const GLYPH_STORE = 'glyphs'
const GLYPH_LIBRARY_CHANGE_EVENT = 'handy-glyph-library-changed'
export const DEFAULT_GLYPH_STORAGE_CAP_MB = 500
const GLYPH_STORAGE_CAP_KEY = 'handy-glyph-storage-cap-mb'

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

function glyphRecordBytes(glyph: ExtractedGlyph) {
  const { blob, ...metadata } = glyph
  return blob.size + JSON.stringify(metadata).length * 2
}

function pageRecordBytes(page: StoredPage) {
  const {
    source,
    warpedGray,
    previewBlob,
    ...metadata
  } = page
  return (
    source.size +
    warpedGray.byteLength +
    previewBlob.size +
    JSON.stringify(metadata).length * 2
  )
}

export async function estimateIndexedDbBytes() {
  const database = await openDatabase()
  const transaction = database.transaction([GLYPH_STORE, PAGE_STORE], 'readonly')
  const glyphRequest = transaction.objectStore(GLYPH_STORE).getAll()
  const pageRequest = transaction.objectStore(PAGE_STORE).getAll()

  const [glyphs, pages] = await Promise.all([
    new Promise<ExtractedGlyph[]>((resolve, reject) => {
      glyphRequest.onsuccess = () =>
        resolve(glyphRequest.result as ExtractedGlyph[])
      glyphRequest.onerror = () =>
        reject(glyphRequest.error ?? new Error('Could not estimate glyph storage.'))
    }),
    new Promise<StoredPage[]>((resolve, reject) => {
      pageRequest.onsuccess = () => resolve(pageRequest.result as StoredPage[])
      pageRequest.onerror = () =>
        reject(pageRequest.error ?? new Error('Could not estimate page storage.'))
    }),
  ])
  return (
    glyphs.reduce((total, glyph) => total + glyphRecordBytes(glyph), 0) +
    pages.reduce((total, page) => total + pageRecordBytes(page), 0)
  )
}

export function getGlyphStorageCapMb() {
  const saved = window.localStorage.getItem(GLYPH_STORAGE_CAP_KEY)
  const parsed = Number(saved)
  return Number.isFinite(parsed) && parsed >= 50 && parsed <= 2000
    ? parsed
    : DEFAULT_GLYPH_STORAGE_CAP_MB
}

export function setGlyphStorageCapMb(capMb: number) {
  if (!Number.isFinite(capMb) || capMb < 50 || capMb > 2000) {
    throw new Error('The storage cap must be between 50 and 2,000 MB.')
  }
  window.localStorage.setItem(GLYPH_STORAGE_CAP_KEY, String(capMb))
}

export async function saveHarvestedGlyphs(
  harvestedGlyphs: Omit<ExtractedGlyph, 'id' | 'variant'>[],
  capBytes: number,
) {
  const database = await openDatabase()
  const transaction = database.transaction([GLYPH_STORE, PAGE_STORE], 'readwrite')
  const done = transactionComplete(transaction)
  const glyphStore = transaction.objectStore(GLYPH_STORE)
  const glyphRequest = glyphStore.getAll()
  const pageRequest = transaction.objectStore(PAGE_STORE).getAll()
  let existingGlyphs: ExtractedGlyph[] | undefined
  let existingPages: StoredPage[] | undefined
  let saveError: unknown
  const result = { added: 0, skippedAtCharacterLimit: 0 }

  const saveWhenReady = () => {
    if (!existingGlyphs || !existingPages) return
    try {
      const variantsByCharacter = new Map<string, number>()
      const notesCounts = new Map<string, number>()
      for (const glyph of existingGlyphs) {
        variantsByCharacter.set(
          glyph.char,
          Math.max(variantsByCharacter.get(glyph.char) ?? 0, glyph.variant ?? 1),
        )
        if ((glyph.source ?? 'stencil') === 'notes') {
          notesCounts.set(glyph.char, (notesCounts.get(glyph.char) ?? 0) + 1)
        }
      }

      const toSave: Omit<ExtractedGlyph, 'id' | 'variant'>[] = []
      for (const glyph of harvestedGlyphs) {
        const currentCount = notesCounts.get(glyph.char) ?? 0
        if (currentCount >= 40) {
          result.skippedAtCharacterLimit += 1
          continue
        }
        notesCounts.set(glyph.char, currentCount + 1)
        toSave.push(glyph)
      }

      const existingBytes =
        existingGlyphs.reduce((total, glyph) => total + glyphRecordBytes(glyph), 0) +
        existingPages.reduce((total, page) => total + pageRecordBytes(page), 0)
      const incomingBytes = toSave.reduce(
        (total, glyph) =>
          total +
          glyph.blob.size +
          JSON.stringify({ ...glyph, blob: undefined }).length * 2,
        0,
      )
      if (existingBytes + incomingBytes > capBytes) {
        throw new Error(
          'Saving these glyphs would exceed the IndexedDB storage cap. Increase the cap or delete unused scans.',
        )
      }

      for (const glyph of toSave) {
        const variant = (variantsByCharacter.get(glyph.char) ?? 0) + 1
        const id = `notes:${glyph.sourcePage ?? 0}:${glyph.sourceLine ?? 0}:${glyph.indexInLine ?? 0}:${crypto.randomUUID()}`
        const savedGlyph: ExtractedGlyph = {
          ...glyph,
          id,
          variant,
          pageIndex: 'notes',
          source: 'notes',
          row: Math.max(0, (glyph.sourceLine ?? 1) - 1),
          column: Math.max(0, (glyph.indexInLine ?? 1) - 1),
        }
        glyphStore.put(savedGlyph)
        variantsByCharacter.set(glyph.char, variant)
        result.added += 1
      }
    } catch (error) {
      saveError = error
      transaction.abort()
    }
  }

  glyphRequest.onsuccess = () => {
    existingGlyphs = glyphRequest.result as ExtractedGlyph[]
    saveWhenReady()
  }
  glyphRequest.onerror = () => {
    saveError = glyphRequest.error ?? new Error('Could not read the glyph library.')
    transaction.abort()
  }
  pageRequest.onsuccess = () => {
    existingPages = pageRequest.result as StoredPage[]
    saveWhenReady()
  }
  pageRequest.onerror = () => {
    saveError = pageRequest.error ?? new Error('Could not read saved scan pages.')
    transaction.abort()
  }

  try {
    await done
  } catch (error) {
    throw saveError ?? error
  }
  if (result.added > 0) notifyGlyphLibraryChanged()
  return result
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
