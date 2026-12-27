import { NextRequest } from 'next/server'
import { describe, expect, it, vi } from 'vitest'

const upstream = vi.hoisted(() => ({ fail: false, calls: [] as [number, number][] }))
vi.mock('@/lib/passings.server', () => ({
  getPassings: async (lat: number, lon: number) => {
    upstream.calls.push([lat, lon])
    if (upstream.fail) throw new Error('stationboards down')
    if (lat < 47) return null
    return { lake: 'Zürichsee', updatedAt: '2026-12-24T09:41:00.000Z', passings: [] }
  },
}))

import { GET, OPTIONS } from './route'

const get = (query: string) => GET(new NextRequest(`http://localhost/api/passings${query}`))

describe('GET /api/passings', () => {
  it('answers with the pass-bys at the point, cached a minute, for any origin', async () => {
    const res = await get('?lat=47.2966&lon=8.565')
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Cache-Control')).toBe('public, s-maxage=60')
    expect(await res.json()).toMatchObject({ lake: 'Zürichsee', passings: [] })
    expect(upstream.calls).toEqual([[47.2966, 8.565]])
  })

  it('refuses missing or invalid coordinates', async () => {
    upstream.calls = []
    for (const query of ['', '?lon=8.5', '?lat=47.2', '?lat=abc&lon=8.5', '?lat=95&lon=8.5', '?lat=47&lon=181', '?lat=&lon=8.5']) {
      const res = await get(query)
      expect(res.status, query).toBe(400)
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    }
    expect(upstream.calls).toEqual([])
  })

  it('answers 404 away from any lake and 502 if the timetable can’t be loaded', async () => {
    const none = await get('?lat=46.5&lon=8')
    expect(none.status).toBe(404)
    expect(await none.json()).toEqual({ error: 'no lake nearby' })
    upstream.fail = true
    const res = await get('?lat=47.3&lon=8.5')
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'upstream failed' })
  })

  it('answers preflight requests', async () => {
    const res = await OPTIONS()
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('GET, OPTIONS')
  })
})
