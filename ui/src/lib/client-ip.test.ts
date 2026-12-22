/**
 * Rate limiting is only as good as the identity it counts.
 *
 * This exists because `getClientIp` used to trust `cf-connecting-ip` — a header
 * nothing on Vercel validates. Sending a fresh value per request gave every
 * request a fresh bucket, so the limit that protects paid model calls could be
 * bypassed with one header. The same mistake in reverse (taking the *first*
 * `x-forwarded-for` entry) trusts whatever the client prepends.
 *
 * These are the cases that keep both directions honest.
 */

import { describe, expect, it } from 'vitest';

import { checkRateLimit, getClientIp, LIMITS } from './rate-limiter';

function request(headers: Record<string, string>): Request {
  return new Request('https://soham-ai.vercel.app/api/soham/chat/stream', { headers });
}

describe('getClientIp', () => {
  it('ignores a client-supplied cf-connecting-ip', () => {
    /*
     * The bypass: rotate this header, get a new bucket every time. Vercel does
     * not write it, so anything here came from the caller.
     */
    const headers = { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '198.51.100.7' };
    expect(getClientIp(request(headers))).toBe('198.51.100.7');
  });

  it('trusts cf-connecting-ip only when asked to', () => {
    const previous = process.env.TRUST_CF_HEADERS;
    process.env.TRUST_CF_HEADERS = '1';
    try {
      expect(getClientIp(request({ 'cf-connecting-ip': '203.0.113.9' }))).toBe('203.0.113.9');
    } finally {
      if (previous === undefined) delete process.env.TRUST_CF_HEADERS;
      else process.env.TRUST_CF_HEADERS = previous;
    }
  });

  it('prefers the header the platform writes', () => {
    const headers = {
      'x-vercel-forwarded-for': '198.51.100.10',
      'x-real-ip': '198.51.100.11',
      'x-forwarded-for': '198.51.100.12',
    };
    expect(getClientIp(request(headers))).toBe('198.51.100.10');
  });

  it('takes the last forwarded hop, not the first', () => {
    // A client can prepend hops; the proxy appends the real one.
    expect(getClientIp(request({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8, 198.51.100.20' }))).toBe(
      '198.51.100.20',
    );
  });

  it('never returns an empty string', () => {
    expect(getClientIp(request({}))).toBe('unknown');
    expect(getClientIp(request({ 'x-forwarded-for': '  ,  ' }))).toBe('unknown');
  });
});

describe('checkRateLimit', () => {
  it('counts one bucket per client', () => {
    const limit = { limit: 2, windowMs: 60_000, prefix: 'test-ip' };
    expect(checkRateLimit('198.51.100.30', limit).success).toBe(true);
    expect(checkRateLimit('198.51.100.30', limit).success).toBe(true);
    const third = checkRateLimit('198.51.100.30', limit);
    expect(third.success).toBe(false);
    expect(third.retryAfterMs).toBeGreaterThan(0);
    // A different client has its own bucket.
    expect(checkRateLimit('198.51.100.31', limit).success).toBe(true);
  });

  it('keeps the chat tier below the general one', () => {
    // The expensive routes are the ones worth abusing.
    expect(LIMITS.chat.limit).toBeLessThan(LIMITS.general.limit);
  });
});
