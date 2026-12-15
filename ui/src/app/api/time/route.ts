/**
 * GET /api/time — SOHAM's server clock.
 *
 * The server runs on IST (TZ is pinned to Asia/Kolkata in next.config.js and
 * apphosting.yaml), and this endpoint is what the chat's clock widgets read,
 * so a phone in another timezone still shows SOHAM's time.
 *
 * Response:
 *   { now, ist: {iso, time, dateLong, ...}, timezone, label, utcOffset, unixMs }
 *
 * No auth, no cache, tiny body — it is polled by the chat only while a clock
 * widget is on screen.
 */

import { NextResponse } from 'next/server';
import { getSohamTime, SOHAM_TIME_ZONE, SOHAM_TIME_ZONE_LABEL } from '@/lib/soham-time';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function timeResponse() {
  const now = new Date();
  const ist = getSohamTime(now);
  return NextResponse.json(
    {
      now: now.toISOString(),
      unixMs: now.getTime(),
      ist,
      timezone: SOHAM_TIME_ZONE,
      label: SOHAM_TIME_ZONE_LABEL,
      utcOffset: ist.utcOffset,
      serverUtcOffsetMinutes: -now.getTimezoneOffset(),
    },
    {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        'Access-Control-Allow-Origin': '*',
      },
    }
  );
}

export async function GET() {
  return timeResponse();
}

export async function HEAD() {
  return timeResponse();
}

export async function POST() {
  return timeResponse();
}
