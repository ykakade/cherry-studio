/** Quietest level treated as speech, so a silent room never counts as someone talking. */
const MIN_SPEECH_RMS = 0.006
/** Speech must be this much louder than the tracked background noise. */
const SPEECH_TO_NOISE_RATIO = 3
const INITIAL_NOISE_RMS = 0.001
const NOISE_RISE_PER_SECOND = 1.25
/** A shorter sound, such as the click of the dictation shortcut, does not count as speech. */
const MIN_SPEECH_MS = 150

export interface SilenceDetector {
  /** Adds one level reading covering `durationMs`; returns true once speech was followed by enough silence. */
  update(rms: number, durationMs: number): boolean
}

export function measureRms(samples: Float32Array): number {
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return samples.length ? Math.sqrt(sum / samples.length) : 0
}

/** Detects the end of an utterance; it never fires before the speaker has said something. */
export function createSilenceDetector(silenceMs: number): SilenceDetector {
  let noiseRms = INITIAL_NOISE_RMS
  let speechMs = 0
  let quietMs = 0
  let heardSpeech = false

  return {
    update(rms, durationMs) {
      // Drops at once in any gap between words and rises slowly, so steady background noise becomes the floor.
      noiseRms = Math.max(
        INITIAL_NOISE_RMS,
        Math.min(rms, noiseRms * Math.pow(NOISE_RISE_PER_SECOND, durationMs / 1_000))
      )
      if (rms > Math.max(MIN_SPEECH_RMS, noiseRms * SPEECH_TO_NOISE_RATIO)) {
        speechMs += durationMs
        quietMs = 0
        if (speechMs >= MIN_SPEECH_MS) heardSpeech = true
        return false
      }
      quietMs += durationMs
      // Words contain short dips, so only a real pause restarts the speech measurement.
      if (quietMs >= MIN_SPEECH_MS) speechMs = 0
      return heardSpeech && quietMs >= silenceMs
    }
  }
}
