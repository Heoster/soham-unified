/**
 * Who may call what, and how much of it they may have.
 *
 * ── The hole this closes ────────────────────────────────────────────────────
 *
 * Every `/api` route answered to one shared bearer: the service key. The Next
 * proxy adds that key for *any* caller and never required a user token, so an
 * anonymous visitor — or a script, or a scraper — could generate images, drive
 * text-to-speech, push 20 MB PDFs through the model and write server-side
 * memory. Per-user quotas did not exist because per-user *identity* was not
 * required.
 *
 * ── The policy ──────────────────────────────────────────────────────────────
 *
 * Three tiers, in this order:
 *
 *   1. **Identity required.** Media generation, file processing, documents,
 *      memory and the private agent surface refuse an unverified caller with
 *      401 `AUTH_REQUIRED`. These are the routes where one request costs real
 *      money or touches stored data.
 *
 *   2. **Anonymous, bounded.** Chat, the AI tool endpoints and device memory
 *      stay open, because a visitor who has not signed in still deserves to try
 *      the product. They share a *daily* allowance per IP (default 60). When it
 *      runs out the answer is 429 `ANONYMOUS_QUOTA_EXHAUSTED`, which says what
 *      happened and what to do — sign in — instead of pretending to be a
 *      network fault.
 *
 *   3. **Signed-in, bounded.** A verified user gets a per-minute allowance keyed
 *      on the uid, not the IP: two people behind one office NAT no longer
 *      collide, and one account cannot hammer the API from many addresses.
 *
 * ── Honest limits of this ───────────────────────────────────────────────────
 *
 * The counters are in-process, like every other limiter here when Upstash is not
 * configured. One instance (the free Render tier) is exact. Several instances
 * multiply the allowance by the instance count. That is a deployment fact, not
 * something this file can fix — but the state is visible in `/api/whoami`, and
 * the Redis path is the same one the rate limiter already uses.
 */

