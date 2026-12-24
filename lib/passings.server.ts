// The next boats passing a point: the nearest lake's timetable of the day,
// turned into pass-bys by computePassings.

import { loadServerLakeData } from './geojson-routes.server'
import { LAKES, type Station } from './lakes-config'
import { type ApiPassing, computePassings } from './passings'
import { zurichDate } from './positions'
import { forgetPast, getLakeSchedule } from './positions.server'

/** A point further from every station belongs to no lake. */
const MAX_LAKE_DISTANCE_M = 5_000

const lakeStations = new Map<string, Promise<Station[]>>()

function stationsOf(lakeId: string): Promise<Station[]> {
  let stations = lakeStations.get(lakeId)
  if (!stations) {
    stations = loadServerLakeData(lakeId).then((d) => d.stations)
    lakeStations.set(lakeId, stations)
    stations.catch(() => lakeStations.delete(lakeId))
  }
  return stations
}

function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2
  return 2 * 6_371_000 * Math.asin(Math.sqrt(a))
}

/** The lake with the station nearest to the point; null if that station is more than 5 km away. */
export async function findLakeForPoint(lat: number, lon: number): Promise<{ lakeId: string; distanceM: number } | null> {
  const nearest = await Promise.all(
    Object.keys(LAKES).map(async (lakeId) => ({
      lakeId,
      distanceM: Math.min(...(await stationsOf(lakeId)).map((s) => haversineM(lat, lon, s.latitude, s.longitude))),
    })),
  )
  const best = nearest.reduce((a, b) => (b.distanceM < a.distanceM ? b : a))
  return best.distanceM <= MAX_LAKE_DISTANCE_M ? best : null
}

type Schedule = Awaited<ReturnType<typeof getLakeSchedule>>
const logged = new WeakSet<Schedule>()

/** The day's schedule; says once per load how many of its legs can be used for pass-bys. */
async function scheduleOf(lakeId: string, date: string): Promise<Schedule> {
  const schedule = await getLakeSchedule(lakeId, date)
  if (!logged.has(schedule)) {
    logged.add(schedule)
    const precise = schedule.segments.filter((s) => s.segment.routeMatch === 'precise').length
    console.log(`passings: ${lakeId} ${precise}/${schedule.segments.length} legs with a precise route`)
  }
  return schedule
}

/** The next boats passing the point, today's or, after the last one, tomorrow's; null: no lake within 5 km. */
export async function getPassings(lat: number, lon: number, now = new Date()): Promise<{ lake: string; updatedAt: string; passings: ApiPassing[] } | null> {
  const lake = await findLakeForPoint(lat, lon)
  if (!lake) return null
  const { lakeId } = lake
  const today = zurichDate(now)
  forgetPast(lakeId, today)
  const point = { lat, lon }
  let passings = computePassings((await scheduleOf(lakeId, today)).segments, point, now)
  if (passings.length === 0) {
    const tomorrow = zurichDate(new Date(now.getTime() + 24 * 60 * 60_000))
    // A failed load of tomorrow leaves the list empty.
    passings = await scheduleOf(lakeId, tomorrow).then(
      (next) => computePassings(next.segments, point, now),
      () => [],
    )
  }
  return { lake: LAKES[lakeId]!.name, updatedAt: now.toISOString(), passings }
}
