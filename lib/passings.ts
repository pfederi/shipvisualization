// Boats passing a point (a spot on the shore): when each leg of the day comes
// closest to it, from the leg's route and the ship's speed profile, so the
// times match where the map shows the ship.

import type { RouteCoordinate } from './geojson-routes'
import { type ScheduleSegment, shortCourse } from './positions'
import { elapsedAtProgress } from './speed-profile'

/** A leg passes the point if its route comes this close. */
export const PASS_RADIUS_M = 600
/** A leg stops near the point if its closest point is this close to its from/to station. */
export const STOP_RADIUS_M = 150
/** Pass-bys that just happened are still listed. */
export const LOOKBACK_MS = 120_000
export const MAX_PASSINGS = 20

export interface ApiPassing {
  time: string
  ship: string
  /** Course number without letters and leading zeros, e.g. «7». */
  course: string
  from: string
  to: string
  /** Final destination of the journey. */
  destination: string
  /** Bearing in degrees at the closest point, 0 = north. */
  heading: number
  distance_m: number
  /** Set when the ship calls at a station near the point. */
  stopsAt: { station: string; arrival: string | null; departure: string | null } | null
}

const EARTH_RADIUS_M = 6_371_000
const RAD = Math.PI / 180

/** Meters east (x) and north (y) of `origin`: a local equirectangular projection, accurate enough within a lake. */
function project(p: { lat: number; lon: number }, origin: { lat: number; lon: number }) {
  return {
    x: (p.lon - origin.lon) * RAD * EARTH_RADIUS_M * Math.cos(origin.lat * RAD),
    y: (p.lat - origin.lat) * RAD * EARTH_RADIUS_M,
  }
}

function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const { x, y } = project(a, b)
  return Math.hypot(x, y)
}

/** The point of the route polyline closest to `point`: its distance, how far along the route it is, and the route's bearing there. */
export function closestPointOnRoute(
  route: RouteCoordinate[],
  point: { lat: number; lon: number },
): { distanceM: number; alongKm: number; totalKm: number; heading: number; lat: number; lon: number } {
  let best = { distanceM: Infinity, alongM: 0, heading: 0, x: 0, y: 0 }
  let totalM = 0
  for (let i = 0; i < route.length - 1; i++) {
    // `point` is the origin of the projection.
    const a = project(route[i]!, point)
    const b = project(route[i + 1]!, point)
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    const t = len > 0 ? Math.min(1, Math.max(0, -(a.x * dx + a.y * dy) / (len * len))) : 0
    const x = a.x + t * dx
    const y = a.y + t * dy
    const d = Math.hypot(x, y)
    if (d < best.distanceM) {
      const heading = len > 0 ? ((Math.atan2(dx, dy) / RAD) + 360) % 360 : best.heading
      best = { distanceM: d, alongM: totalM + t * len, heading, x, y }
    }
    totalM += len
  }
  return {
    distanceM: best.distanceM,
    alongKm: best.alongM / 1000,
    totalKm: totalM / 1000,
    heading: best.heading,
    lat: point.lat + best.y / EARTH_RADIUS_M / RAD,
    lon: point.lon + best.x / (EARTH_RADIUS_M * Math.cos(point.lat * RAD)) / RAD,
  }
}

interface Match {
  leg: ScheduleSegment
  closest: ReturnType<typeof closestPointOnRoute>
}

interface Call {
  station: string
  arrival?: Match
  departure?: Match
}

const shipKey = (s: ScheduleSegment) => `${s.resolvedShipName}|${s.internalCourseNumber}`

function toApi(m: Match, time: Date, stopsAt: ApiPassing['stopsAt']): ApiPassing {
  return {
    time: time.toISOString(),
    ship: m.leg.resolvedShipName,
    course: shortCourse(m.leg),
    from: m.leg.from.name,
    to: m.leg.to.name,
    destination: m.leg.destination,
    heading: Math.round(m.closest.heading),
    distance_m: Math.round(m.closest.distanceM),
    stopsAt,
  }
}

