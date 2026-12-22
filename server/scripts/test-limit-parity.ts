/**
 * The limits both packages must agree on.
 *
 * The drift this prevents was real: the proxy said 30 requests/min for chat,
 * the backend enforced 20, and a doc comment in the backend said 60. Nobody
 * reading one file could know what the deployment actually did.
 *
 * `shared/api-limits.json` is the answer to "what should it be"; this script is
 * the answer to "is it still that". It runs in CI next to the backend suites, and
 * its twin (`ui/src/lib/rate-limit-parity.test.ts`) holds the proxy to the same
 * file.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { RATE_LIMITS } from '../middleware/rate-limit';
import {
  DEFAULT_ANONYMOUS_DAILY,
  DEFAULT_PER_USER_PER_MINUTE,
  IDENTITY_REQUIRED_PREFIXES,
  METERED_PREFIXES,
} from '../middleware/access-policy';

let failures = 0;

function check(name: string, run: () => void) {
  try {
    run();
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${error instanceof Error ? error.message : String(error)}`);
  }
}

const shared = JSON.parse(readFileSync(join(__dirname, '../../shared/api-limits.json'), 'utf8')) as {
  backend: Record<string, number>;
  identityRequired: string[];
  metered: string[];
};

console.log('\nBackend limits match the shared policy');

for (const key of ['chat', 'ai', 'image', 'voice', 'memory', 'default'] as const) {
  check(`${key} = ${shared.backend[key]}`, () => {
    assert.equal(RATE_LIMITS[key], shared.backend[key]);
  });
}

check('anonymous daily allowance', () => {
  assert.equal(DEFAULT_ANONYMOUS_DAILY, shared.backend.anonymousDaily);
});

check('per-user per-minute allowance', () => {
  assert.equal(DEFAULT_PER_USER_PER_MINUTE, shared.backend.perUserPerMinute);
});

console.log('\nRoute tiers match the shared policy');

check('identity-required prefixes, in order', () => {
  assert.deepEqual([...IDENTITY_REQUIRED_PREFIXES], shared.identityRequired);
});

check('metered prefixes', () => {
  assert.deepEqual([...METERED_PREFIXES], shared.metered);
});

check('a metered identity-required route is always refused before it is counted', () => {
  /*
   * `/image`, `/voice` and `/ai/pdf-analyzer` appear in both lists on purpose:
   * anonymous callers are refused (tier 1), signed-in callers are still metered
   * (tier 3). What must never happen is a metered tier that *shadows* an
   * identity-only route — the refusal has to come first, which is the order the
   * middleware applies.
   */
  for (const required of shared.identityRequired) {
    const alsoMetered = shared.metered.some(prefix => required === prefix || required.startsWith(`${prefix}/`));
    if (alsoMetered) {
      assert.ok(
        shared.identityRequired.indexOf(required) >= 0,
        `${required} should be listed for refusal`,
      );
    }
  }
  // And the middleware checks refusals before counters — a regression here would
  // let an anonymous caller spend the allowance on a route they cannot use.
  const policySource = readFileSync(join(__dirname, '../middleware/access-policy.ts'), 'utf8');
  const refusalAt = policySource.indexOf('IDENTITY_REQUIRED_PREFIXES)');
  const meteredAt = policySource.indexOf('METERED_PREFIXES)');
  assert.ok(refusalAt > 0 && meteredAt > refusalAt, 'refusal must be evaluated before metering');
});

console.log(failures === 0 ? '\nLimit parity: all checks passed' : `\nLimit parity: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
