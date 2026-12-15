'use client';

/**
 * AdSenseScript — the loader, mounted only after consent.
 *
 * ── Why it is not in <head> like the snippet suggests ────────────────────────
 *
 * The documented snippet is:
 *
 *   <script async src=".../adsbygoogle.js?client=ca-pub-…" crossorigin="anonymous">
 *
 * Pasted into <head>, it runs on page load and sets advertising cookies
 * immediately — before the visitor has been asked. Under the Google EU User
 * Consent Policy and UK/EU privacy rules that is not allowed, which is why the
 * snippet is not what ships here. The same URL is loaded only once
 * `ad-consent` says yes.
 *
 * ── Why this creates the element by hand ─────────────────────────────────────
 *
 * `next/script` stamps `data-nscript="afterInteractive"` on the element it
 * injects into <head>. AdSense reads unknown attributes on its own script tag
 * and logs:
 *
 *   AdSense head tag doesn't support data-nscript attribute.
 *
 * which is a real warning from its loader, not ours — but it is noise in every
 * publisher's console and a support question every time it appears. A plain
 * `<script>` element created in an effect has no framework attributes at all,
 * so the loader sees exactly the tag Google documents:
 *
 *   <script async src="…" crossorigin="anonymous">
 *
 * The trade-off is that we manage the tag's lifetime ourselves: it is removed on
 * unmount and on consent withdrawal. Removing the script does not unload code
 * that has already run — Google's own consent revocation is what stops serving;
 * dropping the tag stops anything further being fetched. That is stated plainly
 * because "remove the script" is sometimes sold as more than it is.
 */

import { useEffect, useState } from 'react';
import { ADSENSE_SCRIPT_SRC, ADS_ENABLED } from '@/lib/adsense';
import { type AdConsent, onAdConsentChange, readAdConsent } from './ad-consent';

/** `id` so the tag can be found and removed without scanning by src prefix. */
const SCRIPT_ID = 'adsbygoogle-loader';

export function AdSenseScript() {
  /*
   * Read on mount, then follow changes. `readAdConsent()` is deliberately not
   * called during render: it touches `localStorage`, which does not exist on the
   * server, and a first paint that disagrees with the browser causes a hydration
   * mismatch.
   */
  const [consent, setConsent] = useState<AdConsent | null>(null);

  useEffect(() => {
    setConsent(readAdConsent());
    return onAdConsentChange(setConsent);
  }, []);

  const granted = ADS_ENABLED && consent === 'granted';

  useEffect(() => {
    if (!granted) return;
    // Already injected by an earlier mount (route change, Strict Mode double
    // invoke): the loader must not be fetched twice.
    if (document.getElementById(SCRIPT_ID)) return;

    const script = document.createElement('script');
    script.id = SCRIPT_ID;
    script.async = true;
    script.src = ADSENSE_SCRIPT_SRC;
    // Matches the CORS headers the AdSense CDN sends, and is what the
    // documented snippet carries.
    script.crossOrigin = 'anonymous';
    document.head.appendChild(script);

    return () => {
      // On unmount or consent withdrawal. See the note above about what
      // removing the tag does and does not stop.
      document.getElementById(SCRIPT_ID)?.remove();
    };
  }, [granted]);

  // Nothing to render: the tag lives in <head>, which is where AdSense expects
  // to find it. Rendering a placeholder here would put an empty node in the
  // body of every page for no reason.
  return null;
}
