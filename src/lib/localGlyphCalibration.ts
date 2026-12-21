import type { ExtractedGlyph } from './scanStencil'

export type LocalGlyphCalibration = {
  slantDeg: number
  glyphsMeasured: number
}

function median(values: number[]) {
  const ordered = [...values].sort((a, b) => a - b)
  const middle = Math.floor(ordered.length / 2)
  if (ordered.length === 0) return 0
  return ordered.length % 2 === 0
    ? ((ordered[middle - 1] ?? 0) + (ordered[middle] ?? 0)) / 2
    : (ordered[middle] ?? 0)
}

/** Estimate the writer's rightward stem slant from locally stored lowercase scans. */
export async function calibrateLocalGlyphs(
  glyphs: ExtractedGlyph[],
): Promise<LocalGlyphCalibration> {
  const estimates: number[] = []
  const stemGlyphs = glyphs.filter(
    (glyph) => !glyph.missing && /^[bdfhklt]$/u.test(glyph.char),
  )

  for (const glyph of stemGlyphs) {
    const bitmap = await createImageBitmap(glyph.blob)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) continue
      context.drawImage(bitmap, 0, 0)
      const { data, width, height } = context.getImageData(
        0,
        0,
        bitmap.width,
        bitmap.height,
      )
      const rows: Array<{ y: number; x: number }> = []
      const startY = Math.floor(height * 0.12)
      const endY = Math.ceil(height * 0.88)
      for (let y = startY; y < endY; y += 1) {
        let xTotal = 0
        let inkCount = 0
        for (let x = 0; x < width; x += 1) {
          const offset = (y * width + x) * 4
          const alpha = data[offset + 3] ?? 0
          const brightness =
            ((data[offset] ?? 255) +
              (data[offset + 1] ?? 255) +
              (data[offset + 2] ?? 255)) /
            3
          if (alpha > 80 && brightness < 170) {
            xTotal += x
            inkCount += 1
          }
        }
        if (inkCount > 0) rows.push({ y, x: xTotal / inkCount })
      }
      if (rows.length < 5) continue

      const meanY = rows.reduce((sum, row) => sum + row.y, 0) / rows.length
      const meanX = rows.reduce((sum, row) => sum + row.x, 0) / rows.length
      let covariance = 0
      let yVariance = 0
      for (const row of rows) {
        covariance += (row.y - meanY) * (row.x - meanX)
        yVariance += (row.y - meanY) ** 2
      }
      if (yVariance <= 0) continue
      // Image y grows downward, so negate the fitted slope for right slant.
      const slantDeg = -Math.atan(covariance / yVariance) * (180 / Math.PI)
      if (Number.isFinite(slantDeg) && Math.abs(slantDeg) <= 25) {
        estimates.push(slantDeg)
      }
    } finally {
      bitmap.close()
    }
  }

  if (estimates.length === 0) {
    throw new Error('Scan lowercase stem letters before calibrating the local style.')
  }
  return {
    slantDeg: Math.max(0, Math.min(12, median(estimates))),
    glyphsMeasured: estimates.length,
  }
}
