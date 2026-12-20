/**
 * AdSense's hosts must stay in the CSP.
 *
 * Every one of these was a production console error at some point, and each is
 * invisible until ads silently stop earning: the script loads, then fails the
 * request it needed to make. A blocked beacon does not break the page — it just
 * discounts the impression as unverified.
 *
 * Sources: Google's AdSense CSP guide, and the live site's own console.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const middleware = readFileSync(join(process.cwd(), 'src/middleware.ts'), 'utf8');

/**
 * One directive from the real CSP, as a single string.
 *
 * The file contains two policies: a small `'connect-src': 'https://vercel.live …'`
 * patch near the top for the Vercel toolbar, and the full
 * `'Content-Security-Policy'` array further down. Only the second one is served
 * to browsers, and a naive search finds the wrong one first — which is exactly
 * how an earlier version of this file "passed" while the beacon was blocked.
 *
 * So: locate the `'Content-Security-Policy'` block, then read the requested
 * directive out of it.
 */
function directive(name: string): string {
  const cspStart = middleware.indexOf("'Content-Security-Policy'");
  if (cspStart < 0) throw new Error('Content-Security-Policy block not found');

  // The real CSP is a `.join('; ')` of strings; each directive either starts the
  // string (`"connect-src 'self'"`) or is one of many array entries.
  const policy = middleware.slice(cspStart, middleware.indexOf("].join('; ')"));
  const at = policy.search(new RegExp(`["'\`]${name}\\s`));
  if (at < 0) throw new Error(`${name} not found in the CSP block`);

  /*
   * Run to the closing quote of the string that starts here, plus any array
   * entries that follow before the next directive name appears. A directive is
   * frequently split across lines for readability, and a regex over "the line"
   * silently misses the continuation — the mistake this whole test exists for.
   */
  const rest = policy.slice(at);
  const next = rest.slice(1).search(new RegExp(`["'\`](default|script|style|font|img|media|connect|worker|frame|object|base|form)-src`));
  return next > 0 ? rest.slice(0, next + 1) : rest;
}

describe('AdSense CSP allow-list', () => {
  it('allows the traffic-quality beacon in connect-src', () => {
    /*
     * `ep1.adtrafficquality.google/getconfig/sodar` is called on page view to
     * check the visit is not invalid traffic. Wildcarded because Google adds
     * numbered endpoints (ep1, ep2, …) without notice.
     */
    expect(directive('connect-src')).toContain('*.adtrafficquality.google');
  });

  it('allows the traffic-quality script in script-src', () => {
    // ep2 serves sodar2.js for viewability measurement.
    expect(directive('script-src')).toContain('*.adtrafficquality.google');
  });

  it('allows it in frame-src as well', () => {
    // The same host is used for a measurement iframe; each of the three
    // directives is a separate gate.
    expect(directive('frame-src')).toContain('*.adtrafficquality.google');
  });

  it('allows it in img-src, which is how the viewability beacon is fetched', () => {
    /*
     * The production error was `Loading the image
     * 'https://ep1.adtrafficquality.google/pagead/sodar?…' violates the
     * following Content Security Policy directive: "img-src …"` — the beacon is
     * a renderless 1×1 image, not a fetch, so `connect-src` does not cover it.
     * Every page showing an ad logged this once, and a beacon that never
     * arrives is an impression the network cannot count.
     */
    expect(directive('img-src')).toContain('*.adtrafficquality.google');
  });

  it('lists the beacon host in every directive that fetches it', () => {
    // Four separate gates, four chances to miss one — the bug this file was
    // written for. Checked as a set so a future host needs all four at once.
    for (const name of ['script-src', 'connect-src', 'frame-src', 'img-src']) {
      expect(directive(name), `${name} is missing the beacon host`).toContain(
        '*.adtrafficquality.google',
      );
    }
  });

  it('keeps the AdSense loader host in script-src', () => {
    expect(directive('script-src')).toContain('pagead2.googlesyndication.com');
  });

  it('keeps ad serving and consent hosts reachable', () => {
    const connect = directive('connect-src');
    expect(connect).toContain('googleads.g.doubleclick.net');
    expect(connect).toContain('fundingchoicesmessages.google.com');
  });

  it('allows the Auto Ads subresources the loader pulls after loading', () => {
    /*
     * Auto Ads is not just the loader: slot selection comes from
     * `adservice.google.com`, creatives and tags from `*.googlesyndication.com`
     * (tpc., securepubads.), and measurement/consent shims from
     * `googleads.g.doubleclick.net`. Allowing only `pagead2` let the loader load
     * and every request it then made fail, which reads as "ads do not work".
     */
    const script = directive('script-src');
    expect(script).toContain('*.googlesyndication.com');
    expect(script).toContain('adservice.google.com');
    expect(script).toContain('googleads.g.doubleclick.net');

    const connect = directive('connect-src');
    expect(connect).toContain('adservice.google.com');
    expect(connect).toContain('*.doubleclick.net');

    const frame = directive('frame-src');
    expect(frame).toContain('*.googlesyndication.com');
    expect(frame).toContain('*.doubleclick.net');
  });

  it('does not wildcard the whole of google.com', () => {
    // A `*.google.com` entry would allow far more than ads need, and this file
    // is the only place that decision is visible.
    for (const name of ['connect-src', 'script-src', 'frame-src']) {
      expect(directive(name)).not.toContain('*.google.com ');
    }
  });
});
