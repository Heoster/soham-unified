'use client';

/**
 * ConsentBanner — asks once, before any ad cookie is set.
 *
 * Deliberately a bar at the bottom of the viewport rather than a modal: it must
 * not block a first-time visitor from asking a question, because the product is
 * the chat and a wall in front of it is worse than the small loss of reach from
 * a passive prompt. It sits above the composer using the same safe-area padding
 * the composer itself uses, so on a notched phone it clears the home indicator
 * instead of hiding under it.
 *
 * Two buttons, equal weight, no dark pattern: "Necessary only" is as easy to
 * press as "Accept all", and neither is preselected. The banner does not appear
 * again after a choice, and can be reopened from Settings → Privacy.
 */

import {useEffect, useState} from 'react';
import Link from 'next/link';
import {Cookie} from 'lucide-react';
import {Button} from '@/components/ui/button';
import { AGE_ONELINE } from '@/lib/ai-age-policy';
import {
  type AdConsent,
  onAdConsentChange,
  readAdConsent,
  writeAdConsent,
} from './ad-consent';

export function ConsentBanner() {
  /**
   * `null` covers two different things — "not read yet" and "no decision" —
   * and rendering must distinguish them. Reading storage during render would
   * also be a hydration mismatch, since the server has no localStorage. So the
   * banner stays hidden until a client-side effect has looked.
   */
  const [decided, setDecided] = useState<AdConsent | null>('granted');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setDecided(readAdConsent());
    setReady(true);
    return onAdConsentChange(setDecided);
  }, []);

  // Keep the layout still until the answer is known.
  if (!ready || decided !== null) return null;

  const choose = (consent: AdConsent) => {
    writeAdConsent(consent);
    setDecided(consent);
  };

  return (
    <div
      role="dialog"
      aria-live="polite"
      aria-label="Cookie choice"
      className="fixed inset-x-0 bottom-0 z-50 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 rounded-2xl border border-border/80 bg-card/95 p-3.5 shadow-lg backdrop-blur sm:flex-row sm:items-center sm:gap-4">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Cookie className="h-4 w-4" aria-hidden="true" />
        </span>

        <p className="min-w-0 flex-1 text-[13px] leading-relaxed text-muted-foreground">
          {/*
            * The age line belongs here and not only in the Terms: this is the
            * one prompt every visitor sees, and the DPDP deadline is a
            * real constraint on who may hold an account. State it once, plainly,
            * next to the reason the visitor is being asked anything at all.
            */}
          SOHAM shows ads to keep the chat free. Ads only load if you allow them —
          with your choice, they may use cookies to show relevant ads.{' '}
          <Link href="/privacy" className="text-primary underline-offset-2 hover:underline">
            Privacy
          </Link>
          <span className="mt-1 block text-[11px] text-muted-foreground/80">{AGE_ONELINE}</span>
        </p>

        <div className="flex shrink-0 gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-9 flex-1 px-3 text-xs sm:flex-none"
            onClick={() => choose('denied')}
          >
            Necessary only
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-9 flex-1 px-4 text-xs sm:flex-none"
            onClick={() => choose('granted')}
          >
            Accept all
          </Button>
        </div>
      </div>
    </div>
  );
}
