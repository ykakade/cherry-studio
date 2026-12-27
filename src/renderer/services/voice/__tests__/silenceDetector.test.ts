import { describe, expect, it } from 'vitest'

import { createSilenceDetector, measureRms } from '../silenceDetector'

const STEP_MS = 50

/** Feeds a level for a duration; returns the elapsed time at which the detector fired, if it did. */
function feed(detector: ReturnType<typeof createSilenceDetector>, level: number | (() => number), durationMs: number) {
  for (let elapsed = STEP_MS; elapsed <= durationMs; elapsed += STEP_MS) {
    if (detector.update(typeof level === 'number' ? level : level(), STEP_MS)) return elapsed
  }
  return undefined
}

/** Alternates loud syllables with short dips, like real speech. */
function speech(loud = 0.08, dip = 0.004) {
  let step = 0
  return () => (step++ % 5 === 4 ? dip : loud)
}

describe('silence detector', () => {
  it('fires once the configured silence follows speech', () => {
    const detector = createSilenceDetector(2_000)
    expect(feed(detector, speech(), 2_950)).toBeUndefined()
    expect(feed(detector, 0.001, 5_000)).toBe(2_000)
  })

  it('never fires before the speaker has said something', () => {
    expect(feed(createSilenceDetector(1_000), 0.001, 60_000)).toBeUndefined()
  })

  it('does not treat a short click as speech', () => {
    const detector = createSilenceDetector(1_000)
    feed(detector, 0.3, 100)
    expect(feed(detector, 0.001, 30_000)).toBeUndefined()
  })

  it('starts the silence again when speech resumes after a shorter pause', () => {
    const detector = createSilenceDetector(2_000)
    feed(detector, speech(), 1_000)
    expect(feed(detector, 0.001, 1_900)).toBeUndefined()
    expect(feed(detector, speech(), 1_000)).toBeUndefined()
    expect(feed(detector, 0.001, 5_000)).toBeGreaterThanOrEqual(1_900)
  })

  it('detects the end of speech above steady background noise', () => {
    const detector = createSilenceDetector(2_000)
    feed(detector, speech(0.15, 0.02), 3_000)
    // The floor needs time to learn the noise, so the stop may be late but must arrive.
    expect(feed(detector, 0.02, 20_000)).toBeDefined()
  })

  it('keeps recording through a minute of uninterrupted quiet speech', () => {
    expect(feed(createSilenceDetector(1_000), speech(0.02, 0.003), 60_000)).toBeUndefined()
  })

  it('measures the root mean square level', () => {
    expect(measureRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5)
    expect(measureRms(new Float32Array())).toBe(0)
  })
})
