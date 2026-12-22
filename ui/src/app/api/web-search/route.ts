/**
 * Web Search API — calls enhancedSearch directly (no external proxy needed).
 *
 * ── What changed ────────────────────────────────────────────────────────────
 *
 * It used to answer any origin with `Access-Control-Allow-Origin: *`, no token
 * and no limit, while calling a paid model on the deployment's key. That is a
 * public API to spend someone else's money, and the wildcard meant any page on
 * the internet could use it through a visitor's browser.
 *
 * Now: same-origin only (no CORS headers are sent at all), and a verified user
 * is required. It is a feature of the signed-in product, not an open endpoint.
 */

import { NextRequest, NextResponse } from 'next/server';
import { enhancedSearch } from '@/ai/flows/enhanced-search';
import { requireUser } from '@/lib/api-auth';

/*
 * No `Access-Control-Allow-Origin`. Requests from another origin are refused by
 * the browser because no CORS header says otherwise — which is the correct
 * default for an endpoint that spends money on behalf of the deployment.
 */
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

const TIMEOUT_MS = 25000;

export async function OPTIONS() {
  // Preflight is answered for same-origin tooling only; no origin is allowed.
  return new NextResponse(null, { status: 204, headers: NO_STORE });
}

async function runSearch(query: string, preferredModel?: string) {
  return Promise.race([
    enhancedSearch({ query: query.trim().slice(0, 500), preferredModel }),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('Search timed out')), TIMEOUT_MS)
    ),
  ]);
}

export async function POST(request: NextRequest) {
  const user = await requireUser(request);
  if (user instanceof NextResponse) return user;

  const startTime = Date.now();

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'INVALID_JSON', message: 'Request body must be valid JSON' },
      { status: 400, headers: NO_STORE }
    );
  }

  const { query, preferredModel } = body;

  if (!query || typeof query !== 'string' || !query.trim()) {
    return NextResponse.json(
      { error: 'MISSING_QUERY', message: 'query is required and must be a non-empty string' },
      { status: 400, headers: NO_STORE }
    );
  }

  try {
    const result = await runSearch(
      query as string,
      typeof preferredModel === 'string' ? preferredModel : undefined
    );
    return NextResponse.json(
      { ...result, responseTimeMs: Date.now() - startTime },
      { headers: NO_STORE }
    );
  } catch (error) {
    console.error('[/api/web-search POST]', error);
    const message = error instanceof Error ? error.message : 'Web search failed';
    return NextResponse.json(
      { error: 'SEARCH_FAILED', message, responseTimeMs: Date.now() - startTime },
      { status: message.includes('timed out') ? 504 : 500, headers: NO_STORE }
    );
  }
}

export async function GET(request: NextRequest) {
  const startTime = Date.now();
  const query = request.nextUrl.searchParams.get('q') ?? request.nextUrl.searchParams.get('query') ?? '';

  if (!query.trim()) {
    return NextResponse.json(
      { error: 'MISSING_QUERY', message: 'Provide a search query via ?q=your+query' },
      { status: 400, headers: NO_STORE }
    );
  }

  try {
    const result = await runSearch(query);
    return NextResponse.json(
      { ...result, responseTimeMs: Date.now() - startTime },
      { headers: NO_STORE }
    );
  } catch (error) {
    console.error('[/api/web-search GET]', error);
    const message = error instanceof Error ? error.message : 'Web search failed';
    return NextResponse.json(
      { error: 'SEARCH_FAILED', message, responseTimeMs: Date.now() - startTime },
      { status: message.includes('timed out') ? 504 : 500, headers: NO_STORE }
    );
  }
}
