/**
 * /api/documents/[...path] — document RAG proxy
 *
 * Forwards GET / POST (multipart) / DELETE requests to the backend
 * /api/documents endpoint, injecting the SOHAM_API_KEY server-side so
 * it is never exposed to the browser.
 *
 * Routes forwarded:
 *   GET    /api/documents?userId=      → list
 *   POST   /api/documents/upload       → upload (multipart)
 *   GET    /api/documents/:id?userId=  → single doc
 *   DELETE /api/documents/:id?userId=  → delete
 */

import { NextRequest, NextResponse } from 'next/server';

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

const SOHAM_API_KEY = process.env.SOHAM_API_KEY ?? '';

export const dynamic = 'force-dynamic';

function buildUpstreamUrl(path: string[], searchParams: URLSearchParams): string {
  const joined = path.join('/');
  const qs = searchParams.toString();
  return `${SERVER_URL}/api/documents/${joined}${qs ? `?${qs}` : ''}`;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  // Next 15 hands route params as a promise; awaiting is the contract now.
  const { path } = await params;
  const url = buildUpstreamUrl(path ?? [], request.nextUrl.searchParams);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: withUserToken(request, { Authorization: `Bearer ${SOHAM_API_KEY}` }),
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { error: 'Backend unreachable', detail: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  // Next 15 hands route params as a promise; awaiting is the contract now.
  const { path } = await params;
  const url = buildUpstreamUrl(path ?? [], request.nextUrl.searchParams);
  try {
    // For multipart/form-data (upload), stream the body through as-is.
    const contentType = request.headers.get('content-type') ?? '';
    const body = await request.arrayBuffer();

    const headers: Record<string, string> = {
      Authorization: `Bearer ${SOHAM_API_KEY}`,
    };
    // Only forward Content-Type for multipart so the boundary is preserved.
    // For JSON the backend infers it; don't send an empty string.
    if (contentType) headers['Content-Type'] = contentType;

    const res = await fetch(url, {
      method: 'POST',
      headers: withUserToken(request, headers),
      body,
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { error: 'Backend unreachable', detail: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  // Next 15 hands route params as a promise; awaiting is the contract now.
  const { path } = await params;
  const url = buildUpstreamUrl(path ?? [], request.nextUrl.searchParams);
  try {
    const res = await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${SOHAM_API_KEY}` },
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { error: 'Backend unreachable', detail: err instanceof Error ? err.message : String(err) },
      { status: 502 },
    );
  }
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: withUserToken(undefined, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    }),
  });
}