import type { Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';
import { resolveClientIp } from './client-ip';

/*
 * Kept in step with `shared/api-limits.json` by
 * `scripts/test-limit-parity.ts`. The arrays are ordered: the first match wins,
 * so `/ai/pdf-analyzer` is checked before the anonymous `/ai/` allowance.
 */
export const IDENTITY_REQUIRED_PREFIXES: readonly string[] = [
  '/image',
  '/voice',
  '/documents',
  '/memory',
  '/agent',
  '/ai/pdf-analyzer',
  '/ai/image-solver',
  // Deep research spends model and search budget on a durable Render Workflow
  // run, and its report is bound to the account that started it.
  '/research',
];

/** Routes that cost a model call (or an outbound fetch) and are worth metering. */
export const METERED_PREFIXES: readonly string[] = ['/chat', '/ai', '/device/memory', '/voice', '/image', '/research'];

export interface AccessPolicyOptions {
  /** Test hook. */
  now?: () => number;
  /** Tests set this to 0 to disable the daily allowance. */
  anonymousDaily?: number;
  perUserPerMinute?: number;
  /** `ALLOW_ANONYMOUS_PAID=1` keeps the old behaviour for a self-hosted install. */
  allowAnonymousPaid?: boolean;
}

interface Counters {
  anonymous: Map<string, number[]>;
  users: Map<string, number[]>;
}

/** Exported for the parity test against `shared/api-limits.json`. */
export const DEFAULT_ANONYMOUS_DAILY = 60;
export const DEFAULT_PER_USER_PER_MINUTE = 90;

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const MAX_KEYS = 10_000;

const counters: Counters = { anonymous: new Map(), users: new Map() };

/** Test hook: forget every counter. */
export function __resetAccessPolicyForTests(): void {
  counters.anonymous.clear();
  counters.users.clear();
}

function matchesAny(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some(prefix => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`) || path.startsWith(prefix));
}

/** Drop timestamps outside the window; returns the live ones. */
function liveHits(store: Map<string, number[]>, key: string, windowMs: number, now: number): number[] {
  const hits = (store.get(key) ?? []).filter(at => now - at < windowMs);
  store.set(key, hits);
  return hits;
}

function remember(store: Map<string, number[]>, key: string, now: number): void {
  if (store.size > MAX_KEYS) {
    // Oldest insertion first; counters are cheap to recreate.
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  const hits = store.get(key) ?? [];
  hits.push(now);
  store.set(key, hits);
}

function windowResetSeconds(oldestHit: number, now: number, windowMs: number): number {
  return Math.max(1, Math.ceil((windowMs - (now - oldestHit)) / 1000));
}

export function accessPolicyMiddleware(options: AccessPolicyOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const anonymousDaily = options.anonymousDaily ?? Number(process.env.ANONYMOUS_DAILY_CAP ?? DEFAULT_ANONYMOUS_DAILY);
  const perUserPerMinute = options.perUserPerMinute ?? Number(process.env.USER_RATE_PER_MINUTE ?? DEFAULT_PER_USER_PER_MINUTE);
  const allowAnonymousPaid = options.allowAnonymousPaid ?? process.env.ALLOW_ANONYMOUS_PAID === '1';

  return (req: Request, res: Response, next: NextFunction): void => {
    /*
     * The research workflow service is metered by Render, not by request count: it
     * makes dozens of calls per report from one IP, and counting them as a
     * visitor's daily allowance would starve the visitor and describe the spender
     * wrongly. `service-caller.ts` has already restricted it to three routes.
     */
    if (req.serviceCaller) {
      next();
      return;
    }

    const path = req.path;
    const uid = req.verifiedUserId;
    const clientIp = resolveClientIp(req);

    // 1. Identity required.
    if (!allowAnonymousPaid && !uid && matchesAny(path, IDENTITY_REQUIRED_PREFIXES)) {
      logger.warn('Anonymous request to an identity-only route', {
        path: req.originalUrl, requestId: req.requestId,
      });
      res.status(401).json({
        error: 'AUTH_REQUIRED',
        code: 'AUTH_REQUIRED',
        message: 'Sign in to use this feature. It generates media or reaches stored data, so it needs an account.',
        requestId: req.requestId,
      });
      return;
    }

    if (!matchesAny(path, METERED_PREFIXES)) {
      next();
      return;
    }

    const at = now();

    // 2. Anonymous: a daily allowance, per IP.
    if (!uid) {
      const key = `anon:${clientIp}`;
      const hits = liveHits(counters.anonymous, key, DAY_MS, at);
      if (anonymousDaily > 0 && hits.length >= anonymousDaily) {
        const retry = windowResetSeconds(hits[0], at, DAY_MS);
        logger.warn('Anonymous daily allowance exhausted', { path: req.originalUrl, requestId: req.requestId });
        res.setHeader('Retry-After', String(retry));
        res.status(429).json({
          error: 'ANONYMOUS_QUOTA_EXHAUSTED',
          code: 'ANONYMOUS_QUOTA_EXHAUSTED',
          message: `You have used today's free allowance (${anonymousDaily} requests). Sign in for a much higher limit — it resets in ${Math.ceil(retry / 3600)} hour(s).`,
          retryAfterSeconds: retry,
          requestId: req.requestId,
        });
        return;
      }
      remember(counters.anonymous, key, at);
      next();
      return;
    }

    // 3. Signed in: a per-minute allowance, per account.
    const key = `u:${uid}`;
    const hits = liveHits(counters.users, key, MINUTE_MS, at);
    if (perUserPerMinute > 0 && hits.length >= perUserPerMinute) {
      const retry = windowResetSeconds(hits[0], at, MINUTE_MS);
      logger.warn('Per-user rate limit reached', { requestId: req.requestId });
      res.setHeader('Retry-After', String(retry));
      res.status(429).json({
        error: 'USER_RATE_LIMITED',
        code: 'USER_RATE_LIMITED',
        message: `That is ${perUserPerMinute} requests in a minute on this account. Please wait ${retry} second(s).`,
        retryAfterSeconds: retry,
        requestId: req.requestId,
      });
      return;
    }

    remember(counters.users, key, at);
    next();
  };
}
