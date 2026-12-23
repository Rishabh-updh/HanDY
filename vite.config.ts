import react from '@vitejs/plugin-react'
import { createReadStream } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { defineConfig, type Plugin } from 'vite'

const SAMPLE_FOLDERS = ['Stencils', 'Variant_Sheets', 'Notes'] as const
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp'])
const NOTES_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, '.pdf'])
const SAMPLE_CONTENT_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
}

function extensionsForFolder(folder: string) {
  return folder === 'Notes' ? NOTES_EXTENSIONS : IMAGE_EXTENSIONS
}

function isWithinDirectory(directory: string, candidate: string) {
  const relativePath = path.relative(directory, candidate)
  return (
    relativePath !== '..' &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  )
}

function isSampleFolder(
  folder: string,
): folder is (typeof SAMPLE_FOLDERS)[number] {
  return SAMPLE_FOLDERS.some((allowedFolder) => allowedFolder === folder)
}

async function findSampleFolder(samplesRoot: string, folder: string) {
  const entries = await readdir(samplesRoot, { withFileTypes: true })
  const matchingFolder = entries.find(
    (entry) =>
      entry.isDirectory() &&
      entry.name.toLowerCase() === folder.toLowerCase(),
  )
  if (!matchingFolder) return undefined

  const folderPath = path.join(samplesRoot, matchingFolder.name)
  const resolvedFolder = await realpath(folderPath)
  return isWithinDirectory(samplesRoot, resolvedFolder)
    ? resolvedFolder
    : undefined
}

async function listSampleFiles(samplesRoot: string, folder: string) {
  const folderPath = await findSampleFolder(samplesRoot, folder)
  if (!folderPath) return []

  const entries = await readdir(folderPath, { withFileTypes: true })
  const files = await Promise.all(
    entries
      .filter(
        (entry) =>
          entry.isFile() &&
          extensionsForFolder(folder).has(path.extname(entry.name).toLowerCase()),
      )
      .map(async (entry) => {
        const resolvedPath = await realpath(path.join(folderPath, entry.name))
        return isWithinDirectory(samplesRoot, resolvedPath)
          ? entry.name
          : undefined
      }),
  )

  return files
    .filter((file): file is string => file !== undefined)
    .sort((left, right) =>
      left.localeCompare(right, undefined, {
        numeric: true,
        sensitivity: 'base',
      }),
    )
}

function samplesDevPlugin(): Plugin {
  return {
    name: 'handy-local-samples',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const requestUrl = request.url
        if (!requestUrl?.startsWith('/__samples/')) {
          next()
          return
        }
        if (request.method !== 'GET') {
          response.statusCode = 405
          response.end()
          return
        }

        void (async () => {
          const url = new URL(requestUrl, 'http://localhost')
          let samplesRoot: string
          try {
            samplesRoot = await realpath(
              path.join(server.config.root, 'samples'),
            )
          } catch {
            if (url.pathname !== '/__samples/list') {
              throw new Error('Samples folder not found.')
            }
            response.setHeader('Content-Type', 'application/json; charset=utf-8')
            response.end(JSON.stringify({ stencils: [], variants: [], notes: [] }))
            return
          }

          if (url.pathname === '/__samples/list') {
            const [stencils, variants, notes] = await Promise.all([
              listSampleFiles(samplesRoot, SAMPLE_FOLDERS[0]),
              listSampleFiles(samplesRoot, SAMPLE_FOLDERS[1]),
              listSampleFiles(samplesRoot, SAMPLE_FOLDERS[2]),
            ])
            response.setHeader('Content-Type', 'application/json; charset=utf-8')
            response.end(JSON.stringify({ stencils, variants, notes }))
            return
          }

          const parts = url.pathname.split('/')
          if (
            parts.length !== 5 ||
            parts[1] !== '__samples' ||
            parts[2] !== 'file'
          ) {
            response.statusCode = 404
            response.end()
            return
          }

          let folder: string
          let name: string
          try {
            folder = decodeURIComponent(parts[3] ?? '')
            name = decodeURIComponent(parts[4] ?? '')
          } catch {
            response.statusCode = 404
            response.end()
            return
          }

          if (
            !isSampleFolder(folder) ||
            !name ||
            name === '.' ||
            name === '..' ||
            name.includes('..') ||
            name.includes('/') ||
            name.includes('\\') ||
            path.isAbsolute(name)
          ) {
            response.statusCode = 404
            response.end()
            return
          }

          const folderPath = await findSampleFolder(samplesRoot, folder)
          if (!folderPath) {
            response.statusCode = 404
            response.end()
            return
          }
          const filePath = path.resolve(folderPath, name)
          if (!isWithinDirectory(folderPath, filePath)) {
            response.statusCode = 404
            response.end()
            return
          }
          const resolvedFile = await realpath(filePath)
          const fileStat = await stat(resolvedFile)
          const extension = path.extname(name).toLowerCase()
          if (
            !isWithinDirectory(samplesRoot, resolvedFile) ||
            !fileStat.isFile() ||
            !extensionsForFolder(folder).has(extension)
          ) {
            response.statusCode = 404
            response.end()
            return
          }

          response.setHeader(
            'Content-Type',
            SAMPLE_CONTENT_TYPES[extension] ?? 'application/octet-stream',
          )
          response.setHeader('Content-Length', fileStat.size)
          const stream = createReadStream(resolvedFile)
          stream.on('error', () => {
            if (response.headersSent) response.destroy()
            else {
              response.statusCode = 404
              response.end()
            }
          })
          stream.pipe(response)
        })().catch((error: unknown) => {
          if (response.headersSent) {
            response.destroy(
              error instanceof Error ? error : new Error('Sample file error.'),
            )
            return
          }
          response.statusCode = 404
          response.end()
        })
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), samplesDevPlugin()],
})
