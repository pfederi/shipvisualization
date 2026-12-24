// Speed profile of a ship along one leg: half speed within the approach
// distance of both stations (quadratic acceleration/deceleration), constant
// speed in between. Legs without a cruising part are linear.

export const APPROACH_DISTANCE_KM = 0.25

// Durations of one approach phase (tA) and of the cruising phase (tC). The
// approach counts twice its distance, as it is sailed at half speed.
function phaseDurations(totalMin: number, distanceKm: number) {
  const cruiseKm = distanceKm - 2 * APPROACH_DISTANCE_KM
  const equivalentKm = cruiseKm + 4 * APPROACH_DISTANCE_KM
  return {
    tA: (2 * APPROACH_DISTANCE_KM) / equivalentKm * totalMin,
    tC: cruiseKm / equivalentKm * totalMin,
  }
}

/** Share of the leg's distance (0..1) covered after `elapsedMin` minutes. */
export function progressAtElapsed(elapsedMin: number, totalMin: number, distanceKm: number): number {
  const D = distanceKm
  const dA = APPROACH_DISTANCE_KM
  let progress: number

  if (D > 2 * dA) {
    const { tA, tC } = phaseDurations(totalMin, D)

    if (elapsedMin < tA) {
      // Departure: quadratic acceleration
      const n = elapsedMin / tA
      progress = Math.max(0, n) ** 2 * (dA / D)
    } else if (elapsedMin < tA + tC) {
      // Cruising
      progress = (dA / D) + ((elapsedMin - tA) / tC) * ((D - 2 * dA) / D)
    } else {
      // Arrival: quadratic deceleration
      const n = Math.min(1, (elapsedMin - tA - tC) / tA)
      progress = ((D - dA) / D) + (1 - (1 - n) * (1 - n)) * (dA / D)
    }
  } else {
    progress = elapsedMin / totalMin
  }

  return Math.min(1, Math.max(0, progress))
}

/** Inverse of `progressAtElapsed`: minutes after departure at which `progress` is reached. */
export function elapsedAtProgress(progress: number, totalMin: number, distanceKm: number): number {
  const p = Math.min(1, Math.max(0, progress))
  const D = distanceKm
  const dA = APPROACH_DISTANCE_KM
  let elapsed: number

  if (D > 2 * dA) {
    const { tA, tC } = phaseDurations(totalMin, D)

    if (p < dA / D) {
      elapsed = tA * Math.sqrt(p * D / dA)
    } else if (p < (D - dA) / D) {
      elapsed = tA + (p - dA / D) / ((D - 2 * dA) / D) * tC
    } else {
      const n = 1 - Math.sqrt(Math.max(0, 1 - (p - (D - dA) / D) * D / dA))
      elapsed = tA + tC + n * tA
    }
  } else {
    elapsed = p * totalMin
  }

  return Math.min(totalMin, Math.max(0, elapsed))
}
