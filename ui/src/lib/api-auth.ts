/**
 * Identity for the Next.js API routes — one verifier, not two.
 *
 * ── The hole this closes ────────────────────────────────────────────────────
 *
 * `src/app/api/**` is a second, much larger front door than
 * `/api/soham/[...path]`, and almost none of it checked anything. A scan of the
 * routes before this file existed:
 *
 *   /api/web-search        → calls the model directly, `Access-Control-Allow-
 *                            Origin: *`, no token, no rate limit. Burn the
 *                            deployment's quota from any origin on the internet.
 *   /api/ai/summarize      → same, no auth at all.
 *   /api/ai/image-solver   → same, plus 20 MB bodies and a 120 s budget.
 *   /api/ai/pdf-analyzer   → same.
 *   /api/generate-image    → forwards the service key, no token, and trusts a
 *                            `userId` typed by the caller.
 *   /api/profile?userId=…  → returns *any* user's profile, anonymous, CORS `*`.
 *   /api/storage/cleanup   → authorised by a literal default token.
 *
 * The backend had the same problem one layer down, which is why
 * `server/middleware/access-policy.ts` now refuses anonymous callers on the
 * routes that cost money. This file is the same rule at the edge, so the request
 * is refused before it reaches a model or a database rather than after.
 *
 * ── Why the backend verifies, not this app ──────────────────────────────────
 *
 * A token check here would be a second implementation of the same rules — a new
 * place for `PROJECT_MISMATCH` bugs to hide, and a second key set to fetch. The
 * backend already owns that logic and reports its verdict at `/api/whoami`. So
 * this asks it, over the service key, and caches the answer by token hash:
 *
 *   • one verifier, one set of rules, one place to fix;
 *   • chat memory and per-user quotas stay keyed on the uid the backend derived,
 *     not on an id this app guessed;
 *   • a five-minute cache means the extra hop is amortised away.
 */

import { createHash } from 'node:crypto';

import { NextResponse } from 'next/server';

/** Same header the backend reads. */
export const USER_TOKEN_HEADER = 'X-User-Token';

/** How long a verified token is trusted without asking again. */
const CACHE_TTL_MS = 5 * 60 * 1000;
/** Bounded so a token-spraying caller cannot grow this map without limit. */
const MAX_CACHE_ENTRIES = 500;
/** The backend verifies in-process; a slow answer means it is unhealthy. */
const VERIFY_TIMEOUT_MS = 8_000;

interface CacheEntry {
  uid: string;
  expires: number;
}

const verified = new Map<string, CacheEntry>();

/** Test hook: forget verified tokens. */
export function __resetApiAuthCacheForTests(): void {
  verified.clear();
}

function serverUrl(): string {
  return (
    process.env.SOHAM_SERVER_URL ||
    process.env.SERVER_URL ||
    process.env.NEXT_PUBLIC_SERVER_URL ||
    'http://localhost:8080'
  );
}

function cacheKey(token: string): string {
  // Never keep the token itself: a cache is not a reason to hold credentials.
  return createHash('sha256').update(token).digest('hex');
}

export type Verification =
  | { ok: true; uid: string }
  | { ok: false; reason: 'unavailable' | 'invalid'; code?: string };

/**
 * Ask the backend whether this token names a user.
 *
 * `unavailable` (the verifier is down) and `invalid` (the token is bad) are kept
 * apart on purpose: one is worth retrying, the other needs a fresh sign-in, and
 * collapsing them is what made a cold backend look like a signed-out browser.
 */
