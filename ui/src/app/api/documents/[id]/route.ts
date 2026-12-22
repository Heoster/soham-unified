/**
 * /api/documents/[id] — remove one document and its vectors.
 *
 *   DELETE ?userId=…  → { deleted: true, id }
 *
 * Deleting has to reach the vector index as well as the registry, or the
 * chunks keep being retrieved for a file the user believes is gone. The backend
 * does both; this route just does not let the request through without an owner.
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, getClientIp, LIMITS } from '@/lib/rate-limiter';

const SERVER_URL =
  process.env.NEXT_PUBLIC_SERVER_URL ||
  process.env.SERVER_URL ||
  'http://localhost:8080';

const SOHAM_API_KEY = process.env.SOHAM_API_KEY;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_USER_ID = 128;
const USER_ID_PATTERN = /^[A-Za-z0-9._:@-]+$/;
const MAX_ID_LENGTH = 128;

function readUserId(raw: unknown): string | null {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || value.length > MAX_USER_ID) return null;
  return USER_ID_PATTERN.test(value) ? value : null;
}

function readDocumentId(raw: unknown): string | null {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || value.length > MAX_ID_LENGTH) return null;
  // Ids are server-generated UUIDs; anything else is not worth forwarding into
  // a URL path or a Supabase filter.
  return /^[A-Za-z0-9._:-]+$/.test(value) ? value : null;
}

function relayError(status: number, body: unknown, fallback: string): NextResponse {
  const entry = (body ?? {}) as Record<string, unknown>;
  const message =
    typeof entry.message === 'string' && entry.message.trim() ? entry.message.trim() : fallback;
  const code = typeof entry.error === 'string' ? entry.error : undefined;
  return NextResponse.json(
    { error: code ?? 'REQUEST_FAILED', message },
    { status: status === 401 || status === 403 ? 502 : status }
  );
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const rl = checkRateLimit(getClientIp(request), LIMITS.general);
  if (!rl.success) {
    return NextResponse.json(
      { error: 'RATE_LIMITED', message: 'Too many requests. Please wait a moment.' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)) } }
    );
  }

  const userId = readUserId(request.nextUrl.searchParams.get('userId'));
  if (!userId) {
    return NextResponse.json(
      { error: 'MISSING_USER', message: 'A valid userId is required.' },
      { status: 400 }
    );
  }

  const id = readDocumentId((await context.params)?.id);
  if (!id) {
    return NextResponse.json(
      { error: 'MISSING_ID', message: 'A valid document id is required.' },
      { status: 400 }
    );
  }

  try {
    const upstream = await fetch(
      `${SERVER_URL}/api/documents/${encodeURIComponent(id)}?userId=${encodeURIComponent(userId)}`,
      {
        method: 'DELETE',
        headers: {
          ...(SOHAM_API_KEY ? { Authorization: `Bearer ${SOHAM_API_KEY}` } : {}),
        },
        signal: AbortSignal.timeout(60_000),
      }
    );

    const body = await upstream.json().catch(() => null);

    if (!upstream.ok) {
      return relayError(upstream.status, body, 'That document could not be deleted.');
    }

    return NextResponse.json(body ?? { deleted: true, id });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return NextResponse.json(
      {
        error: timedOut ? 'TIMEOUT' : 'UPSTREAM_UNREACHABLE',
        message: timedOut
          ? 'Deleting took too long. Please try again.'
          : 'Could not reach the server. Check your connection and try again.',
      },
      { status: 504 }
    );
  }
}
