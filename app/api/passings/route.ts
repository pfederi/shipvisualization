import { NextRequest, NextResponse } from 'next/server'
import { getPassings } from '@/lib/passings.server'

export const dynamic = 'force-dynamic'

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' }

/** A query value within ±max degrees; NaN if missing or not a number. */
function degrees(value: string | null, max: number): number {
  const n = value?.trim() ? Number(value) : NaN
  return Math.abs(n) <= max ? n : NaN
}

/** GET /api/passings?lat=47.2966&lon=8.5650 → { lake, updatedAt, passings: [...] } */
export async function GET(req: NextRequest) {
  const lat = degrees(req.nextUrl.searchParams.get('lat'), 90)
  const lon = degrees(req.nextUrl.searchParams.get('lon'), 180)
  if (Number.isNaN(lat) || Number.isNaN(lon)) return NextResponse.json({ error: 'invalid coordinates' }, { status: 400, headers: CORS })
  try {
    const body = await getPassings(lat, lon)
    if (!body) return NextResponse.json({ error: 'no lake nearby' }, { status: 404, headers: CORS })
    return NextResponse.json(body, { headers: { ...CORS, 'Cache-Control': 'public, s-maxage=60' } })
  } catch (err) {
    console.error('passings failed:', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'upstream failed' }, { status: 502, headers: CORS })
  }
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS })
}
