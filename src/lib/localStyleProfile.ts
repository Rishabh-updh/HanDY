export type LocalStyleProfile = {
  enabled: boolean
  slantDeg: number
  wordSpacingMultiplier: number
  baselineDriftRatio: number
  wordSizeVariationPct: number
  inkSpreadRatio: number
  /** Lowercase x-height as a fraction of the selected baseline spacing. */
  lowercaseHeightRatio: number
}

export const APPROVED_SAMPLE_TEXT = [
  'Hi my name is Rishabh',
  'This is my winter project HanDY.',
  'I would love for this to work',
].join('\n')

export const APPROVED_SAMPLE_MEASUREMENTS = {
  lineCount: 3,
  averageInkBandHeightPx: 82,
  averageBaselineSpacingPx: 284,
  inkBandToBaselineSpacingRatio: 82 / 284,
  slantDeg: 4.6,
  wordGapToCharacterAdvance: 1.3,
  strokeWidthRatio: 0.073,
  lineHeightVariationPct: 2.9,
  baselineVariationRatio: 0.04,
}

export const APPROVED_LOCAL_STYLE_PROFILE: LocalStyleProfile = {
  enabled: true,
  slantDeg: APPROVED_SAMPLE_MEASUREMENTS.slantDeg,
  wordSpacingMultiplier: 0.93,
  baselineDriftRatio: APPROVED_SAMPLE_MEASUREMENTS.baselineVariationRatio,
  wordSizeVariationPct:
    APPROVED_SAMPLE_MEASUREMENTS.lineHeightVariationPct,
  inkSpreadRatio: 0.015,
  // Chosen for the printable preview: 3.36 mm at 8 mm baseline spacing.
  lowercaseHeightRatio: 0.42,
}
