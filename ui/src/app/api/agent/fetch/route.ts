/**
 * POST /api/agent/fetch — read a URL as text for the agent's `web_read` tool.
 *
 * The guard lives in `lib/agent-web.ts` and is the whole point of this route
 * existing on our server: a model-supplied URL is fetched from *our* network
 * position, so private ranges, metadata endpoints and odd ports are refused
 * before a request is made.
 *
 * Rate limited per IP, because this endpoint is an outbound fetch and would
 * otherwise be a free relay.
 */

import { NextRequest, NextResponse } from 'next/server';

import { readPage, WebReadError } from '@/lib/agent-web';
import { checkRateLimit, getClientIp } from '@/lib/rate-limiter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const LIMIT = { limit: 20, windowMs: 60_000, prefix: 'agent-fetch' } as const;

const NO_STORE = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
} as const;

export async function POST(request: NextRequest) {
  const ip = getClientIp(request);
  const gate = checkRateLimit(ip, LIMIT);
  if (!gate.success) {
    return NextResponse.json(
      { ok: false, error: 'Too many page reads from this address. Wait a moment.' },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(Math.ceil(gate.retryAfterMs / 1000)) } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Expected a JSON body with a "url".' }, { status: 400, headers: NO_STORE });
  }

  const url = body && typeof body === 'object' ? (body as Record<string, unknown>).url : undefined;
  if (typeof url !== 'string' || !url.trim()) {
    return NextResponse.json({ ok: false, error: 'Expected a JSON body with a "url".' }, { status: 400, headers: NO_STORE });
  }

  const page = await readPage(url.trim().slice(0, 2_000));

  // A refusal is a 200 with `ok: false`: the agent reads the message and adapts,
  // which is not an exceptional condition from its side.
  return NextResponse.json(page, { headers: NO_STORE });
}

export async function GET() {
  return NextResponse.json(
    { error: 'METHOD_NOT_ALLOWED', message: 'POST { "url": "https://…" } to read a page.' },
    { status: 405, headers: NO_STORE },
  );
}

/** Exported for the type checker: `WebReadError` is thrown, never serialised. */
export type FetchRouteError = WebReadError;
