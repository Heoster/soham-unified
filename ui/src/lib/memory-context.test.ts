/**
 * The memory cutover flag.
 *
 * Getting this wrong is silent in both directions: flip it early and every
 * user's assistant forgets them; leave it off forever and personal context keeps
 * being assembled by the browser, which is the hole being closed.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { serverSuppliesMemoryContext } from './memory-context';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('serverSuppliesMemoryContext', () => {
  it('is off by default, so the browser keeps sending memory', () => {
    // The safe default: shipping this change must not change behaviour.
    expect(serverSuppliesMemoryContext()).toBe(false);
  });

  it('is off for any value that is not exactly "true"', () => {
    for (const value of ['', 'false', '1', 'yes', 'TRUE']) {
      vi.stubEnv('NEXT_PUBLIC_SERVER_SUPPLIES_MEMORY', value);
      expect(serverSuppliesMemoryContext(), `value ${JSON.stringify(value)}`).toBe(false);
    }
  });

  it('is on only when explicitly set to "true"', () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_SUPPLIES_MEMORY', 'true');
    expect(serverSuppliesMemoryContext()).toBe(true);
  });
});
