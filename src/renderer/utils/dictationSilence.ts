import { getDefaultValue } from '@shared/data/preference/preferenceUtils'

export const DICTATION_SILENCE_MIN_SECONDS = 1
export const DICTATION_SILENCE_MAX_SECONDS = 10

/** Keeps a missing or out-of-range stored value from stopping a recording at once or never. */
export function clampDictationSilenceSeconds(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return getDefaultValue('feature.voice.dictation.silence_stop_seconds')
  }
  return Math.min(DICTATION_SILENCE_MAX_SECONDS, Math.max(DICTATION_SILENCE_MIN_SECONDS, value))
}
