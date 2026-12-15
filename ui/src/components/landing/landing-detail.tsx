'use client';

/**
 * Progressive disclosure for landing copy.
 *
 * The page used to print every word at once, which meant a reader had to get
 * through a paragraph to reach the next section. Nobody does that, so the
 * paragraph was costing attention without buying understanding.
 *
 * The same words now sit one tap away. That is not a trick to hide them — it is
 * the recognition that a visitor who wants the detail will tap, and a visitor who
 * does not was never going to read it anyway. Search engines still see the text,
 * because it is rendered in the DOM and only visually collapsed.
 */

import React, {useId, useState} from 'react';
import {ChevronDown} from 'lucide-react';
import {cn} from '@/lib/utils';
import type {Spec} from './landing-copy';

/**
 * A small labelled-value row.
 *
 * Chosen over prose because a number or a command is read at a glance, while the
 * sentence describing it is skipped. Two specs per card is the ceiling — a third
 * turns the row into a table.
 */
export function SpecRow({specs}: {specs: Spec[]}) {
  if (!specs.length) return null;
  return (
    <dl className="flex flex-wrap gap-x-4 gap-y-1.5">
      {specs.map(spec => (
        <div key={spec.label} className="flex items-baseline gap-1.5">
          <dt className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground/70">
            {spec.label}
          </dt>
          <dd className="text-xs font-semibold text-foreground/90">{spec.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A tap-to-open detail block.
 *
 * `aria-expanded` and a labelled region, so it behaves like the disclosure it
 * looks like rather than a generic button.
 */
export function DetailToggle({
  summary = 'Details',
  children,
  className,
}: {
  summary?: string;
  children: React.ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();

  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(value => !value)}
        className={cn(
          'inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors',
          'hover:text-foreground',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        )}
      >
        {open ? 'Less' : summary}
        <ChevronDown
          className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')}
          aria-hidden="true"
        />
      </button>
      <div
        id={id}
        hidden={!open}
        className="mt-2 text-xs leading-5 text-muted-foreground"
      >
        {children}
      </div>
    </div>
  );
}
