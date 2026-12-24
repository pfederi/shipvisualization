import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScheduleSegment } from './positions'

type Leg = { segment: ScheduleSegment }

const stations = vi.hoisted(() => ({
  byLake: {
    zurichsee: [{ name: 'Thalwil (See)', latitude: 47.2957, longitude: 8.5677 }],
    bielersee: [{ name: 'Biel/Bienne (Schiff)', latitude: 47.1327, longitude: 7.2405 }],
  } as Record<string, { name: string; latitude: number; longitude: number }[]>,
}))
const schedule = vi.hoisted(() => ({ calls: [] as [string, string][], byDate: {} as Record<string, unknown[]>, failing: new Set<string>(), held: new Map<string, Promise<void>>(), loaded: new Map<unknown, { segments: unknown[] }>() }))

vi.mock('./geojson-routes.server', () => ({
  loadServerLakeData: async (lakeId: string) => ({ stations: stations.byLake[lakeId] ?? [], mapping: {} }),
}))
vi.mock('./positions.server', () => ({
  forgetPast: () => {},
  getLakeSchedule: async (lakeId: string, date: string) => {
    schedule.calls.push([lakeId, date])
    await schedule.held.get(date)
    if (schedule.failing.has(date)) throw new Error('stationboards down')
    // Like the real cache: the same object for as long as a day's legs stay loaded.
    const segments = (schedule.byDate[date] ??= [])
    if (!schedule.loaded.has(segments)) schedule.loaded.set(segments, { segments })
    return schedule.loaded.get(segments)
  },
}))

import { findLakeForPoint, getPassings } from './passings.server'

/** A leg running south to north past Thalwil, with a precise route unless said otherwise. */
const leg = (dep: string, routeMatch: 'precise' | 'fallback' = 'precise'): Leg => {
  const from = { name: 'Oberrieden (See)', lat: 47.276, lon: 8.5705 }
  const to = { name: 'Rüschlikon (See)', lat: 47.31, lon: 8.5705 }
  const departureTime = new Date(dep)
  return {
    segment: {
      from,
      to,
      departureTime,
      arrivalTime: new Date(departureTime.getTime() + 10 * 60_000),
      arrivalAtFromStation: departureTime,
      distance: 3.8,
      routeCoordinates: [from, to],
      routeMatch,
      resolvedShipName: 'Panta Rhei',
      internalCourseNumber: 'BAT 7',
      officialCourseNumber: '3707',
      destination: 'Zürich Bürkliplatz (See)',
      destinationArrival: null,
    },
  }
}

const THALWIL = { lat: 47.2933, lon: 8.5712 }

beforeEach(() => {
  schedule.calls = []
  schedule.byDate = {}
  schedule.failing.clear()
  schedule.held.clear()
})

describe('findLakeForPoint', () => {
  it('picks the lake of the nearest station, none further than 5 km', async () => {
    const thalwil = await findLakeForPoint(THALWIL.lat, THALWIL.lon)
    expect(thalwil?.lakeId).toBe('zurichsee')
    expect(thalwil?.distanceM).toBeGreaterThan(200)
    expect(thalwil?.distanceM).toBeLessThan(400)
    expect(await findLakeForPoint(46.948, 7.4474)).toBeNull()
  })
})