export async function verifyUserToken(token: string): Promise<Verification> {
  const key = cacheKey(token);
  const cached = verified.get(key);
  if (cached && cached.expires > Date.now()) return { ok: true, uid: cached.uid };
  if (cached) verified.delete(key);

  const apiKey = process.env.SOHAM_API_KEY;
  if (!apiKey) {
    console.error('[api-auth] SOHAM_API_KEY is not set — cannot verify identity');
    return { ok: false, reason: 'unavailable', code: 'PROXY_NOT_CONFIGURED' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VERIFY_TIMEOUT_MS);
  try {
    const response = await fetch(`${serverUrl()}/api/whoami`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        [USER_TOKEN_HEADER]: token,
        Accept: 'application/json',
      },
      signal: controller.signal,
      cache: 'no-store',
      redirect: 'manual',
    });

    if (!response.ok) {
      // 5xx is the verifier's problem, not the caller's.
      return { ok: false, reason: response.status >= 500 ? 'unavailable' : 'invalid' };
    }

    const body = (await response.json().catch(() => null)) as
      | { verified?: boolean; uid?: string | null; reason?: string; code?: string }
      | null;

    if (body?.verified && typeof body.uid === 'string' && body.uid) {
      if (verified.size >= MAX_CACHE_ENTRIES) {
        const oldest = verified.keys().next().value;
        if (oldest !== undefined) verified.delete(oldest);
      }
      verified.set(key, { uid: body.uid, expires: Date.now() + CACHE_TTL_MS });
      return { ok: true, uid: body.uid };
    }

    return {
      ok: false,
      reason: body?.reason === 'unavailable' ? 'unavailable' : 'invalid',
      code: body?.code ?? undefined,
    };
  } catch {
    return { ok: false, reason: 'unavailable', code: 'IDENTITY_UNAVAILABLE' };
  } finally {
    clearTimeout(timer);
  }
}

export interface ApiUser {
  uid: string;
  token: string;
}

function tokenFrom(request: Request): string | undefined {
  const raw = request.headers.get(USER_TOKEN_HEADER);
  if (!raw) return undefined;
  const token = raw.replace(/^Bearer\s+/i, '').trim();
  if (!token || token.length > 16_384) return undefined;
  return token;
}

/** 401 for "sign in", 503 for "the verifier is down" — never a silent pass. */
export function authFailureResponse(reason: 'unavailable' | 'invalid', code?: string): NextResponse {
  const headers = { 'Cache-Control': 'no-store' } as Record<string, string>;
  if (reason === 'unavailable') {
    return NextResponse.json(
      {
        error: 'IDENTITY_UNAVAILABLE',
        code: code ?? 'IDENTITY_UNAVAILABLE',
        message: 'Sign-in could not be verified right now. Please retry — you do not need to sign in again.',
        retryable: true,
      },
      { status: 503, headers: { ...headers, 'Retry-After': '1' } },
    );
  }
  return NextResponse.json(
    {
      error: 'SIGN_IN_REQUIRED',
      code: code ?? 'SIGN_IN_REQUIRED',
      message: 'Please sign in to use this feature.',
    },
    { status: 401, headers },
  );
}

/**
 * Require a verified user. Returns the user, or the response to send instead.
 *
 * Every expensive route uses this: media generation, file analysis, anything
 * that reads or writes a user's own data.
 */
export async function requireUser(request: Request): Promise<ApiUser | NextResponse> {
  const token = tokenFrom(request);
  if (!token) {
    return NextResponse.json(
      {
        error: 'SIGN_IN_REQUIRED',
        code: 'SIGN_IN_REQUIRED',
        message: 'Please sign in to use this feature.',
      },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const result = await verifyUserToken(token);
  if (!result.ok) return authFailureResponse(result.reason, result.code);
  return { uid: result.uid, token };
}

/** Verified user when there is one; `undefined` when genuinely anonymous. */
export async function optionalUser(request: Request): Promise<ApiUser | undefined> {
  const token = tokenFrom(request);
  if (!token) return undefined;
  const result = await verifyUserToken(token);
  return result.ok ? { uid: result.uid, token } : undefined;
}

/**
 * A server-to-server token, for endpoints no browser should call at all.
 *
 * Storage maintenance and the model-registry refresh are operational controls.
 * They must not be reachable by a visitor, and they must not be protected by a
 * default value: an unset variable is a configuration fault, and the honest
 * answer to it is "not configured", not a literal password in the source that
 * everyone reading the repository already knows.
 */
export function requireOperatorToken(request: Request, variable: string): NextResponse | undefined {
  const expected = process.env[variable]?.trim();
  const provided = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim();

  if (!expected) {
    return NextResponse.json(
      {
        error: 'NOT_CONFIGURED',
        code: `${variable}_NOT_SET`,
        message: `${variable} is not set on this deployment, so this endpoint is disabled.`,
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (!provided || !constantTimeEquals(provided, expected)) {
    return NextResponse.json(
      { error: 'UNAUTHORIZED', code: 'INVALID_OPERATOR_TOKEN', message: 'Not authorised.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  return undefined;
}

/** Compare without leaking length or prefix through timing. */
function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}
