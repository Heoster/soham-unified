'use client';

/**
 * AdSlot — one AdSense unit, gated on consent.
 *
 * ── How AdSense units actually work, and why this component exists ────────────
 *
 * An ad unit is a `<ins class="adsbygoogle">` element plus a push:
 *
 *   (adsbygoogle = window.adsbygoogle || []).push({});
 *
 * That push is what tells the loader to fill THIS element. Forgetting it is the
 * single most common reason an AdSense integration renders an empty box: the
 * script is present, the element is present, nothing ever asks for an ad.
 *
 * ── The three gates ──────────────────────────────────────────────────────────
 *
 *   1. no slot ID      → render nothing (see lib/adsense.ts)
 *   2. no consent      → render nothing; the loader is not even on the page
 *   3. route excluded  → render nothing (privacy, terms, login, …)
 *
 * Every gate renders nothing rather than a placeholder. A reserved-but-empty
 * box pushes the chat down and tells the user something is broken.
 *
 * ── Why the push is guarded by a ref ─────────────────────────────────────────
 *
 * Pushing twice for one element makes AdSense log "adsbygoogle.push() error:
 * All ins elements in the DOM with class=adsbygoogle already have ads in them."
 * React re-mounts on route changes and StrictMode double-invokes effects in
 * development, so without the guard this fires constantly.
 */

import {useEffect, useRef, useState} from 'react';
import {usePathname} from 'next/navigation';
import {
  ADSENSE_CLIENT,
  AD_UNIT_SLOT,
  ADS_ENABLED,
  MANUAL_UNITS_ENABLED,
  isAdEligiblePath,
} from '@/lib/adsense';
import {type AdConsent, onAdConsentChange, readAdConsent} from './ad-consent';

declare global {
  interface Window {
    adsbygoogle?: unknown[];
  }
}

interface AdSlotProps {
  /** `auto` lets AdSense pick the size; a fixed format keeps layout stable. */
  format?: 'auto' | 'horizontal' | 'rectangle';
  /** Extra classes for the wrapper — margin, mostly. */
  className?: string;
  /** Shown in the console when the unit cannot be requested. */
  label?: string;
}

export function AdSlot({format = 'auto', className, label = 'ad'}: AdSlotProps) {
  const pathname = usePathname();
  const [consent, setConsent] = useState<AdConsent | null>(null);
  const pushed = useRef(false);
  const insRef = useRef<HTMLModElement>(null);

  useEffect(() => {
    setConsent(readAdConsent());
    return onAdConsentChange(setConsent);
  }, []);

  /*
   * Manual units need a slot; Auto Ads do not, and already place their own.
   * Rendering an empty <ins> under Auto Ads would reserve space Google never
   * fills, which is the "reserved but blank box" failure this component was
   * written to avoid.
   */
  const eligible =
    ADS_ENABLED &&
    MANUAL_UNITS_ENABLED &&
    consent === 'granted' &&
    isAdEligiblePath(pathname ?? '');

  useEffect(() => {
    if (!eligible || pushed.current) return;
    const element = insRef.current;
    if (!element) return;

    // Guard against a second push for the same element, and against a push
    // before the loader has defined the global.
    if (element.getAttribute('data-adsbygoogle-status')) return;

    pushed.current = true;
    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } catch {
      // The loader was blocked — an extension, a network filter, a CSP that has
      // not been updated. Nothing to do: the space collapses and the page is
      // unaffected, which is the correct failure.
      pushed.current = false;
    }
  }, [eligible]);

  if (!eligible) return null;

  return (
    <div className={className} aria-hidden="true">
      <ins
        ref={insRef}
        className="adsbygoogle block"
        style={{display: 'block'}}
        data-ad-client={ADSENSE_CLIENT}
        data-ad-slot={AD_UNIT_SLOT}
        data-ad-format={format}
        data-full-width-responsive="true"
      />
    </div>
  );
}
