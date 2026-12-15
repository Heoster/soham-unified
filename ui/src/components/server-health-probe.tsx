'use client';

import {useEffect} from 'react';

import {probeAndLogServerHealth} from '@/lib/server-health';

/**
 * Ask the backend how it is on every page load, and print the answer.
 *
 * Mounted once in the root layout, so it runs for a visitor's first page and
 * for every full reload — not for client-side navigation, which neither
 * reloads the page nor needs a second opinion. `probeAndLogServerHealth`
 * memoises the result and ignores calls inside a short window, so React's
 * double-invoked effects cannot produce two probes.
 *
 * It renders nothing and never throws: a sleeping backend is a console warning,
 * never a broken page.
 */
export function ServerHealthProbe() {
  useEffect(() => {
    void probeAndLogServerHealth();
  }, []);

  return null;
}
