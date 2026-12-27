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
/** A leg's route longer than this times the straight line between its stations is taken for a detour. */
export const MAX_ROUTE_DETOUR = 1.8
/** Both ends of a leg's route have to be this close to its stations. */
export const MAX_ROUTE_END_GAP_M = 350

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

/**
 * Whether a leg's route is good enough to say when the boat passes somewhere:
 * matched precisely, ending at both stations and without a long way round.
 * The map draws the others too; here a wrong route would invent pass-bys.
 */
export function hasUsableRoute(leg: ScheduleSegment): boolean {
  const route = leg.routeCoordinates
  if (leg.routeMatch !== 'precise' || !route || route.length < 2) return false
  if (distanceM(route[0]!, leg.from) > MAX_ROUTE_END_GAP_M || distanceM(route[route.length - 1]!, leg.to) > MAX_ROUTE_END_GAP_M) return false
  let lengthM = 0
  for (let i = 0; i < route.length - 1; i++) lengthM += distanceM(route[i]!, route[i + 1]!)
  return lengthM <= MAX_ROUTE_DETOUR * distanceM(leg.from, leg.to)
}

interface Match {
  leg: ScheduleSegment
  closest: ReturnType<typeof closestPointOnRoute>
}

/** A call of a ship at a station near the point: the legs arriving there and leaving it (missing at the journey's first/last stop). */
interface Call {
  station: string
  /** Timetable legs of the call. */
  arrivalLeg?: ScheduleSegment
  departureLeg?: ScheduleSegment
  /** The arriving/departing leg, if its route passes the point. */
  arrival?: Match
  departure?: Match
}

type CallLegs = Pick<Call, 'station' | 'arrivalLeg' | 'departureLeg'> & { key: string }

const shipKey = (s: ScheduleSegment) => `${s.resolvedShipName}|${s.internalCourseNumber}`
const sameJourney = (a: ScheduleSegment, b: ScheduleSegment) =>
  a.destination === b.destination && (a.destinationArrival?.getTime() ?? null) === (b.destinationArrival?.getTime() ?? null)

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
  /** The call at the station leg `i` arrives at; the ship's next leg leaves it if it continues the same journey from there. */
  const arrivingAt = (i: number): CallLegs => {
    const n = next.get(i)
    const dep = n !== undefined && legs[n]!.from.name === legs[i]!.to.name && sameJourney(legs[i]!, legs[n]!) ? n : undefined
    return { key: `${i}>${dep ?? ''}`, station: legs[i]!.to.name, arrivalLeg: legs[i], departureLeg: dep === undefined ? undefined : legs[dep] }
  }
  /** The call at the station leg `i` leaves; the ship's previous leg arrived there if it is the same journey. */
  const leavingFrom = (i: number): CallLegs => {
    const p = prev.get(i)
    const arr = p !== undefined && legs[p]!.to.name === legs[i]!.from.name && sameJourney(legs[p]!, legs[i]!) ? p : undefined
    return { key: `${arr ?? ''}>${i}`, station: legs[i]!.from.name, arrivalLeg: arr === undefined ? undefined : legs[arr], departureLeg: legs[i] }
  }
  const calls = new Map<string, Call>()
  const callFor = ({ key, ...legsOfCall }: CallLegs): Call => {
    const existing = calls.get(key)
    if (existing) return existing
    const created: Call = legsOfCall
    calls.set(key, created)
    return created
  }

  const passes: { index: number; match: Match }[] = []
  legs.forEach((leg, i) => {
    if (!hasUsableRoute(leg)) return
    const closest = closestPointOnRoute(leg.routeCoordinates!, point)
    if (closest.distanceM > PASS_RADIUS_M) return
    const match = { leg, closest }
    const fromM = distanceM(closest, leg.from)
    const toM = distanceM(closest, leg.to)
    if (Math.min(fromM, toM) > STOP_RADIUS_M) passes.push({ index: i, match })
    else if (toM <= fromM) callFor(arrivingAt(i)).arrival = match
    else callFor(leavingFrom(i)).departure = match
  })

  const passings: ApiPassing[] = []
  for (const { index, match } of passes) {
    // A pass on a leg next to a call at a station near the point belongs to that call.
    const leaving = calls.get(leavingFrom(index).key)
    const arriving = calls.get(arrivingAt(index).key)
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
  // Timetable times at the station: the partner leg counts even if its route doesn't pass the point.
  for (const c of calls.values()) {
    const arrival = c.arrivalLeg?.arrivalTime ?? null
    const departure = c.departureLeg?.departureTime ?? null
    passings.push(
      toApi(c.arrival ?? c.departure!, arrival ?? departure!, {
        station: c.station,
        arrival: arrival?.toISOString() ?? null,
        departure: departure?.toISOString() ?? null,
      }),
    )
  }

  // A ship waiting at a station near the point stays listed until it leaves.
  const cutoff = now.getTime() - LOOKBACK_MS
  return passings
    .filter((p) => Date.parse(p.stopsAt?.departure ?? p.time) >= cutoff)
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
    .slice(0, MAX_PASSINGS)
}
