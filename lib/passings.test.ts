import { describe, expect, it } from 'vitest'
import type { RouteCoordinate } from './geojson-routes'
import { closestPointOnRoute, computePassings, MAX_PASSINGS, MAX_ROUTE_END_GAP_M } from './passings'
import type { ScheduleSegment } from './positions'
import { calculateShipPosition } from './ship-position'
import { elapsedAtProgress } from './speed-profile'

const EARTH_RADIUS_M = 6_371_000
const RAD = Math.PI / 180

/** The point `meters` away from `p` in direction `bearingDeg` (flat earth, fine for a few km). */
const offset = (p: RouteCoordinate, bearingDeg: number, meters: number): RouteCoordinate => ({
  lat: p.lat + (meters * Math.cos(bearingDeg * RAD)) / EARTH_RADIUS_M / RAD,
  lon: p.lon + (meters * Math.sin(bearingDeg * RAD)) / (EARTH_RADIUS_M * Math.cos(p.lat * RAD)) / RAD,
})

const metres = (a: RouteCoordinate, b: RouteCoordinate) =>
  Math.hypot((b.lat - a.lat) * RAD * EARTH_RADIUS_M, (b.lon - a.lon) * RAD * EARTH_RADIUS_M * Math.cos(a.lat * RAD))

const routeKm = (route: RouteCoordinate[]) => {
  let m = 0
  for (let i = 0; i < route.length - 1; i++) {
    const a = route[i]!
    const b = route[i + 1]!
    const dy = (b.lat - a.lat) * RAD * EARTH_RADIUS_M
    const dx = (b.lon - a.lon) * RAD * EARTH_RADIUS_M * Math.cos(((a.lat + b.lat) / 2) * RAD)
    m += Math.hypot(dx, dy)
  }
  return m / 1000
}

const THALWIL = { lat: 47.2967, lon: 8.5681 }
const OBERRIEDEN = { lat: 47.2745, lon: 8.583 }
const RUESCHLIKON = { lat: 47.308, lon: 8.5555 }
const HORGEN = { lat: 47.26, lon: 8.5975 }

const at = (hhmm: string) => new Date(`2026-12-24T${hhmm}:00Z`)

interface LegOptions {
  from: [string, RouteCoordinate]
  to: [string, RouteCoordinate]
  dep: string
  arr: string
  via?: RouteCoordinate[]
  over?: Partial<ScheduleSegment>
}

const leg = ({ from, to, dep, arr, via = [], over = {} }: LegOptions): { segment: ScheduleSegment } => {
  const routeCoordinates = [from[1], ...via, to[1]]
  return {
    segment: {
      from: { name: from[0], ...from[1] },
      to: { name: to[0], ...to[1] },
      departureTime: at(dep),
      arrivalTime: at(arr),
      distance: routeKm(routeCoordinates),
      routeCoordinates,
      routeMatch: 'precise',
      courseNumber: '3709',
      internalCourseNumber: 'BAT 9',
      officialCourseNumber: '3709',
      resolvedShipName: 'MS Wädenswil',
      destination: 'Rapperswil SG (See)',
      arrivalAtFromStation: new Date(at(dep).getTime() - 60_000),
      destinationArrival: null,
      ...over,
    },
  }
}

// A leg Horgen → Rüschlikon that bends 180 m offshore of the spot at Thalwil.
const SPOT = THALWIL
const OFFSHORE = offset(SPOT, 90, 180)
const passingLeg = (dep: string, arr: string, over: Partial<ScheduleSegment> = {}) =>
  leg({ from: ['Horgen (See)', HORGEN], to: ['Rüschlikon (See)', RUESCHLIKON], via: [OFFSHORE], dep, arr, over })

