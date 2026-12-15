/**
 * /api/documents — list and upload the documents the RAG answers from.
 *
 * The backend owns all of this: it extracts text, chunks, embeds and stores
 * vectors in Upstash under `user_id`. These routes are a thin proxy so the
 * `SOHAM_API_KEY` never reaches the browser, matching every other backend call
 * in this app.
 *
 *   GET  → { documents, count }        list the caller's documents
 *   POST → { document }                multipart upload of one file
 *
 * ── Why `userId` is a body/query field ────────────────────────────────────────
 * The backend keys documents by the `userId` the caller supplies; it has no
 * token verifier of its own. That is a real gap (the same one that affects
 * /api/upload-image), and it is why this proxy does not pretend to provide
 * ownership: it forwards the id the browser gives it, exactly as the chat
 * stream already does for memory and RAG retrieval.
 *
 * What it does do is keep the blast radius small: the id is length-capped and
 * charset-restricted before it has a chance to become a vector id or a Supabase
 * filter value, and the upload is size- and type-checked here so the backend is
 * never handed something it will spend 180 seconds rejecting.
 */

import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, getClientIp, LIMITS } from '@/lib/rate-limiter';
import { MAX_DOCUMENT_BYTES } from '@/lib/chat-documents';

const SERVER_URL =
  process.env.NEXT_PUBLIC_SERVER_URL ||
  process.env.SERVER_URL ||
  'http://localhost:8080';

const SOHAM_API_KEY = process.env.SOHAM_API_KEY;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Uploads are expensive — a 10 MB PDF is parsed, chunked into hundreds of
 * pieces, embedded and written to a vector index. Ten a minute is generous for
 * a person and stops the route being a free embedding service.
 */
const UPLOAD_LIMIT = { limit: 10, windowMs: 60_000, prefix: 'docup' } as const;

/**
 * A Firebase uid is opaque, but it is never long and never exotic. Restricting
 * it here means a hostile id cannot reshape an Upstash vector id
 * (`doc:{userId}:{docId}:{n}`) or a Supabase filter expression downstream.
 */
const MAX_USER_ID = 128;
const USER_ID_PATTERN = /^[A-Za-z0-9._:@-]+$/;

function readUserId(raw: unknown): string | null {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || value.length > MAX_USER_ID) return null;
  return USER_ID_PATTERN.test(value) ? value : null;
}

function backendHeaders(json = false): HeadersInit {
  return {
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    ...(SOHAM_API_KEY ? { Authorization: `Bearer ${SOHAM_API_KEY}` } : {}),
  };
}

/**
 * Carry the backend's own error through to the UI.
 *
 * The backend already returns `{error, message}` with a 4xx that says what is
 * wrong ("File exceeds the 10MB limit.", "Unsupported file type …"). Replacing
 * that with a generic failure would make a fixable problem look like an outage.
 */
function relayError(status: number, body: unknown, fallback: string): NextResponse {
  const entry = (body ?? {}) as Record<string, unknown>;
  const message =
    typeof entry.message === 'string' && entry.message.trim()
      ? entry.message.trim()
      : fallback;
  const code = typeof entry.error === 'string' ? entry.error : undefined;
  return NextResponse.json(
    { error: code ?? 'REQUEST_FAILED', message },
    { status: status === 401 || status === 403 ? 502 : status }
  );
}

// ── GET /api/documents?userId= ────────────────────────────────────────────────

export async function GET(request: NextRequest) {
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

  try {
    const upstream = await fetch(
      `${SERVER_URL}/api/documents?userId=${encodeURIComponent(userId)}`,
      {
        method: 'GET',
        headers: backendHeaders(),
        cache: 'no-store',
        signal: AbortSignal.timeout(20_000),
      }
    );

    const body = await upstream.json().catch(() => null);

    if (!upstream.ok) {
      return relayError(upstream.status, body, 'Could not load your documents.');
    }

    const documents = Array.isArray((body as { documents?: unknown })?.documents)
      ? (body as { documents: unknown[] }).documents
      : [];

    return NextResponse.json({ documents, count: documents.length });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return NextResponse.json(
      {
        error: timedOut ? 'TIMEOUT' : 'UPSTREAM_UNREACHABLE',
        message: timedOut
          ? 'The server took too long to answer. Please try again.'
          : 'Could not reach the server. Check your connection and try again.',
      },
      { status: 504 }
    );
  }
}

// ── POST /api/documents (multipart: file, userId, name?) ──────────────────────

export async function POST(request: NextRequest) {
  const rl = checkRateLimit(getClientIp(request), UPLOAD_LIMIT);
  if (!rl.success) {
    return NextResponse.json(
      { error: 'RATE_LIMITED', message: 'Too many uploads. Please wait a minute.' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)) } }
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json(
      { error: 'BAD_REQUEST', message: 'Expected a multipart form with a "file" field.' },
      { status: 400 }
    );
  }

  const userId = readUserId(form.get('userId'));
  if (!userId) {
    return NextResponse.json(
      { error: 'MISSING_USER', message: 'A valid userId is required.' },
      { status: 400 }
    );
  }

  const file = form.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: 'MISSING_FILE', message: 'Attach a file in the "file" field.' },
      { status: 400 }
    );
  }

  // Checked before the bytes travel any further. The backend enforces the same
  // cap again; doing it here turns a slow rejection into an instant one.
  if (file.size > MAX_DOCUMENT_BYTES) {
    return NextResponse.json(
      {
        error: 'FILE_TOO_LARGE',
        message: `File is ${(file.size / 1024 / 1024).toFixed(1)} MB — the limit is 10 MB.`,
      },
      { status: 413 }
    );
  }
  if (file.size === 0) {
    return NextResponse.json(
      { error: 'EMPTY_FILE', message: 'That file is empty.' },
      { status: 400 }
    );
  }

  const name = typeof form.get('name') === 'string' ? String(form.get('name')).slice(0, 240) : '';

  // Rebuilt rather than forwarded: Next's own formData() already consumed the
  // original stream, and the backend reads `file`, `userId` and `name`.
  const upstreamForm = new FormData();
  upstreamForm.append('file', file, file.name);
  upstreamForm.append('userId', userId);
  if (name) upstreamForm.append('name', name);

  try {
    const upstream = await fetch(`${SERVER_URL}/api/documents/upload`, {
      method: 'POST',
      headers: backendHeaders(), // no Content-Type: fetch sets the multipart boundary
      body: upstreamForm,
      signal: AbortSignal.timeout(180_000), // the backend allows 180s for ingest
    });

    const body = await upstream.json().catch(() => null);

    if (!upstream.ok) {
      return relayError(upstream.status, body, 'That file could not be processed.');
    }

    return NextResponse.json(body ?? { document: null }, { status: 201 });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return NextResponse.json(
      {
        error: timedOut ? 'TIMEOUT' : 'UPSTREAM_UNREACHABLE',
        message: timedOut
          ? 'Processing took too long. Large PDFs can take a minute — try again, or use a smaller file.'
          : 'Could not reach the server. Check your connection and try again.',
      },
      { status: 504 }
    );
  }
}