/** The boats passing `point` from `now − LOOKBACK_MS` on, earliest first; a call at a nearby station is one entry. */
export function computePassings(segments: { segment: ScheduleSegment }[], point: { lat: number; lon: number }, now: Date): ApiPassing[] {
  const legs = segments.map((s) => s.segment)

  // The previous and next leg of the same ship, to tell which arrival and departure belong to one call.
  const prev = new Map<number, number>()
  const next = new Map<number, number>()
  const byShip = new Map<string, number[]>()
  legs.forEach((leg, i) => byShip.set(shipKey(leg), [...(byShip.get(shipKey(leg)) ?? []), i]))
  for (const indices of byShip.values()) {
    indices.sort((x, y) => legs[x]!.departureTime.getTime() - legs[y]!.departureTime.getTime())
    for (let k = 0; k < indices.length - 1; k++) {
      next.set(indices[k]!, indices[k + 1]!)
      prev.set(indices[k + 1]!, indices[k]!)
    }
  }
  /** One call at a station: the leg arriving there and the leg leaving it (either may be missing). */
  const arrivingAt = (i: number) => {
    const n = next.get(i)
    return `${i}>${n !== undefined && legs[n]!.from.name === legs[i]!.to.name ? n : ''}`
  }
  const leavingFrom = (i: number) => {
    const p = prev.get(i)
    return `${p !== undefined && legs[p]!.to.name === legs[i]!.from.name ? p : ''}>${i}`
  }

  const calls = new Map<string, Call>()
  const passes: { index: number; match: Match }[] = []
  legs.forEach((leg, i) => {
    if (leg.routeMatch !== 'precise' || !leg.routeCoordinates) return
    const closest = closestPointOnRoute(leg.routeCoordinates, point)
    if (closest.distanceM > PASS_RADIUS_M) return
    const match = { leg, closest }
    const fromM = distanceM(closest, leg.from)
    const toM = distanceM(closest, leg.to)
    if (Math.min(fromM, toM) > STOP_RADIUS_M) {
      passes.push({ index: i, match })
    } else if (toM <= fromM) {
      const key = arrivingAt(i)
      calls.set(key, { station: leg.to.name, ...calls.get(key), arrival: match })
    } else {
      const key = leavingFrom(i)
      calls.set(key, { station: leg.from.name, ...calls.get(key), departure: match })
    }
  })

  const passings: ApiPassing[] = []
  for (const { index, match } of passes) {
    // A pass on a leg next to a call at a station near the point belongs to that call.
    const leaving = calls.get(leavingFrom(index))
    const arriving = calls.get(arrivingAt(index))
    if (leaving && !leaving.departure) {
      leaving.departure = match
    } else if (arriving && !arriving.arrival) {
      arriving.arrival = match
    } else {
      const { leg, closest } = match
      const durationMin = (leg.arrivalTime.getTime() - leg.departureTime.getTime()) / 60_000
      const progress = closest.totalKm > 0 ? closest.alongKm / closest.totalKm : 0
      const time = new Date(leg.departureTime.getTime() + elapsedAtProgress(progress, durationMin, leg.distance) * 60_000)
      passings.push(toApi(match, time, null))
    }
  }
  for (const call of calls.values()) {
    const arrival = call.arrival?.leg.arrivalTime ?? null
    const departure = call.departure?.leg.departureTime ?? null
    passings.push(
      toApi(call.arrival ?? call.departure!, arrival ?? departure!, {
        station: call.station,
        arrival: arrival?.toISOString() ?? null,
        departure: departure?.toISOString() ?? null,
      }),
    )
  }

  const cutoff = now.getTime() - LOOKBACK_MS
  return passings
    .filter((p) => Date.parse(p.time) >= cutoff)
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
    .slice(0, MAX_PASSINGS)
}
