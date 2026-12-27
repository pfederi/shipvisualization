import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ShipRouteData } from './geojson-routes'
import { createRouteSegmentFromStationboard } from './ship-position'

// Gerade Nord-Süd-Linie; bei 47.3° Breite sind 0.001° Länge rund 75 m.
const LINE_LON = 8.6
const line: ShipRouteData = {
  id: 'line',
  name: 'Testlinie',
  coordinates: Array.from({ length: 11 }, (_, i) => ({ lat: 47.3 + i * 0.002, lon: LINE_LON })),
}

function segmentFor(lonOffset: number, routes: ShipRouteData[], lakeId?: string) {
  const stations = new Map([
    ['A', { lat: 47.3, lon: LINE_LON + lonOffset }],
    ['B', { lat: 47.32, lon: LINE_LON + lonOffset }],
  ])
  return createRouteSegmentFromStationboard(
    'A', 'B', new Date('2026-07-01T10:00:00Z'), '1', stations, routes, undefined, undefined, lakeId
  )!
}

const NEAR = 0.00133 // ~100 m
const FAR = 0.0398 // ~3 km

describe('route match quality', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('stationsOnTheRouteArePrecise', () => {
    expect(segmentFor(NEAR, [line]).routeMatch).toBe('precise')
  })

  it('stationsFarFromTheRouteAreFallback', () => {
    expect(segmentFor(FAR, [line]).routeMatch).toBe('fallback')
  })

  it('noRouteLeavesMatchUndefined', () => {
    expect(segmentFor(NEAR, []).routeMatch).toBeUndefined()
  })

  it('lakeSpecificRoutesArePrecise', () => {
    const rundfahrt = { ...line, ref: '3661' }
    expect(segmentFor(FAR, [rundfahrt], 'aegerisee').routeMatch).toBe('precise')
  })
})
