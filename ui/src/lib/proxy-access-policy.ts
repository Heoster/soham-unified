/**
 * Which proxied routes need a signed-in user, decided at the edge.
 *
 * This mirrors `server/middleware/access-policy.ts`. The backend is the
 * authority — it verifies the token and owns the counters — but a request that
 * is certain to be refused should not be forwarded: it costs a hop, a wake-up on
 * a free-tier instance, and a log line that says the same thing this layer could
 * have said sooner.
 *
 * The two lists are held identical by `rate-limit-parity.test.ts`, so a route
 * added to one side cannot silently pass the other.
 */

/** Media generation, file processing, stored data. Refused without an account. */
export const IDENTITY_REQUIRED_IN_PROXY = [
  '/image',
  '/voice',
  '/documents',
  '/memory',
  '/agent',
  '/ai/pdf-analyzer',
  '/ai/image-solver',
  '/research',
] as const;

/** Routes that cost a model call, and are counted against the caller. */
export const METERED_IN_PROXY = ['/chat', '/ai', '/device/memory', '/voice', '/image', '/research'] as const;

function matchesAny(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some(
    prefix => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`) || path.startsWith(prefix),
  );
}

/**
 * Should this path be refused because the caller is not signed in?
 *
 * `path` is the segment list from the catch-all route, e.g. `['image','generate']`.
 */
export function requiresSignedInUser(path: readonly string[]): boolean {
  const joined = `/${path.join('/')}`;
  return matchesAny(joined, IDENTITY_REQUIRED_IN_PROXY);
}

export function isMetered(path: readonly string[]): boolean {
  const joined = `/${path.join('/')}`;
  return matchesAny(joined, METERED_IN_PROXY);
}
