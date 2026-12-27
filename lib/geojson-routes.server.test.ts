import { describe, expect, it, vi } from 'vitest'
import { loadRoutesFromFile, loadServerLakeData } from './geojson-routes.server'

// Outside a request unstable_cache has no cache to use.
vi.mock('next/cache', () => ({ unstable_cache: (load: () => unknown) => load }))

describe('loadRoutesFromFile', () => {
  it('reads the routes of a lake from public/ on the server, once', async () => {
    const routes = await loadRoutesFromFile('/data/zurichsee.geojson')
    expect(routes.length).toBeGreaterThan(50)
    expect(routes[0]!.coordinates.length).toBeGreaterThan(1)
    expect(await loadRoutesFromFile('/data/zurichsee.geojson')).toBe(routes)
  })
})

describe('loadServerLakeData', () => {
  it('adds the stations of the lake’s GeoJSON, which the browser fetches and the server can’t', async () => {
    const walensee = await loadServerLakeData('walensee')
    expect(walensee.stations.length).toBe(10)
    expect(walensee.stations.every((s) => s.uic_ref)).toBe(true)
  })

  it('keeps the manual stations as they are, and their UIC codes theirs', async () => {
    const { loadLakeData } = await import('./lakes-config')
    const manual = (await loadLakeData('thunersee')).stations
    const { stations } = await loadServerLakeData('thunersee')
    expect(stations.slice(0, manual.length)).toEqual(manual)
    const uics = stations.map((s) => s.uic_ref).filter(Boolean)
    expect(new Set(uics).size).toBe(uics.length)
  })

  it('leaves Zürichsee to its manual list', async () => {
    const { ZURICHSEE_STATIONS } = await import('./stations/zurichsee')
    expect((await loadServerLakeData('zurichsee')).stations).toEqual(ZURICHSEE_STATIONS)
  })
})