describe('getPassings', () => {
  it('answers with the lake’s display name and today’s pass-bys', async () => {
    schedule.byDate['2026-12-24'] = [leg('2026-12-24T10:00:00Z')]
    const now = new Date('2026-12-24T09:00:00Z')
    const result = await getPassings(THALWIL.lat, THALWIL.lon, now)
    expect(result).toMatchObject({ lake: 'Zürichsee', updatedAt: now.toISOString(), passings: [{ ship: 'Panta Rhei', course: '7' }] })
    expect(schedule.calls).toEqual([['zurichsee', '2026-12-24'], ['zurichsee', '2026-12-25']])
  })

  it('loads tomorrow alongside today, not after it', async () => {
    let release = () => {}
    schedule.held.set('2026-12-24', new Promise<void>((resolve) => (release = resolve)))
    const result = getPassings(THALWIL.lat, THALWIL.lon, new Date('2026-12-24T22:30:00Z'))
    await vi.waitFor(() => expect(schedule.calls).toEqual([['zurichsee', '2026-12-24'], ['zurichsee', '2026-12-25']]))
    release()
    await result
  })

  it('doesn’t wait for tomorrow while today has pass-bys', async () => {
    schedule.byDate['2026-12-24'] = [leg('2026-12-24T10:00:00Z')]
    schedule.held.set('2026-12-25', new Promise<void>(() => {}))
    expect((await getPassings(THALWIL.lat, THALWIL.lon, new Date('2026-12-24T09:00:00Z')))?.passings).toHaveLength(1)
  })

  it('answers null away from any lake, without loading a timetable', async () => {
    expect(await getPassings(46.948, 7.4474)).toBeNull()
    expect(schedule.calls).toEqual([])
  })

  it('asks for the schedule of the lake itself for the three lakes (it holds the connected ones)', async () => {
    await getPassings(47.1327, 7.241, new Date('2026-12-24T09:00:00Z'))
    expect(schedule.calls[0]).toEqual(['bielersee', '2026-12-24'])
  })

  it('falls back to tomorrow after the last boat', async () => {
    schedule.byDate['2026-12-24'] = [leg('2026-12-24T09:00:00Z')]
    schedule.byDate['2026-12-25'] = [leg('2026-12-25T08:00:00Z')]
    // 23:30 in Zurich.
    const result = await getPassings(THALWIL.lat, THALWIL.lon, new Date('2026-12-24T22:30:00Z'))
    expect(schedule.calls).toEqual([['zurichsee', '2026-12-24'], ['zurichsee', '2026-12-25']])
    expect(result?.passings).toHaveLength(1)
    expect(result?.passings[0]!.time.startsWith('2026-12-25T08')).toBe(true)
  })

  it('leaves the list empty if tomorrow can’t be loaded, but reports a failure of today', async () => {
    const now = new Date('2026-12-24T22:30:00Z')
    schedule.failing.add('2026-12-25')
    expect((await getPassings(THALWIL.lat, THALWIL.lon, now))?.passings).toEqual([])
    schedule.failing.add('2026-12-24')
    await expect(getPassings(THALWIL.lat, THALWIL.lon, now)).rejects.toThrow('stationboards down')
  })

  it('goes on to tomorrow if today’s timetable is empty (no boats that day)', async () => {
    schedule.failing.add('2026-12-24')
    schedule.byDate['2026-12-25'] = [leg('2026-12-25T08:00:00Z')]
    const result = await getPassings(THALWIL.lat, THALWIL.lon, new Date('2026-12-24T09:00:00Z'))
    expect(result?.passings).toHaveLength(1)
    expect(result?.passings[0]!.time.startsWith('2026-12-25T08')).toBe(true)
  })

  it.each([
    // 23:30 in Zurich, the evening before the clocks go forward: 24 h later is already the 29th.
    ['2027-03-27T22:30:00Z', '2027-03-27', '2027-03-28'],
    // 00:30 in Zurich on the day the clocks go back: 24 h later is still the 31st.
    ['2027-10-30T22:30:00Z', '2027-10-31', '2027-11-01'],
  ])('takes the next calendar day as tomorrow at %s', async (now, today, tomorrow) => {
    await getPassings(THALWIL.lat, THALWIL.lon, new Date(now))
    expect(schedule.calls).toEqual([['zurichsee', today], ['zurichsee', tomorrow]])
  })

  it('logs once per loaded schedule how many legs have a precise and a usable route', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const legs = [leg('2026-12-24T10:00:00Z'), leg('2026-12-24T11:00:00Z', 'fallback')]
    schedule.byDate['2026-12-24'] = legs
    const now = new Date('2026-12-24T09:00:00Z')
    await getPassings(THALWIL.lat, THALWIL.lon, now)
    await getPassings(THALWIL.lat, THALWIL.lon, now)
    expect(log.mock.calls.filter((c) => String(c[0]).startsWith('passings:'))).toEqual([
      ['passings: zurichsee 1/2 legs with a precise route, 1 usable'],
      // Tomorrow has no legs here: loaded with today, logged once too.
      ['passings: zurichsee 0/0 legs with a precise route, 0 usable'],
    ])
    log.mockRestore()
  })
})
