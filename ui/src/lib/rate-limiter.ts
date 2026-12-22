/**
 * In-memory rate limiter for Next.js API routes.
 * Uses a sliding window algorithm per IP address.
 * Resets automatically — no external dependency needed.
 */

interface RateLimitEntry {
  count: number;
  windowStart: number;
}

// Global store — persists across requests in the same Node.js process
const store = new Map<string, RateLimitEntry>();

// Clean up stale entries every 5 minutes to prevent memory leaks
if (typeof setInterval !== 'undefined') {
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of store.entries()) {
      if (now - entry.windowStart > 60_000 * 10) store.delete(key);
    }
  }, 300_000);
}

export interface RateLimitConfig {
  /** Max requests allowed in the window */
  limit: number;
  /** Window duration in milliseconds */
  windowMs: number;
  /** Key prefix to namespace different limiters */
  prefix?: string;
}

export interface RateLimitResult {
  success: boolean;
  remaining: number;
  resetAt: number; // epoch ms
  retryAfterMs: number;
}

/**
 * Check and record a rate limit hit for a given identifier (usually IP).
 */
export function checkRateLimit(
  identifier: string,
  config: RateLimitConfig
): RateLimitResult {
  const key = `${config.prefix ?? 'rl'}:${identifier}`;
  const now = Date.now();
  const entry = store.get(key);

  if (!entry || now - entry.windowStart >= config.windowMs) {
    // New window
    store.set(key, { count: 1, windowStart: now });
    return {
      success: true,
      remaining: config.limit - 1,
      resetAt: now + config.windowMs,
      retryAfterMs: 0,
    };
  }

  if (entry.count >= config.limit) {
    const resetAt = entry.windowStart + config.windowMs;
    return {
      success: false,
      remaining: 0,
      resetAt,
      retryAfterMs: resetAt - now,
    };
  }

  entry.count += 1;
  return {
    success: true,
    remaining: config.limit - entry.count,
    resetAt: entry.windowStart + config.windowMs,
    retryAfterMs: 0,
  };
}

/**
 * Extract the real client IP from a Next.js request.
 * Handles Vercel, Cloudflare, and direct connections.
 */
/**
 * The client's IP, from the one header the platform actually sets.
 *
 * ── Why this is not a one-liner ──────────────────────────────────────────────
 *
 * It used to be: `cf-connecting-ip` → `x-real-ip` → first entry of
 * `x-forwarded-for`. All three are readable from a normal request, and on Vercel
 * only the last two are written by the platform — `cf-connecting-ip` is a
 * Cloudflare header that nothing on Vercel validates, so a client could send
 * `cf-connecting-ip: <random>` on every request and get a fresh rate-limit
 * bucket each time. That is a full bypass of a limit that protects paid model
 * calls, not a cosmetic bug.
 *
 * The rule now: trust only headers the edge is known to overwrite, prefer the
 * most specific one, and take the *last* `x-forwarded-for` hop — the one appended
 * by the proxy in front of us — rather than the first, which is whatever the
 * client typed.
 *
 * If this is ever fronted by Cloudflare, set `TRUST_CF_HEADERS=1`; then (and only
 * then) `cf-connecting-ip` wins, because Cloudflare does overwrite it.
 */
export function getClientIp(request: Request): string {
  const headers = request instanceof Request ? request.headers : (request as any).headers;
  const read = (name: string): string | undefined => headers.get?.(name)?.split(',')[0]?.trim() || undefined;

  const trustedCloudflare = process.env.TRUST_CF_HEADERS === '1';
  if (trustedCloudflare) {
    const cf = read('cf-connecting-ip');
    if (cf) return cf;
  }

  // Vercel writes this one; it is not settable by the browser.
  const vercel = read('x-vercel-forwarded-for');
  if (vercel) return vercel;

  const real = read('x-real-ip');
  if (real) return real;

  /*
   * The last hop, not the first: a client can prepend anything to this list, but
   * the proxy in front of us appends the address it actually saw.
   */
  const forwarded = headers.get?.('x-forwarded-for') as string | null | undefined;
  if (forwarded) {
    const hops = forwarded.split(',').map(hop => hop.trim()).filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }

  return 'unknown';
}

// Pre-configured limiters for common use cases
export const LIMITS = {
  /** Chat API — 30 requests per minute per IP */
  chat: { limit: 30, windowMs: 60_000, prefix: 'chat' } satisfies RateLimitConfig,
  /** Image generation — 5 per minute (expensive) */
  imageGen: { limit: 5, windowMs: 60_000, prefix: 'img' } satisfies RateLimitConfig,
  /** Community posts — 5 posts per 10 minutes */
  communityPost: { limit: 5, windowMs: 600_000, prefix: 'cpost' } satisfies RateLimitConfig,
  /** Community reports — 10 per hour */
  communityReport: { limit: 10, windowMs: 3_600_000, prefix: 'crep' } satisfies RateLimitConfig,
  /** TTS — 20 per minute */
  tts: { limit: 20, windowMs: 60_000, prefix: 'tts' } satisfies RateLimitConfig,
  /** Transcription — 10 per minute */
  transcribe: { limit: 10, windowMs: 60_000, prefix: 'stt' } satisfies RateLimitConfig,
  /** Web search — 20 per minute */
  webSearch: { limit: 20, windowMs: 60_000, prefix: 'ws' } satisfies RateLimitConfig,
  /** Video search — 10 per minute (each one fetches YouTube) */
  videoSearch: { limit: 10, windowMs: 60_000, prefix: 'vid' } satisfies RateLimitConfig,
  /** General API — 60 per minute */
  general: { limit: 60, windowMs: 60_000, prefix: 'api' } satisfies RateLimitConfig,
} as const;
