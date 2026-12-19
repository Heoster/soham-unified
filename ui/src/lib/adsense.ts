/**
 * Google AdSense configuration.
 *
 * One file, so the publisher ID and the ad unit live in exactly one place and
 * every other module reads them from here.
 *
 * ── Why the slot ID is a placeholder ──────────────────────────────────────────
 *
 * The publisher ID below is real (`ca-pub-5464709853155483`) and is public — it
 * appears in every AdSense script URL on the open web. The ad unit slot is a
 * different number and was not supplied, so `AD_UNIT_SLOT` is empty.
 *
 * An empty slot means the ad component renders NOTHING rather than rendering a
 * broken frame. A unit with no slot shows a grey box or a console error to the
 * user, and a page full of "available ad slot" placeholders is worse than a page
 * with no ad. Paste the slot once and every placement starts working:
 *
 *   AdSense → Ads → By ad unit → your display unit → the 10-digit ID
 *
 * ── Consent ──────────────────────────────────────────────────────────────────
 *
 * Ads are only requested after the visitor has agreed to them. Ads that load
 * before consent set cookies without permission, which breaks the Google EU
 * User Consent Policy and the UK/EU rules this app is subject to. See
 * `components/ads/ad-consent.ts` and `components/ads/consent-banner.tsx`.
 */

/** The AdSense publisher ID. Public by design — it is in every script URL. */
export const ADSENSE_CLIENT = 'ca-pub-5464709853155483';

/**
 * The ad unit slot.
 *
 * EMPTY, and it stays empty: this account uses **Google Auto Ads**, not manual
 * units. Auto Ads are placed by Google's own script from the AdSense dashboard —
 * the loader is told to run with `adsbygoogle.js?client=…`, it scans the page and
 * injects units where the account's settings say. There is no 10-digit slot for
 * it to reference, because no manual `<ins>` unit exists.
 *
 * That distinction matters, and it is why this file changed:
 *
 *   • With Auto Ads, gating on `AD_UNIT_SLOT.length > 0` disabled the entire
 *     integration. The script never loaded, so Google had nothing to place, and
 *     the site showed no ads on any page while looking correctly configured.
 *   • With manual units, an empty slot is still ignored (see AdSlot), so the
 *     component is not deleted — it becomes a no-op until a slot exists.
 */
export const AD_UNIT_SLOT = '';

/**
 * Whether this account serves ads through Auto Ads.
 *
 * True. Auto Ads need only the loader; the placement decisions happen in the
 * AdSense dashboard, not in this codebase. Flipping this to false returns the
 * site to manual-only units, which then need `AD_UNIT_SLOT` filled in.
 */
export const AUTO_ADS_ENABLED = true;

/** The loader script AdSense expects to find on the page. */
export const ADSENSE_SCRIPT_SRC = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(
  ADSENSE_CLIENT,
)}`;

/**
 * Whether ads should be requested at all.
 *
 * Off outside production. AdSense counts impressions; serving the script from a
 * developer machine and a preview deployment inflates those numbers with traffic
 * that is not real audience, and Google treats invalid traffic as a policy
 * problem rather than a metrics problem.
 */
export const ADS_ENABLED =
  process.env.NODE_ENV === 'production' && (AUTO_ADS_ENABLED || AD_UNIT_SLOT.length > 0);

/**
 * Whether a manual `<ins>` unit can be requested.
 *
 * Separate from `ADS_ENABLED` because the two are no longer the same question:
 * Auto Ads can be live while there is no slot for a manual unit. `AdSlot` uses
 * this; the loader uses `ADS_ENABLED`.
 */
export const MANUAL_UNITS_ENABLED = AD_UNIT_SLOT.length > 0;

/**
 * Routes that carry ads.
 *
 * Every route is eligible, including `/chat`, as requested. Two things worth
 * knowing, recorded here so the decision is not re-litigated from memory:
 *
 *   • AdSense's own rules exclude screens whose primary purpose is not content,
 *     and pages behind a sign-in. `/chat`, `/account`, `/login`,
 *     `/reset-password` and `/forgot-password` fall in that group.
 *   • `/privacy`, `/terms` and `/contact` are excluded because ads there are
 *     actively discouraged — a policy page is a trust surface.
 *
 * If AdSense rejects the account for this, `EXCLUDED_PREFIXES` is the single
 * switch: add the route and its ads stop without touching any page.
 */
export const EXCLUDED_PREFIXES: readonly string[] = [
  '/privacy',
  '/terms',
  '/contact',
  '/account',
  '/login',
  '/forgot-password',
  '/reset-password',
];

/**
 * Should an ad placement be allowed on `pathname`?
 *
 * Pure and exported so the rule can be tested without a browser, and so a
 * placement never re-implements the check differently from its neighbours.
 */
export function isAdEligiblePath(pathname: string): boolean {
  if (!pathname) return false;
  return !EXCLUDED_PREFIXES.some(
    prefix => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

/* ─── Chat placement ──────────────────────────────────────────────────────── */

/**
 * Everything that decides whether an ad may be requested inside a conversation.
 *
 * Kept here rather than in the component because it is the rule, not the
 * rendering: a test can state it in six lines, and the component cannot quietly
 * disagree with it.
 */
export interface ChatAdGate {
  /** Ads are switched on for this deployment. */
  adsEnabled: boolean;
  /** A manual unit (slot id) exists to request. */
  unitsEnabled: boolean;
  /** The visitor's advertising consent. */
  consent: 'granted' | 'denied' | 'unset' | null;
  /** Is this route allowed to carry ads? */
  eligiblePath: boolean;
  /** The reader has scrolled the unit into view. */
  visible: boolean;
  /** An answer is streaming; nothing may be requested yet. */
  paused: boolean;
}

/**
 * May an ad be requested at this point in the conversation?
 *
 * Every condition is a separate reason the answer must be "no", and each one has
 * cost a real bug before it was written down:
 *
 *   • `paused` — pushing an ad while tokens stream reflows the container AdSense
 *     is measuring mid-answer, and remounting the list pushes twice;
 *   • `visible` — an ad fetched for a conversation the reader left is a wasted
 *     impression, and on a slow connection it competes with the answer;
 *   • `consent` — ads before consent set cookies without permission;
 *   • `unitsEnabled` — an unattributed `<ins>` renders an empty box;
 *   • `adsEnabled` / `eligiblePath` — the account-wide and route-wide switches.
 */
export function shouldRequestChatAd(gate: ChatAdGate): boolean {
  return (
    gate.adsEnabled &&
    gate.unitsEnabled &&
    gate.consent === 'granted' &&
    gate.eligiblePath &&
    gate.visible &&
    !gate.paused
  );
}