// A straight 2.8 km leg whose middle is 180 m from POINT_180_M_OFF_THE_MIDDLE: the pass-by is halfway through it.
const STRAIGHT_A = offset(SPOT, 245, 1400)
const STRAIGHT_B = offset(SPOT, 65, 1400)
const POINT_180_M_OFF_THE_MIDDLE = offset(SPOT, 335, 180)
const straightPass = (dep: string, arr: string, over: Partial<ScheduleSegment> = {}) =>
  leg({ from: ['Horgen (See)', STRAIGHT_A], to: ['Rüschlikon (See)', STRAIGHT_B], dep, arr, over })

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

describe('closestPointOnRoute', () => {
  it('closestPointProjectsOntoTheSegment', () => {
    const route = [{ lat: 47.3, lon: 8.56 }, { lat: 47.28, lon: 8.58 }]
    const middle = { lat: 47.29, lon: 8.57 }
    const heading = closestPointOnRoute(route, middle).heading
    const point = offset(middle, heading + 90, 200)
    const c = closestPointOnRoute(route, point)
    expect(Math.abs(c.distanceM - 200)).toBeLessThanOrEqual(10)
    expect(Math.abs(c.alongKm / c.totalKm - 0.5)).toBeLessThanOrEqual(0.02)
    expect(Math.abs(c.heading - 150)).toBeLessThanOrEqual(5)
  })
})

