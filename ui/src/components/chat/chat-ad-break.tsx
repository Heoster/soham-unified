'use client';

/**
 * ChatAdBreak — the one place an ad may appear inside the conversation.
 *
 * ── What was wrong ──────────────────────────────────────────────────────────
 *
 * The chat screen mounted an ad unit unconditionally at the end of the message
 * list. Three things followed from that:
 *
 *   • the push ran while the answer was still streaming. AdSense measures the
 *     container it is given; a container that grows token by token either
 *     reports "no slot size" or fills and then reflows, which counts as a layout
 *     shift on the page a reader is actively watching;
 *   • any React re-render of the message list could remount the unit, and a
 *     second push on the same element is the error AdSense logs as
 *     "All ins elements in the DOM with class=adsbygoogle already have ads";
 *   • because the account runs Auto Ads, the unit rendered nothing at all — so
 *     the chat surface had no ad of its own, and the only ads it could get were
 *     the ones Google injects into page content, of which a full-height chat
 *     shell has none.
 *
 * ── What this does instead ──────────────────────────────────────────────────
 *
 *   • **Nothing until the reader reaches the end of the conversation.** An
 *     IntersectionObserver mounts the unit only when it comes near the viewport,
 *     so a fast answer is never delayed by an ad fetch and an abandoned
 *     conversation never requests one;
 *   • **Nothing while an answer is streaming.** `paused` short-circuits the
 *     mount entirely: the unit cannot be pushed mid-answer;
 *   • **Never remounted.** The component is memoised on primitives only, and the
 *     wrapper element is stable, so tokens arriving for the last message do not
 *     rebuild it;
 *   • **No reserved box.** If the request is unfilled or blocked, nothing is
 *     displayed and no space is held — an empty rectangle under a reply looks
 *     like a broken answer.
 *
 * It stays a no-op until a manual unit exists (`AD_UNIT_SLOT` in
 * `lib/adsense.ts`) or Auto Ads places something itself. That is deliberate:
 * `AdSlot` refuses to render an unattributed `<ins>`, and this component must
 * not invent one.
 */

import { memo, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';

import {
  ADS_ENABLED,
  MANUAL_UNITS_ENABLED,
  isAdEligiblePath,
  shouldRequestChatAd,
} from '@/lib/adsense';
import { type AdConsent, onAdConsentChange, readAdConsent } from '@/components/ads/ad-consent';
import { AdSlot } from '@/components/ads/ad-slot';

interface ChatAdBreakProps {
  /** True while an answer is streaming. */
  paused?: boolean;
  className?: string;
}

export const ChatAdBreak = memo(function ChatAdBreak({ paused = false, className }: ChatAdBreakProps) {
  const pathname = usePathname();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [consent, setConsent] = useState<AdConsent | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    setConsent(readAdConsent());
    return onAdConsentChange(setConsent);
  }, []);

  /*
   * Observe once, then stop. `rootMargin` gives the unit a head start so it is
   * ready by the time the reader actually reaches it, without ever fetching an
   * ad for a conversation they abandoned.
   */
  useEffect(() => {
    const element = wrapperRef.current;
    if (!element || visible) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px 0px' },
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);

  const request = shouldRequestChatAd({
    adsEnabled: ADS_ENABLED,
    unitsEnabled: MANUAL_UNITS_ENABLED,
    consent,
    eligiblePath: isAdEligiblePath(pathname ?? ''),
    visible,
    paused,
  });

  /*
   * The wrapper is always present and always zero-height: it is the observer's
   * target, and an element that exists only after the observer fires could never
   * fire. It holds no space of its own, so the message list never shifts.
   */
  return (
    <div ref={wrapperRef} className={className} data-soham-ad-break="chat">
      {request ? <AdSlot className="pt-1" format="auto" label="chat" /> : null}
    </div>
  );
});
