import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { parseFerryStationsGeoJSON, parseRoutesGeoJSON, type ShipRouteData } from './geojson-routes'
import { LAKES, loadLakeData, type Station } from './lakes-config'

const loaded = new Map<string, Promise<ShipRouteData[]>>()

/** Routes of a lake from public/<geojsonPath>, read once per path; for server code (the relative fetch fails in Node). */
export function loadRoutesFromFile(geojsonPath: string): Promise<ShipRouteData[]> {
  let routes = loaded.get(geojsonPath)
  if (!routes) {
    routes = readFile(path.join(process.cwd(), 'public', geojsonPath), 'utf8').then((text) => parseRoutesGeoJSON(JSON.parse(text)))
    loaded.set(geojsonPath, routes)
    routes.catch(() => loaded.delete(geojsonPath))
  }
  return routes
}

/**
 * The stations the map shows for a lake: loadLakeData plus, on the server, the
 * stations of the lake's GeoJSON (loadLakeData fetches those by relative URL,
 * which fails in Node; Walensee has no others). Zürichsee has a manual list only.
 */
export async function loadServerLakeData(lakeId: string): Promise<{ stations: Station[]; mapping: Record<string, string> }> {
  const { stations, mapping } = await loadLakeData(lakeId)
  if (lakeId === 'zurichsee') return { stations, mapping }
  const text = await readFile(path.join(process.cwd(), 'public', LAKES[lakeId]!.geojsonPath), 'utf8')
  const names = new Set(stations.map((s) => s.name))
  const uics = new Set(stations.map((s) => s.uic_ref))
  const combined = [...stations]
  for (const station of parseFerryStationsGeoJSON(JSON.parse(text))) {
    if (names.has(station.name)) continue
    names.add(station.name)
    // Another spelling of a known station keeps its name only: the UIC code stays with the first.
    combined.push(station.uic_ref && uics.has(station.uic_ref) ? { ...station, uic_ref: undefined } : station)
    uics.add(station.uic_ref)
  }
  return { stations: combined, mapping }
}
