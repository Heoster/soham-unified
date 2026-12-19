/**
 * GET /api/agent/geo — the visitor's approximate city, from their request IP.
 *
 * ── What is stored ─────────────────────────────────────────────────────────
 *
 * Nothing. The IP is used as a cache key in process memory for twenty minutes so
 * a single session does not hammer a free geolocation API, and the answer is
 * returned to the browser which owns it. It is never written to a database, never
 * attached to a session, and never logged.
 *
 * ── What is returned ───────────────────────────────────────────────────────
 *
 * City, region, country and timezone — never coordinates. A prompt gets "around
 * Mawana, Uttar Pradesh"; a latitude is a false precision that a model will
 * happily read as a street address.
 */

import { NextRequest, NextResponse } from 'next/server';

import { clientIpFrom, geolocateIp, isPublicClientIp } from '@/lib/agent-web';
import { checkRateLimit } from '@/lib/rate-limiter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const LIMIT = { limit: 30, windowMs: 60_000, prefix: 'agent-geo' } as const;

const HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
} as const;

export async function GET(request: NextRequest) {
  const ip = clientIpFrom(request.headers);
  const gate = checkRateLimit(ip || 'unknown', LIMIT);
  if (!gate.success) {
    return NextResponse.json({ ok: false, reason: 'rate-limited' }, { status: 429, headers: HEADERS });
  }

  if (!isPublicClientIp(ip)) {
    // Local development, a private network, or a proxy that strips the header.
    // This is a normal answer, not an error: the prompt simply says the location
    // is unknown, and the model asks instead of guessing.
    return NextResponse.json({ ok: false, reason: 'no-public-ip' }, { headers: HEADERS });
  }

  const location = await geolocateIp(ip);
  if (!location) {
    return NextResponse.json({ ok: false, reason: 'unresolved' }, { headers: HEADERS });
  }

  return NextResponse.json({ ok: true, ...location }, { headers: HEADERS });
}
