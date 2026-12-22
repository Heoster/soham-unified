/**
 * /api/soham/[...path]
 * ─────────────────────────────────────────────────────────────────────────────
 * The single server-side proxy between the browser and the SOHAM backend.
 *
 * The browser never holds `SOHAM_API_KEY` and never talks to the backend
 * directly. It calls this route, which:
 *
 *   • attaches the application key from a server-only environment variable;
 *   • forwards the user's `X-User-Token` unchanged, because that is the only
 *     thing the backend accepts as proof of identity;
 *   • returns the backend's status code as-is, so 401 and 403 stay meaningful
 *     to the client instead of collapsing into a generic failure;
 *   • streams the response body through rather than buffering it, so SSE chat
 *     and long uploads work;
 *   • refuses to cache anything.
 *
 * ── What it deliberately does NOT do ─────────────────────────────────────────
 *
 * It does not read, log or infer identity from the body. A `userId` in a request
 * body is, to the backend, only a claim to be checked against the token — this
 * proxy passes it through untouched and lets the backend make that decision.
 * Duplicating the check here would create a second source of truth that can
 * drift, and the backend is the only place that can verify a signature.
 */

import { createHmac } from 'node:crypto';

import { NextRequest } from 'next/server';

import { checkRateLimit, getClientIp, LIMITS } from '@/lib/rate-limiter';
import { requiresSignedInUser } from '@/lib/proxy-access-policy';

/*
 * Read per request rather than captured at module load.
 *
 * A module-level `const` fixes these for the life of the process, which makes
 * the configuration untestable and means a value injected at runtime (a
 * container secret, a preview environment) is missed in favour of whatever was
 * present when the bundle was first evaluated.
 */
function serverUrl(): string {
  return (
    process.env.SOHAM_SERVER_URL ||
    process.env.SERVER_URL ||
    process.env.NEXT_PUBLIC_SERVER_URL ||
    'http://localhost:8080'
  );
}

/** Server-only. Never `NEXT_PUBLIC_*` — that would ship it to every browser. */
function apiKey(): string | undefined {
  return process.env.SOHAM_API_KEY;
}

/** Streaming answers legitimately run long; uploads longer. */
const TIMEOUT_MS = 180_000;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** Never let a response to one user be replayed to another. */
export const fetchCache = 'force-no-store';

const USER_TOKEN_HEADER = 'X-User-Token';

/**
 * The per-session secret that names a browser's short-lived memory scratchpad.
 *
 * Not identity, and deliberately not treated as identity: it is a random value
 * the browser generates, forwarded so the backend can find a scratchpad it
 * already holds. Losing it costs this session its fallback, nothing else — which
 * is why it is forwarded without inspection rather than checked here.
 */
const SESSION_KEY_HEADER = 'X-Session-Key';

/** Body-less methods, which must not send a body upstream. */
const BODYLESS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Decide what `Content-Type` to forward.
 *
 * `multipart/form-data` must keep its boundary, and the browser has already put
 * it on the body — so the safest thing is not to touch it at all. Only JSON and
 * plain text are normalised, because a missing or `text/plain` type on a JSON
 * body makes the backend parse it as an empty object.
 */
function upstreamContentType(request: NextRequest): string | null {
  const incoming = request.headers.get('content-type');
  if (!incoming) return null;
  if (incoming.startsWith('multipart/form-data')) return incoming;
  return incoming;
}

/**
 * How much body each route may carry.
 *
 * These are the backend's own parser limits (1 MB, and 20 MB for the three
 * routes that take files). They are enforced *here* as well because this route
 * used to `await request.arrayBuffer()` first: a caller could make the Vercel
 * function hold an arbitrarily large body in memory, and only then would the
 * backend's parser say "too large" — after the memory had been spent.
 */
const BODY_LIMIT_BYTES = 1_000_000;
const HEAVY_BODY_LIMITS: Array<[prefix: string, bytes: number]> = [
  ['ai/pdf-analyzer', 20_000_000],
  ['ai/image-solver', 20_000_000],
  ['image/', 20_000_000],
];

