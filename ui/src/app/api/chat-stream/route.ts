/**
 * /api/chat-stream — SSE proxy
 *
 * Forwards the POST body to the backend /api/chat/stream endpoint and
 * pipes the SSE response back to the browser verbatim.
 *
 * The browser connects to this Next.js route (same origin) so there are
 * no CORS issues. This route adds rate-limiting and auth header injection.
 */

import { NextRequest } from 'next/server';
import { checkRateLimit, getClientIp, LIMITS } from '@/lib/rate-limiter';

/*
 * Forward the user's identity to the backend.
 *
 * This route is a thin proxy, and until now it dropped `X-User-Token` — so a
 * signed-in visitor arrived at the backend looking anonymous, which costs them
 * their memory, their per-account allowance and (on private routes) the request
 * itself. The header is only ever forwarded, never interpreted here: the backend
 * verifies the signature.
 */
function withUserToken(request: Request | undefined, headers: Record<string, string>): Record<string, string> {
  // `undefined` for an OPTIONS preflight, which carries no identity to forward.
  const token = request?.headers.get('x-user-token');
  if (token) headers['X-User-Token'] = token;
  return headers;
}


const SERVER_URL =
  process.env.NEXT_PUBLIC_SERVER_URL ||
  process.env.SERVER_URL ||
  'http://localhost:8080';

const SOHAM_API_KEY = process.env.SOHAM_API_KEY;

export const dynamic = 'force-dynamic'; // never cache this route

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: withUserToken(undefined, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    }),
  });
}

export async function POST(request: NextRequest) {
  // ── Rate limit ──────────────────────────────────────────────────────────────
  const ip = getClientIp(request);
  const rl = checkRateLimit(ip, LIMITS.chat);
  if (!rl.success) {
    return new Response(
      `data: ${JSON.stringify({ type: 'error', text: 'Too many requests. Please wait a moment.' })}\n\n`,
      {
        status: 429,
        headers: withUserToken(request, {
          'Content-Type': 'text/event-stream',
          'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)),
        }),
      }
    );
  }

  // ── Parse body ──────────────────────────────────────────────────────────────
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return new Response(
      `data: ${JSON.stringify({ type: 'error', text: 'Invalid JSON in request body.' })}\n\n`,
      { status: 400, headers: withUserToken(request, { 'Content-Type': 'text/event-stream' }) }
    );
  }

  if (!body.message || typeof body.message !== 'string' || !String(body.message).trim()) {
    return new Response(
      `data: ${JSON.stringify({ type: 'error', text: 'Message is required.' })}\n\n`,
      { status: 400, headers: { 'Content-Type': 'text/event-stream' } }
    );
  }

  // ── Proxy to backend SSE endpoint ──────────────────────────────────────────
  try {
    const upstream = await fetch(`${SERVER_URL}/api/chat/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${SOHAM_API_KEY}`,
      },
      body: JSON.stringify(body),
      // @ts-ignore — Node 18+ fetch supports duplex
      duplex: 'half',
    });

    if (!upstream.ok || !upstream.body) {
      const errText = await upstream.text().catch(() => '');
      return new Response(
        `data: ${JSON.stringify({ type: 'error', text: `Backend error: ${upstream.status} ${errText}` })}\n\ndata: ${JSON.stringify({ type: 'done' })}\n\n`,
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    }

    // Pipe the upstream SSE stream directly to the browser
    return new Response(upstream.body, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch (error) {
    // "fetch failed" is what the runtime raises; it means nothing to a user.
    // Name the actual problem, and say which service is down.
    const detail = error instanceof Error ? error.message : 'Unknown error';
    const message =
      detail === 'fetch failed' || detail.includes('ECONNREFUSED') || detail.includes('ENOTFOUND')
        ? 'SOHAM\'s server could not be reached. Please try again in a moment.'
        : `SOHAM could not answer that: ${detail}`;
    console.error('[chat-stream] backend unreachable:', detail);
    return new Response(
      `data: ${JSON.stringify({ type: 'error', text: message })}\n\ndata: ${JSON.stringify({ type: 'done' })}\n\n`,
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
    );
  }
}
