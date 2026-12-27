import { describe, expect, it } from 'vitest'
import { elapsedAtProgress, progressAtElapsed } from './speed-profile'

describe('speed profile', () => {
  it('roundTrips', () => {
    for (const distanceKm of [0.4, 1.2, 5]) {
      for (const p of [0, 0.05, 0.2, 0.5, 0.9, 0.98, 1]) {
        const elapsed = elapsedAtProgress(p, 12, distanceKm)
        expect(Math.abs(progressAtElapsed(elapsed, 12, distanceKm) - p)).toBeLessThanOrEqual(1e-9)
      }
    }
  })

  it('matchesOldProfile', () => {
    // Pinned from the inline math formerly in calculateShipPosition
    expect(progressAtElapsed(3, 12, 5)).toBeCloseTo(0.225, 12)
  })

  it('shortLegIsLinear', () => {
    expect(elapsedAtProgress(0.5, 10, 0.4)).toBe(5)
  })

  it('clamps to the leg', () => {
    expect(progressAtElapsed(-1, 12, 5)).toBe(0)
    expect(progressAtElapsed(13, 12, 5)).toBe(1)
    expect(elapsedAtProgress(-0.1, 12, 5)).toBe(0)
    expect(elapsedAtProgress(1.1, 12, 5)).toBe(12)
  })
})