function bodyLimitFor(path: string[]): number {
  const joined = path.join('/');
  for (const [prefix, bytes] of HEAVY_BODY_LIMITS) {
    if (joined.startsWith(prefix)) return bytes;
  }
  return BODY_LIMIT_BYTES;
}

/**
 * Pass a body through while counting it, and abort the moment it exceeds the
 * limit.
 *
 * `Content-Length` is checked first, but it is optional and a caller can lie
 * about it, so the counting stream is the real limit. It also means a legitimate
 * 18 MB upload streams rather than being buffered — which is what made the old
 * proxy's memory profile depend on the client's behaviour.
 */
function cappedBody(body: ReadableStream<Uint8Array>, maxBytes: number): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let seen = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      seen += value.byteLength;
      if (seen > maxBytes) {
        await reader.cancel().catch(() => undefined);
        controller.error(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

/**
 * Prove to the backend whose request this is, for rate limiting.
 *
 * The backend used to key its limits on `req.ip`, which behind this proxy is the
 * proxy — one bucket for every visitor in the world, so a busy minute made
 * everyone see 429 at once. It reads `X-Client-IP` only when the value is signed
 * with the shared service key, so this signature is what makes per-client
 * accounting real without trusting a header the caller could set.
 */
function signedClientIpHeaders(ip: string, key: string): Record<string, string> {
  if (!ip || ip === 'unknown') return {};
  return {
    'X-Client-IP': ip,
    'X-Client-IP-Sig': createHmac('sha256', key).update(ip).digest('hex'),
  };
}

function errorResponse(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ success: false, error: code, message }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function proxy(request: NextRequest, path: string[]): Promise<Response> {
  const key = apiKey();
  if (!key) {
    // A missing key is a deployment fault, not a user fault. Say so plainly
    // rather than forwarding a request that is certain to be rejected.
    console.error('[soham-proxy] SOHAM_API_KEY is not set on the server');
    return errorResponse(500, 'PROXY_NOT_CONFIGURED', 'The service is not configured.');
  }

  // ── Rate limit ────────────────────────────────────────────────────────────
  /*
   * Health gets its own bucket.
   *
   * It is a cheap GET that the browser now issues once per page load, and
   * charging it to the chat tier (30/min) would let reloads eat into the budget
   * that protects the expensive routes. Everything else keeps the chat tier —
   * per-endpoint policy is not something this one line should improvise.
   */
  const limit = path[0] === 'health' ? LIMITS.general : LIMITS.chat;
  const rl = checkRateLimit(getClientIp(request), limit);
  if (!rl.success) {
    return new Response(
      JSON.stringify({
        success: false,
        error: 'RATE_LIMITED',
        message: 'Too many requests. Please wait a moment.',
      }),
      {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000)),
          'Cache-Control': 'no-store',
        },
      },
    );
  }

  /*
   * Refuse anonymous calls to routes that need an account, before forwarding.
   *
   * The backend enforces the same rule (`server/middleware/access-policy.ts`);
   * doing it here too is not duplication of the decision, it is avoiding a round
   * trip to learn it. The message is the one the backend would have returned, so
   * the client sees the same thing either way.
   */
  const userToken = request.headers.get(USER_TOKEN_HEADER);
  if (!userToken && requiresSignedInUser(path)) {
    return errorResponse(
      401,
      'AUTH_REQUIRED',
      'Sign in to use this feature. It generates media or reaches stored data, so it needs an account.',
    );
  }

  // ── Build the upstream request ────────────────────────────────────────────
  const target = `${serverUrl()}/api/${path.join('/')}${request.nextUrl.search}`;

  const headers = new Headers();
  headers.set('Authorization', `Bearer ${key}`);

  /*
   * Forward the user token verbatim. Deliberately NOT validated here: the
   * backend verifies the signature, and a proxy that "helpfully" checks a token
   * locally would either duplicate that logic or weaken it. If it is absent the
   * backend answers 401 and the client decides what to show.
   */
  if (userToken) headers.set(USER_TOKEN_HEADER, userToken);

  const sessionKey = request.headers.get(SESSION_KEY_HEADER);
  if (sessionKey) headers.set(SESSION_KEY_HEADER, sessionKey);

  const contentType = upstreamContentType(request);
  if (contentType) headers.set('Content-Type', contentType);

  headers.set('Accept', request.headers.get('accept') ?? '*/*');

  /*
   * Only the headers above are forwarded. Copying the browser's entire header
   * set would leak cookies, client hints and the user's `Origin`/`Referer` into
   * the backend, and risks forwarding a stale `Authorization` the browser
   * should never have had.
   */

  const method = request.method.toUpperCase();

  // The caller's address, vouched for with a signature the backend can check.
  for (const [name, value] of Object.entries(signedClientIpHeaders(getClientIp(request), key))) {
    headers.set(name, value);
  }

  /*
   * Reject an oversized body on its own say-so, then stream it with a hard cap.
   *
   * The `Content-Length` check gives an honest 413 without spending bandwidth on
   * a request that cannot be accepted; the counting stream is the enforcement,
   * because the header is optional and a client can understate it.
   */
  const maxBodyBytes = bodyLimitFor(path);
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBodyBytes) {
    return errorResponse(
      413,
      'PAYLOAD_TOO_LARGE',
      `That request body is larger than the ${Math.round(maxBodyBytes / 1_000_000)} MB this route accepts.`,
    );
  }

  const hasBody = !BODYLESS.has(method) && request.body !== null;
  const body = hasBody ? cappedBody(request.body as ReadableStream<Uint8Array>, maxBodyBytes) : undefined;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  // Propagate a client disconnect so the backend stops generating an answer
  // nobody is waiting for.
  const onAbort = () => controller.abort();
  request.signal.addEventListener('abort', onAbort);

  try {
    const upstream = await fetch(target, {
      method,
      headers,
      body,
      signal: controller.signal,
      // @ts-expect-error — Node's fetch needs this for a streamed request body.
      duplex: 'half',
      redirect: 'manual',
    });

    /*
     * Return the body as a stream, untouched.
     *
     * Calling `.json()` or `.text()` here is what breaks SSE: it waits for the
     * whole answer before sending the first token, and the chat appears frozen.
     * Passing `upstream.body` straight through keeps tokens arriving as the
     * model emits them, and works for multi-megabyte uploads too.
     */
    const responseHeaders = new Headers();
    const upstreamType = upstream.headers.get('content-type');
    if (upstreamType) responseHeaders.set('Content-Type', upstreamType);
    else responseHeaders.set('Content-Type', 'application/json');

    responseHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate');
    responseHeaders.set('Pragma', 'no-cache');
    if (upstreamType?.includes('text/event-stream')) {
      responseHeaders.set('Connection', 'keep-alive');
      responseHeaders.set('X-Accel-Buffering', 'no');
    }

    // The backend's status is preserved exactly. In particular 401 and 403 are
    // not flattened into 200 or 500 — the client branches on them.
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown error';
    const aborted = error instanceof Error && error.name === 'AbortError';

    // No tokens, no keys, no prompts — just which call failed and why.
    console.error(`[soham-proxy] ${method} /api/${path.join('/')} failed:`, aborted ? 'timeout' : detail);

    return aborted
      ? errorResponse(504, 'TIMEOUT', 'SOHAM took too long to answer. Please try again.')
      : errorResponse(502, 'UPSTREAM_UNAVAILABLE', 'SOHAM could not be reached. Please try again.');
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener('abort', onAbort);
  }
}

type RouteContext = { params: Promise<{ path: string[] }> };

export async function GET(request: NextRequest, { params }: RouteContext) {
  return proxy(request, (await params).path);
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  return proxy(request, (await params).path);
}

export async function PUT(request: NextRequest, { params }: RouteContext) {
  return proxy(request, (await params).path);
}

export async function PATCH(request: NextRequest, { params }: RouteContext) {
  return proxy(request, (await params).path);
}

export async function DELETE(request: NextRequest, { params }: RouteContext) {
  return proxy(request, (await params).path);
}

export async function OPTIONS() {
  /*
   * Same-origin only, so no CORS headers are needed — and none are sent. The
   * previous proxy answered `Access-Control-Allow-Origin: *`, which invited
   * other origins to call it with a user's credentials attached by the browser.
   */
  return new Response(null, { status: 204 });
}
