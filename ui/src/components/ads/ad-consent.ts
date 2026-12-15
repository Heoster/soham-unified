/**
 * Advertising consent, stored on the device.
 *
 * ── Why this exists rather than just loading the ad script ───────────────────
 *
 * The AdSense loader sets advertising cookies as soon as it runs. In the EU/UK
 * that is only lawful after the visitor has said yes, and Google's own EU User
 * Consent Policy requires a publisher to obtain consent before serving
 * personalised ads to those visitors. Loading first and asking later is the
 * pattern that attracts regulator complaints, so the script is gated.
 *
 * ── Deliberate limits ────────────────────────────────────────────────────────
 *
 * This is a small, honest consent record — not a Consent Management Platform.
 * It stores one decision, tells the ad layer what it is, and lets the visitor
 * change their mind from the banner footer. If the site later needs to serve
 * personalised ads in the EEA, Google requires a *certified* CMP to be
 * integrated (Google's own funding-choices or an IAB TCF partner); this module
 * is the gate that exists until then, and its shape — one boolean, one event,
 * one getter — is what a CMP would drive anyway.
 */

/** The visitor's decision. Absent = not asked yet. */
export type AdConsent = 'granted' | 'denied';

/** Where the decision is kept. Versioned so a policy change can re-ask. */
const STORAGE_KEY = 'soham:ad-consent:v1';

/** Fired on `window` whenever the decision changes, so ads can react at once. */
export const AD_CONSENT_EVENT = 'soham:ad-consent-changed';

/**
 * Read the stored decision.
 *
 * Returns null when nothing has been stored, or when storage is unavailable.
 * Private browsing on Safari throws on `localStorage` access rather than
 * returning null, so every read is wrapped — a consent check must never be the
 * thing that breaks a page.
 */
export function readAdConsent(): AdConsent | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'granted' || value === 'denied' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Record a decision and tell the page.
 *
 * The storage write is best-effort: if it fails the visitor is still treated as
 * having answered for this page view, which is better than showing the banner
 * again on every navigation, but the decision will not survive a reload. That
 * failure mode is silent by design — there is nothing useful to show the user.
 */
export function writeAdConsent(consent: AdConsent): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, consent);
  } catch {
    // Storage full or blocked. The in-memory event below still applies.
  }
  window.dispatchEvent(new CustomEvent(AD_CONSENT_EVENT, {detail: consent}));
}

/**
 * Subscribe to changes. Returns an unsubscribe function.
 *
 * Shaped so it drops straight into a `useEffect`:
 *
 *   useEffect(() => onAdConsentChange(setConsent), []);
 */
export function onAdConsentChange(handler: (consent: AdConsent) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<AdConsent>).detail;
    if (detail === 'granted' || detail === 'denied') handler(detail);
  };
  window.addEventListener(AD_CONSENT_EVENT, listener);
  return () => window.removeEventListener(AD_CONSENT_EVENT, listener);
}