describe('computePassings', () => {
  it('passWithinRadiusGetsInterpolatedTime', () => {
    const segment = straightPass('10:00', '10:12')
    const point = POINT_180_M_OFF_THE_MIDDLE
    const passings = computePassings([segment], point, at('09:00'))
    expect(passings).toHaveLength(1)
    const p = closestPointOnRoute(segment.segment.routeCoordinates!, point)
    const expected = at('10:00').getTime() + elapsedAtProgress(p.alongKm / p.totalKm, 12, segment.segment.distance) * 60_000
    expect(Math.abs(new Date(passings[0]!.time).getTime() - expected)).toBeLessThanOrEqual(1000)
    // Halfway along a symmetric speed profile is halfway in time.
    expect(Math.abs(new Date(passings[0]!.time).getTime() - at('10:06').getTime())).toBeLessThanOrEqual(1000)
    expect(passings[0]!.stopsAt).toBeNull()
    expect(Math.abs(passings[0]!.distance_m - 180)).toBeLessThanOrEqual(10)
    expect(passings[0]).toMatchObject({ ship: 'MS Wädenswil', course: '9', from: 'Horgen (See)', to: 'Rüschlikon (See)', destination: 'Rapperswil SG (See)' })
  })

  it('passEarlyInTheLegFollowsTheSpeedProfile', () => {
    // 2.8 km leg, 10:00–10:12, passed 10% along: just past the 250 m acceleration phase.
    const point = offset(offset(STRAIGHT_A, 65, 280), 335, 180)
    const segment = straightPass('10:00', '10:12', { distance: 2.8 })
    // Hand-computed: approach 2 × 0.25 km counts double (half speed) → 3.3 equivalent km over 12 min.
    const tA = (0.5 / 3.3) * 12 // 1.818 min to sail the first 250 m
    const tC = (2.3 / 3.3) * 12 // 8.364 min cruising
    const elapsedMin = tA + ((0.1 - 0.25 / 2.8) / (2.3 / 2.8)) * tC // 1.927 min = 115.6 s
    const expected = at('10:00').getTime() + elapsedMin * 60_000
    const linear = at('10:00').getTime() + 0.1 * 12 * 60_000 // 72 s
    expect(Math.abs(expected - linear)).toBeGreaterThan(1000)
    const passings = computePassings([segment], point, at('09:00'))
    expect(Math.abs(Date.parse(passings[0]!.time) - expected)).toBeLessThanOrEqual(1000)
  })

  it('legFarAwayIsExcluded', () => {
    const a = offset(SPOT, 0, 1000)
    const segment = leg({ from: ['Horgen (See)', offset(a, 90, 1500)], to: ['Rüschlikon (See)', offset(a, 270, 1500)], dep: '10:00', arr: '10:12' })
    expect(computePassings([segment], SPOT, at('09:00'))).toEqual([])
  })

  it('nonStoppingLegPastAStationIsIncluded', () => {
    const passings = computePassings([passingLeg('10:00', '10:20')], SPOT, at('09:00'))
    expect(passings).toHaveLength(1)
    expect(passings[0]).toMatchObject({ from: 'Horgen (See)', to: 'Rüschlikon (See)', stopsAt: null })
    // The route bends 180 m offshore of the spot, so it passes no farther than that.
    expect(passings[0]!.distance_m).toBeLessThanOrEqual(180)
  })

  it('fallbackRoutesAreSkipped', () => {
    expect(computePassings([passingLeg('10:00', '10:20', { routeMatch: 'fallback' })], SPOT, at('09:00'))).toEqual([])
    expect(computePassings([passingLeg('10:00', '10:20', { routeMatch: undefined })], SPOT, at('09:00'))).toEqual([])
  })

  it('detourRouteIsSkipped', () => {
    // 2.8 km between the stations, but the route goes 2 km out and back: 4.9 km.
    const out = offset(SPOT, 335, 2000)
    const detour = leg({ from: ['Horgen (See)', STRAIGHT_A], to: ['Rüschlikon (See)', STRAIGHT_B], via: [POINT_180_M_OFF_THE_MIDDLE, out, SPOT], dep: '10:00', arr: '10:12' })
    expect(computePassings([detour], SPOT, at('09:00'))).toEqual([])
    // A bend that makes it 3.4 km, 1.2 times the straight line, is kept.
    const bend = leg({ from: ['Horgen (See)', STRAIGHT_A], to: ['Rüschlikon (See)', STRAIGHT_B], via: [offset(SPOT, 335, 1000)], dep: '10:00', arr: '10:12' })
    expect(computePassings([bend], offset(SPOT, 335, 1000), at('09:00'))).toHaveLength(1)
  })

  it('routeEndingFarFromItsStationIsSkipped', () => {
    const { segment } = straightPass('10:00', '10:12')
    const station = (meters: number) => ({ ...segment.to, ...offset(STRAIGHT_B, 65, meters) })
    const passingsTo = (meters: number) => computePassings([{ segment: { ...segment, to: station(meters) } }], POINT_180_M_OFF_THE_MIDDLE, at('09:00'))
    // Some piers lie a bit off the digitised route (Luzern Schweizerhofquai: 320 m).
    expect(passingsTo(MAX_ROUTE_END_GAP_M - 20)).toHaveLength(1)
    expect(passingsTo(MAX_ROUTE_END_GAP_M + 20)).toEqual([])
    const from = { ...segment.from, ...offset(STRAIGHT_A, 245, MAX_ROUTE_END_GAP_M + 20) }
    expect(computePassings([{ segment: { ...segment, from } }], POINT_180_M_OFF_THE_MIDDLE, at('09:00'))).toEqual([])
  })

  it('passTimeIsWhenTheMapShowsTheShipThere', async () => {
    // A bent leg with uneven points, passed 300 m off well away from its middle.
    const via = [offset(STRAIGHT_A, 40, 500), offset(STRAIGHT_A, 70, 900), offset(STRAIGHT_A, 55, 2100)]
    const { segment } = leg({ from: ['Horgen (See)', STRAIGHT_A], to: ['Rüschlikon (See)', STRAIGHT_B], via, dep: '10:00', arr: '10:12' })
    const point = offset(offset(STRAIGHT_A, 70, 900), 340, 300)
    const [passing] = computePassings([{ segment }], point, at('09:00'))
    const closest = closestPointOnRoute(segment.routeCoordinates!, point)
    const ship = await calculateShipPosition([segment], new Date(passing!.time), [])
    expect(metres(closest, { lat: ship!.latitude, lon: ship!.longitude })).toBeLessThanOrEqual(5)
  })

  it('mergesArrivalAndDepartureAtANearbyStation', () => {
    const point = offset(THALWIL, 270, 100)
    const arriving = leg({ from: ['Oberrieden (See)', OBERRIEDEN], to: ['Thalwil (See)', THALWIL], dep: '10:24', arr: '10:31' })
    const departing = leg({ from: ['Thalwil (See)', THALWIL], to: ['Rüschlikon (See)', RUESCHLIKON], dep: '10:33', arr: '10:40' })
    const passings = computePassings([departing, arriving], point, at('09:00'))
    expect(passings).toHaveLength(1)
    expect(passings[0]).toMatchObject({
      time: at('10:31').toISOString(),
      from: 'Oberrieden (See)',
      to: 'Thalwil (See)',
      stopsAt: { station: 'Thalwil (See)', arrival: at('10:31').toISOString(), departure: at('10:33').toISOString() },
    })
    expect(Math.abs(passings[0]!.distance_m - 100)).toBeLessThanOrEqual(10)
  })

  it('mergesANeighbouringPassIntoTheStop', () => {
    // The departing leg swings out and comes closer to the spot than the station: it matches as a pass.
    const point = offset(THALWIL, 0, 140)
    const swingOut = offset(THALWIL, 90, 200)
    const back = offset(offset(THALWIL, 0, 280), 270, 50)
    const arriving = leg({ from: ['Oberrieden (See)', OBERRIEDEN], to: ['Thalwil (See)', THALWIL], dep: '10:24', arr: '10:31' })
    const departing = leg({ from: ['Thalwil (See)', THALWIL], to: ['Rüschlikon (See)', RUESCHLIKON], via: [swingOut, back], dep: '10:33', arr: '10:40' })
    const passings = computePassings([arriving, departing], point, at('09:00'))
    expect(passings).toHaveLength(1)
    expect(passings[0]!.stopsAt).toEqual({ station: 'Thalwil (See)', arrival: at('10:31').toISOString(), departure: at('10:33').toISOString() })
  })

  it('separateCallsOfTheSameShipStaySeparate', () => {
    const point = offset(THALWIL, 270, 100)
    const day = [
      leg({ from: ['Oberrieden (See)', OBERRIEDEN], to: ['Thalwil (See)', THALWIL], dep: '10:24', arr: '10:31' }),
      leg({ from: ['Thalwil (See)', THALWIL], to: ['Rüschlikon (See)', RUESCHLIKON], dep: '10:33', arr: '10:40' }),
      leg({ from: ['Rüschlikon (See)', RUESCHLIKON], to: ['Thalwil (See)', THALWIL], dep: '14:20', arr: '14:27' }),
      leg({ from: ['Thalwil (See)', THALWIL], to: ['Oberrieden (See)', OBERRIEDEN], dep: '14:29', arr: '14:36' }),
    ]
    expect(computePassings(day, point, at('09:00')).map((p) => p.stopsAt)).toEqual([
      { station: 'Thalwil (See)', arrival: at('10:31').toISOString(), departure: at('10:33').toISOString() },
      { station: 'Thalwil (See)', arrival: at('14:27').toISOString(), departure: at('14:29').toISOString() },
    ])
  })

  it('terminusArrivalAndNextJourneyStaySeparate', () => {
    // The ship ends a journey at Thalwil at 10:31 and starts the next one there at 11:30.
    const point = offset(THALWIL, 270, 100)
    const day = [
      leg({ from: ['Oberrieden (See)', OBERRIEDEN], to: ['Thalwil (See)', THALWIL], dep: '10:24', arr: '10:31', over: { destination: 'Thalwil (See)', destinationArrival: at('10:31') } }),
      leg({ from: ['Thalwil (See)', THALWIL], to: ['Rüschlikon (See)', RUESCHLIKON], dep: '11:30', arr: '11:37', over: { destination: 'Rüschlikon (See)', destinationArrival: at('11:37') } }),
    ]
    expect(computePassings(day, point, at('09:00')).map((p) => p.stopsAt)).toEqual([
      { station: 'Thalwil (See)', arrival: at('10:31').toISOString(), departure: null },
      { station: 'Thalwil (See)', arrival: null, departure: at('11:30').toISOString() },
    ])
    const later = computePassings(day, point, at('10:40'))
    expect(later).toHaveLength(1)
    expect(later[0]).toMatchObject({ time: at('11:30').toISOString(), stopsAt: { station: 'Thalwil (See)', arrival: null, departure: at('11:30').toISOString() } })
  })

  it('partnerTimeComesFromTheTimetableEvenWithoutAPreciseRoute', () => {
    const point = offset(THALWIL, 270, 100)
    const arriving = leg({ from: ['Oberrieden (See)', OBERRIEDEN], to: ['Thalwil (See)', THALWIL], dep: '10:24', arr: '10:31' })
    const departing = leg({ from: ['Thalwil (See)', THALWIL], to: ['Rüschlikon (See)', RUESCHLIKON], dep: '10:33', arr: '10:40', over: { routeMatch: 'fallback' } })
    const passings = computePassings([arriving, departing], point, at('09:00'))
    expect(passings).toHaveLength(1)
    expect(passings[0]!.stopsAt).toEqual({ station: 'Thalwil (See)', arrival: at('10:31').toISOString(), departure: at('10:33').toISOString() })
    // The same with the arriving leg's route missing: the entry comes from the departing leg.
    const reversed = computePassings([{ segment: { ...arriving.segment, routeMatch: 'fallback' } }, { segment: { ...departing.segment, routeMatch: 'precise' } }], point, at('09:00'))
    expect(reversed).toHaveLength(1)
    expect(reversed[0]).toMatchObject({
      time: at('10:31').toISOString(),
      from: 'Thalwil (See)',
      stopsAt: { station: 'Thalwil (See)', arrival: at('10:31').toISOString(), departure: at('10:33').toISOString() },
    })
  })

  it('waitingShipStaysListedUntilItLeaves', () => {
    const point = offset(THALWIL, 270, 100)
    const day = [
      leg({ from: ['Oberrieden (See)', OBERRIEDEN], to: ['Thalwil (See)', THALWIL], dep: '10:24', arr: '10:31' }),
      leg({ from: ['Thalwil (See)', THALWIL], to: ['Rüschlikon (See)', RUESCHLIKON], dep: '10:40', arr: '10:47' }),
    ]
    expect(computePassings(day, point, at('10:36'))).toHaveLength(1)
    expect(computePassings(day, point, at('10:41'))).toHaveLength(1)
    expect(computePassings(day, point, at('10:43'))).toEqual([])
  })

  it('firstStopHasNoArrival', () => {
    const point = offset(THALWIL, 270, 100)
    const departing = leg({ from: ['Thalwil (See)', THALWIL], to: ['Rüschlikon (See)', RUESCHLIKON], dep: '10:33', arr: '10:40' })
    const passings = computePassings([departing], point, at('09:00'))
    expect(passings).toHaveLength(1)
    expect(passings[0]).toMatchObject({
      time: at('10:33').toISOString(),
      from: 'Thalwil (See)',
      stopsAt: { station: 'Thalwil (See)', arrival: null, departure: at('10:33').toISOString() },
    })
  })

  it('windowAndLimit', () => {
    // Pass-bys are 6 min after departure; now = 12:00.
    const pass = (minutes: number, course: string) => straightPass(hhmm(minutes - 6), hhmm(minutes + 6), { internalCourseNumber: `BAT ${course}` })
    const legs = [pass(12 * 60 - 3, '100'), pass(12 * 60 - 1, '101')]
    for (let i = 24; i >= 0; i--) legs.push(pass(12 * 60 + 5 + i * 10, String(i + 1)))
    const passings = computePassings(legs, POINT_180_M_OFF_THE_MIDDLE, at('12:00'))
    expect(passings).toHaveLength(MAX_PASSINGS)
    expect(passings.map((p) => p.course)).toEqual(['101', ...Array.from({ length: 19 }, (_, i) => String(i + 1))])
    const times = passings.map((p) => new Date(p.time).getTime())
    expect(times).toEqual([...times].sort((x, y) => x - y))
  })
})
