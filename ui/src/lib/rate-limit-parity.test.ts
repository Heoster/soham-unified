/**
 * The proxy's limits, held to `shared/api-limits.json`.
 *
 * The drift this catches is not hypothetical: chat was 30/min here, 20/min in the
 * backend, and "60" in a doc comment there. Three answers to one question, and
 * the one that mattered — what the deployment actually enforced — depended on
 * which process saw the request first.
 *
 * Its twin is `server/scripts/test-limit-parity.ts`. Both read the same file, so
 * changing a limit on one side alone fails CI instead of shipping.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { LIMITS } from './rate-limiter';

interface SharedLimits {
  proxy: Record<string, number>;
  backend: Record<string, number>;
  identityRequired: string[];
  metered: string[];
}

const shared: SharedLimits = JSON.parse(
  readFileSync(join(process.cwd(), '..', 'shared', 'api-limits.json'), 'utf8'),
);

describe('proxy limits match the shared policy', () => {
  const simple: Array<keyof typeof LIMITS> = [
    'chat',
    'imageGen',
    'tts',
    'transcribe',
    'webSearch',
    'videoSearch',
    'general',
    'communityReport',
  ];

  for (const tier of simple) {
    it(`${tier} = ${shared.proxy[tier]}`, () => {
      expect(LIMITS[tier].limit).toBe(shared.proxy[tier]);
    });
  }

  it('community posts keep their ten-minute window', () => {
    expect(LIMITS.communityPost.limit).toBe(shared.proxy.communityPost);
    expect(LIMITS.communityPost.windowMs).toBe(shared.proxy.communityPostWindowMs);
  });

  it('community reports keep their hourly window', () => {
    expect(LIMITS.communityReport.windowMs).toBe(shared.proxy.communityReportWindowMs);
  });

  it('every minute-tier really is one minute', () => {
    for (const tier of simple) {
      if (tier === 'communityReport') continue;
      expect(LIMITS[tier].windowMs).toBe(60_000);
    }
  });
});

describe('the proxy is not stricter than the backend', () => {
  /*
   * A proxy tier looser than the backend is a round trip that ends in 429; a
   * proxy tier *stricter* than the backend is a limit nobody can audit, applied
   * in the wrong process. Equal-or-looser is the only sane relationship.
   */
  it('chat: proxy allowance ≥ backend allowance', () => {
    expect(LIMITS.chat.limit).toBeGreaterThanOrEqual(shared.backend.chat);
  });

  it('image generation: proxy allowance ≤ backend allowance', () => {
    // The proxy is the cheaper place to say no to an expensive call.
    expect(LIMITS.imageGen.limit).toBeLessThanOrEqual(shared.backend.image);
  });

  it('voice: proxy allowance ≥ backend allowance', () => {
    expect(LIMITS.tts.limit).toBeGreaterThanOrEqual(shared.backend.voice);
  });
});

describe('proxy access policy matches the backend', () => {
  /*
   * The proxy refuses anonymous requests to identity-only routes *before* they
   * cost a network hop. If these two lists drift, one layer lets through what the
   * other intends to stop — and the layer that lets through is the one in front.
   */
  it('identity-required prefixes are the same list', async () => {
    const { IDENTITY_REQUIRED_IN_PROXY } = await import('./proxy-access-policy');
    expect([...IDENTITY_REQUIRED_IN_PROXY]).toEqual(shared.identityRequired);
  });

  it('metered prefixes are the same list', async () => {
    const { METERED_IN_PROXY } = await import('./proxy-access-policy');
    expect([...METERED_IN_PROXY]).toEqual(shared.metered);
  });
});
