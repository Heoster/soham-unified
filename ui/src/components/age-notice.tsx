'use client';

/**
 * AgeNotice — the 18+ rule, stated the same way everywhere.
 *
 * ── Why a component rather than a paragraph per page ────────────────────────
 *
 * The rule will change: a verified parental-consent flow either gets built or it
 * does not, and when it does, every page that states "18 and over" has to be
 * found and corrected. Some of those pages will be missed, and a site that says
 * two different things about who may hold an account is worse than one that says
 * nothing — it is evidence of not knowing. One component, reading one constant,
 * means one edit.
 *
 * ── Why this shape ──────────────────────────────────────────────────────────
 *
 * It is a short card with a heading, an inline explainer, and an expandable
 * "What this means" - the same progressive-disclosure pattern the rest of the
 * landing page now uses. Nobody reads a legal paragraph in a marketing page, but
 * a reader who is 16 will open the disclosure, and that is exactly the reader it
 * is for.
 */

import { useId, useState } from 'react';
import { ChevronDown, ShieldAlert } from 'lucide-react';
import { AGE_NOTICE, AGE_POLICY } from '@/lib/ai-age-policy';
import { cn } from '@/lib/utils';

/** Kept local so the card reads as one idea rather than three constants. */
const AGE_POLICY_SUMMARY_LINE =
  "India's DPDP Act treats anyone under 18 as a child, and needs verified parental consent before processing their data. SOHAM cannot verify that yet.";

interface AgeNoticeProps {
  /** `card` is the default block; `inline` is a single quiet line. */
  variant?: 'card' | 'inline';
  className?: string;
}

export function AgeNotice({ variant = 'card', className }: AgeNoticeProps) {
  const [open, setOpen] = useState(false);
  const id = useId();

  if (variant === 'inline') {
    return (
      <p className={cn('text-xs text-muted-foreground', className)}>
        {AGE_NOTICE.rule} <span className="text-muted-foreground/80">{AGE_POLICY.childDefinition} is a child under
        India&apos;s DPDP Act, and SOHAM cannot verify parental consent.</span>
      </p>
    );
  }

  return (
    <div
      className={cn(
        'rounded-2xl border border-border/70 bg-muted/30 p-4 sm:p-5',
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <ShieldAlert className="h-4 w-4" aria-hidden="true" />
        </span>

        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-semibold text-foreground">{AGE_NOTICE.rule}</p>
          <p className="text-sm leading-6 text-muted-foreground">{AGE_POLICY_SUMMARY_LINE}</p>

          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(value => !value)}
            className="inline-flex items-center gap-1 pt-1 text-xs font-medium text-primary transition-colors hover:text-primary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            {open ? 'Less' : 'What this means'}
            <ChevronDown
              className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')}
              aria-hidden="true"
            />
          </button>

          <div id={id} hidden={!open} className="space-y-2 pt-1 text-xs leading-5 text-muted-foreground">
            <p>
              Under the {AGE_POLICY.statute}, a child is {AGE_POLICY.childDefinition}, and a child&apos;s personal
              data cannot be processed without the <em>verifiable</em> consent of a parent or guardian.
            </p>
            <p>
              {AGE_POLICY.rules} says what verifiable means: the parent&apos;s identity and age checked against
              records already held or a government-issued token such as DigiLocker. A date-of-birth box a child can
              fill in does not meet that standard, so there is no under-{AGE_POLICY.minimumAge} sign-up path here
              rather than a self-declared one.
            </p>
            <p>{AGE_NOTICE.remedy}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
