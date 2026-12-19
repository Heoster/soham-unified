/**
 * Tests for the AdSense configuration and consent gating.
 *
 * Ads are a security-adjacent feature here, not a decoration: the rule that
 * matters most is "no ad script before consent", and that rule is only as good
 * as the checks around it. These pin the parts that are pure logic so a future
 * edit cannot quietly undo the gating.
 *
 * The parts that touch the DOM (the <Script> element, the push) are deliberately
 * not tested here — there is no jsdom in this project, and mocking `next/script`
 * would test the mock rather than the behaviour.
 */

import {describe, expect, it} from 'vitest';
import {
  ADSENSE_CLIENT,
  ADSENSE_SCRIPT_SRC,
  AD_UNIT_SLOT,
  ADS_ENABLED,
  AUTO_ADS_ENABLED,
  MANUAL_UNITS_ENABLED,
  EXCLUDED_PREFIXES,
  isAdEligiblePath,
  shouldRequestChatAd,
  type ChatAdGate,
} from './adsense';

describe('AdSense configuration', () => {
  it('uses the publisher id from the snippet', () => {
    expect(ADSENSE_CLIENT).toBe('ca-pub-5464709853155483');
  });

  it('builds a loader URL the AdSense loader recognises', () => {
    expect(ADSENSE_SCRIPT_SRC).toContain('pagead2.googlesyndication.com');
    expect(ADSENSE_SCRIPT_SRC).toContain('client=ca-pub-5464709853155483');
  });

  it('encodes the client id rather than splicing it raw', () => {
    // A raw `ca-pub-…` is safe today, but an id with a stray character would
    // otherwise produce a malformed query string that fails silently.
    expect(ADSENSE_SCRIPT_SRC).toBe(
      `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(
        ADSENSE_CLIENT,
      )}`,
    );
  });

  it('is off outside production regardless of configuration', () => {
    // Serving the script from a dev machine or a preview deployment inflates
    // impressions with traffic that is not an audience, which AdSense treats as
    // invalid traffic — a policy problem, not a metrics one.
    if (process.env.NODE_ENV !== 'production') {
      expect(ADS_ENABLED).toBe(false);
    }
  });

  it('runs on Auto Ads, which needs no manual slot', () => {
    /*
     * This account uses Google Auto Ads: the loader scans the page and Google
     * places the units from its own dashboard. There is no 10-digit slot for it
     * to reference.
     *
     * The old gate was `AD_UNIT_SLOT.length > 0`, which is correct for manual
     * units and wrong for Auto Ads — it disabled the script entirely, so the
     * site served no ads on any page while looking properly configured. These
     * two lines pin the fix.
     */
    expect(AUTO_ADS_ENABLED).toBe(true);
    expect(MANUAL_UNITS_ENABLED).toBe(AD_UNIT_SLOT.length > 0);
  });

  it('does not request a manual unit without a slot', () => {
    // AdSlot is a no-op in this state rather than an empty reserved box.
    if (AD_UNIT_SLOT === '') {
      expect(MANUAL_UNITS_ENABLED).toBe(false);
    }
  });
});

describe('isAdEligiblePath', () => {
  it('allows ordinary content pages', () => {
    for (const path of ['/', '/blog', '/faq', '/docs', '/features', '/about', '/chat']) {
      expect(isAdEligiblePath(path), path).toBe(true);
    }
  });

  it('blocks the trust and account surfaces', () => {
    for (const prefix of EXCLUDED_PREFIXES) {
      expect(isAdEligiblePath(prefix), prefix).toBe(false);
    }
  });

  it('blocks sub-paths of an excluded route', () => {
    expect(isAdEligiblePath('/privacy/cookies')).toBe(false);
    expect(isAdEligiblePath('/account/settings')).toBe(false);
  });

  it('does not block a route that merely starts with an excluded name', () => {
    // `/privacy-something` is not under `/privacy`. A naive `startsWith` over
    // the raw prefix would wrongly exclude it.
    expect(isAdEligiblePath('/privacy-policy-explained')).toBe(true);
    expect(isAdEligiblePath('/terms-and-conditions-guide')).toBe(true);
  });

  it('is safe on empty input', () => {
    expect(isAdEligiblePath('')).toBe(false);
  });
});

describe('shouldRequestChatAd', () => {
  /** Every gate open: the only state in which an ad may be requested. */
  const open: ChatAdGate = {
    adsEnabled: true,
    unitsEnabled: true,
    consent: 'granted',
    eligiblePath: true,
    visible: true,
    paused: false,
  };

  it('requests an ad when every gate is open', () => {
    expect(shouldRequestChatAd(open)).toBe(true);
  });

  it('refuses while an answer is streaming', () => {
    /*
     * The regression this locks down: the unit used to be pushed as soon as the
     * message list rendered, i.e. mid-answer, which reflows the container
     * AdSense measures and can push twice on the same element.
     */
    expect(shouldRequestChatAd({...open, paused: true})).toBe(false);
  });

  it('refuses until the reader has scrolled to it', () => {
    expect(shouldRequestChatAd({...open, visible: false})).toBe(false);
  });

  it('refuses without consent, including "not asked yet"', () => {
    expect(shouldRequestChatAd({...open, consent: 'denied'})).toBe(false);
    expect(shouldRequestChatAd({...open, consent: 'unset'})).toBe(false);
    expect(shouldRequestChatAd({...open, consent: null})).toBe(false);
  });

  it('refuses when there is no unit to request', () => {
    // An unattributed <ins> renders an empty box, which is worse than no ad.
    expect(shouldRequestChatAd({...open, unitsEnabled: false})).toBe(false);
    expect(shouldRequestChatAd({...open, adsEnabled: false})).toBe(false);
  });

  it('refuses on a route that must not carry ads', () => {
    expect(shouldRequestChatAd({...open, eligiblePath: false})).toBe(false);
  });
});
